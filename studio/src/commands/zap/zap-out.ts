import { CpAmm, getCurrentPoint, SwapMode } from '@meteora-ag/cp-amm-sdk';
import {
  calculateTransferFeeExcludedAmount,
  DlmmProClient,
  readClock,
} from '@meteora-ag/dlmm-pro-sdk';
import {
  filterOutCloseSplTokenAccountInstructions,
  getJupiterQuote,
  getJupiterSwapInstruction,
  type ZapOutThroughDlmmProParams,
  type ZapInstructionsResponse,
} from '@meteora-ag/zap-sdk';
import type { Account, Address, TransactionSigner } from '@solana/kit';
import { fetchAllMint, type Mint } from '@solana-program/token-2022';
import { z } from 'zod';
import { toBaseUnits, toUiAmount } from '../../core/amount';
import { defineCommand, type Command } from '../../core/command';
import type { Context } from '../../core/context';
import { invalidInput } from '../../core/errors';
import { address, bps, flag, slippageBps } from '../../core/schema';
import { NATIVE_MINT } from '../../core/token';
import type { Step } from '../../core/transaction';
import { positionCommands as dammCommands } from '../damm-v2/position';
import {
  findPosition as findDammPosition,
  loadPool as loadDammPool,
  loadVesting,
  position as dammPosition,
  withSlippage,
} from '../damm-v2/shared';
import { positionCommands as dlmmProPositionCommands } from '../dlmm-pro/position';
import { loadPool as loadDlmmProPool, position as dlmmProPosition } from '../dlmm-pro/shared';
import { positionCommands as dlmmPositionCommands } from '../dlmm/position';
import { loadPool as loadDlmmPool, position as dlmmPosition } from '../dlmm/shared';
import { createZap, jupiterConfig, jupiterQuoteOptions, splitQuoteOptions, toStep } from './shared';

const zapOutInput = {
  pool: address('Pool address'),
  outputMint: address(
    'Mint of the token to end up with: one of the two of the pool, or on mainnet any token Jupiter can swap'
  ),
  bps: bps('Share of the liquidity of the position to withdraw', { min: 1 }).prefault(10_000),
  slippageBps: slippageBps(),
  close: flag(
    'Also claim the fees and rewards, which stay as they are, and close the position. Needs a bps of 10000'
  ),
};

interface ZapOut {
  pool: Address;
  outputMint: Address;
  bps: number;
  slippageBps: number;
  close: boolean;
}

/** A token of the pool and what the withdrawal sends of it to the wallet. */
interface Withdrawal {
  mint: Account<Mint>;
  amount: bigint;
}

/** How a pool quotes and runs the swap of a zap out. */
interface SwapPool {
  quote(inputMint: Address, amountIn: bigint): bigint | Promise<bigint>;
  zapOut(params: Omit<ZapOutThroughDlmmProParams, 'poolAddress'>): Promise<ZapInstructionsResponse>;
}

/** Runs a command of another product without sending, so its steps go out with the swap. */
async function collectSteps<Result>(
  context: Context,
  commands: Command[],
  name: string,
  input: object
) {
  const command = commands.find((candidate) => candidate.name === name)!;
  const steps: Step[] = [];
  const send = async (...sent: Step[]) => {
    steps.push(...sent);
  };
  const result = await command.run({ ...context, send }, command.input.parse(input));
  return { steps, result: result as Result };
}

/** Swaps what the withdrawal sends of the other tokens into the output token, then sends it all. */
async function zapOut(
  context: Context,
  input: ZapOut,
  owner: TransactionSigner,
  removal: Step[],
  withdrawals: Withdrawal[],
  pool: SwapPool
) {
  const zap = createZap(context);
  const isPoolToken = withdrawals.some(({ mint }) => mint.address === input.outputMint);
  const swaps = withdrawals.filter(
    ({ mint, amount }) => mint.address !== input.outputMint && amount > 0n
  );
  const [output] = await fetchAllMint(context.rpc, [input.outputMint]);

  const steps: Step[] = [];
  let quoted = withdrawals.find(({ mint }) => mint.address === input.outputMint)?.amount ?? 0n;
  let minimum = withSlippage(quoted, input.slippageBps).min;
  for (const { mint, amount } of swaps) {
    const jupiter = await getJupiterQuote(
      {
        inputMint: mint.address,
        outputMint: input.outputMint,
        amount,
        user: owner.address,
        queryParams: {
          slippageBps: input.slippageBps,
          ...(isPoolToken ? jupiterQuoteOptions : splitQuoteOptions),
        },
      },
      jupiterConfig(context)
    );
    let throughPool = 0n;
    if (isPoolToken) {
      try {
        throughPool = await pool.quote(mint.address, amount);
      } catch (error) {
        if (!jupiter) {
          throw error;
        }
      }
    } else if (!jupiter) {
      throw invalidInput(
        `Jupiter has no route to ${input.outputMint}. It only routes on mainnet, so pick a token of the pool`
      );
    }
    const accounts = {
      user: owner,
      inputMint: mint.address,
      outputMint: input.outputMint,
      inputTokenProgram: mint.programAddress,
      outputTokenProgram: output!.programAddress,
      percentageToZapOut: 100,
    };
    let built: ZapInstructionsResponse;
    let amountOut = throughPool;
    if (jupiter && BigInt(jupiter.outAmount) > throughPool) {
      amountOut = BigInt(jupiter.outAmount);
      built = await zap.zapOutThroughJupiter({
        ...accounts,
        jupiterSwapResponse: await getJupiterSwapInstruction(
          owner.address,
          jupiter,
          jupiterConfig(context)
        ),
        // The route is built for this amount, so anything withdrawn beyond it stays in the wallet.
        maxSwapAmount: amount,
      });
    } else {
      built = await pool.zapOut({
        ...accounts,
        amountIn: amount,
        minimumSwapAmountOut: withSlippage(throughPool, input.slippageBps).min,
        // Fees claimed on close are not swapped, so only the price moving can add to the amount.
        maxSwapAmount: input.close ? amount : withSlippage(amount, input.slippageBps).max,
      });
    }
    quoted += amountOut;
    minimum += withSlippage(amountOut, input.slippageBps).min;
    steps.push({ ...toStep('Swap', built), dependsOnPrevious: true });
  }

  // A swap of SOL takes it from the wrapped SOL account, which the withdrawal must leave open.
  const keepsWrapped = swaps.some(({ mint }) => mint.address === NATIVE_MINT);
  await context.send(
    ...removal.map((step) =>
      keepsWrapped
        ? { ...step, instructions: filterOutCloseSplTokenAccountInstructions(step.instructions) }
        : step
    ),
    ...steps
  );
  const toUi = (value: bigint) => toUiAmount(value, output!.data.decimals);
  return {
    outputMint: input.outputMint,
    quotedAmountOut: toUi(quoted),
    minimumAmountOut: toUi(minimum),
  };
}

const zapOutDammV2 = defineCommand({
  name: 'zap-out-damm-v2',
  product: 'zap',
  access: 'write',
  summary: 'Withdraw from a DAMM v2 position into a single token',
  input: z.strictObject({ ...zapOutInput, position: dammPosition() }),
  async run(context, input) {
    const owner = await context.wallet();
    const loadedPool = await loadDammPool(context, input.pool);
    const { state, base, quote } = loadedPool;
    const target = await findDammPosition(context, input.pool, owner.address, input.position);
    const currentPoint = await getCurrentPoint(context.rpc, state.activationType);
    const { releasable } = await loadVesting(context, target, currentPoint);
    const liquidityDelta =
      ((target.positionState.unlockedLiquidity + releasable) * BigInt(input.bps)) / 10_000n;

    const { steps, result } = await collectSteps<{
      position: Address;
      withdrawnBase: string;
      withdrawnQuote: string;
    }>(context, dammCommands, 'damm-v2-remove-liquidity', {
      pool: input.pool,
      position: target.positionState.nftMint,
      bps: input.bps,
      slippageBps: input.slippageBps,
      close: input.close,
    });
    const amountA = toBaseUnits(result.withdrawnBase, base.mint.data.decimals);
    const amountB = toBaseUnits(result.withdrawnQuote, quote.mint.data.decimals);
    const zap = createZap(context);

    const zapped = await zapOut(
      context,
      input,
      owner,
      steps,
      [
        { mint: base.mint, amount: amountA },
        { mint: quote.mint, amount: amountB },
      ],
      {
        // The swap runs after the withdrawal, so it is quoted on the pool without that liquidity.
        quote(inputMint, amountIn) {
          const sellsBase = inputMint === state.tokenAMint;
          const [tokenIn, tokenOut] = sellsBase ? [base, quote] : [quote, base];
          return new CpAmm(context.rpc).getQuote2({
            inputTokenMint: inputMint,
            slippage: 0,
            poolState: {
              ...state,
              liquidity: state.liquidity - liquidityDelta,
              tokenAAmount: state.tokenAAmount - amountA,
              tokenBAmount: state.tokenBAmount - amountB,
            },
            currentPoint,
            inputTokenInfo: tokenIn,
            outputTokenInfo: tokenOut,
            tokenADecimal: base.mint.data.decimals,
            tokenBDecimal: quote.mint.data.decimals,
            hasReferral: false,
            swapMode: SwapMode.ExactIn,
            amountIn,
          }).minimumAmountOut!;
        },
        zapOut: (params) => zap.zapOutThroughDammV2({ ...params, poolAddress: input.pool }),
      }
    );
    return { pool: input.pool, position: result.position, ...zapped, closed: input.close };
  },
});

const zapOutDlmm = defineCommand({
  name: 'zap-out-dlmm',
  product: 'zap',
  access: 'write',
  summary: 'Withdraw from a DLMM position into a single token',
  input: z.strictObject({ ...zapOutInput, position: dlmmPosition() }),
  async run(context, input) {
    const owner = await context.wallet();
    const [dlmm, { steps, result }, { epoch }] = await Promise.all([
      loadDlmmPool(context, input.pool),
      collectSteps<{ position: Address; withdrawnX: string; withdrawnY: string }>(
        context,
        dlmmPositionCommands,
        'dlmm-remove-liquidity',
        { pool: input.pool, position: input.position, bps: input.bps, close: input.close }
      ),
      readClock(context.rpc),
    ]);
    const received = (mint: Account<Mint>, amount: string): Withdrawal => ({
      mint,
      amount: calculateTransferFeeExcludedAmount(
        mint,
        epoch,
        toBaseUnits(amount, mint.data.decimals)
      ).amount,
    });
    const zap = createZap(context);

    const zapped = await zapOut(
      context,
      input,
      owner,
      steps,
      [
        received(dlmm.tokenX.mint, result.withdrawnX),
        received(dlmm.tokenY.mint, result.withdrawnY),
      ],
      {
        async quote(inputMint, amountIn) {
          const swapForY = inputMint === dlmm.lbPair.tokenXMint;
          const binArrays = await dlmm.getBinArrayForSwap(swapForY, 5);
          return dlmm.swapQuote(amountIn, swapForY, input.slippageBps, binArrays).outAmount;
        },
        zapOut: (params) => zap.zapOutThroughDlmm({ ...params, lbPairAddress: input.pool }),
      }
    );
    return { pool: input.pool, position: result.position, ...zapped, closed: input.close };
  },
});

const zapOutDlmmPro = defineCommand({
  name: 'zap-out-dlmm-pro',
  product: 'zap',
  access: 'write',
  summary: 'Withdraw from a DLMM Pro position into a single token',
  input: z.strictObject({ ...zapOutInput, position: dlmmProPosition() }),
  async run(context, input) {
    const owner = await context.wallet();
    const [{ state, mintX, mintY }, { steps, result }] = await Promise.all([
      loadDlmmProPool(context, input.pool),
      collectSteps<{ position: Address; withdrawnX: string; withdrawnY: string }>(
        context,
        dlmmProPositionCommands,
        'dlmm-pro-remove-liquidity',
        {
          pool: input.pool,
          position: input.position,
          bps: input.bps,
          slippageBps: input.slippageBps,
          close: input.close,
        }
      ),
    ]);
    const zap = createZap(context);

    const zapped = await zapOut(
      context,
      input,
      owner,
      steps,
      [
        { mint: mintX, amount: toBaseUnits(result.withdrawnX, mintX.data.decimals) },
        { mint: mintY, amount: toBaseUnits(result.withdrawnY, mintY.data.decimals) },
      ],
      {
        async quote(inputMint, amountIn) {
          const { quote } = await new DlmmProClient(context.rpc).pool.quoteExactIn({
            pool: input.pool,
            inputAmount: amountIn,
            swapForY: inputMint === state.tokenXMint,
            swapper: owner.address,
          });
          if (quote.amountLeft > 0n) {
            throw invalidInput(
              'The pool cannot swap all of the withdrawal. Lower --bps, or withdraw both tokens'
            );
          }
          return quote.transferFeeExcludedOutAmount;
        },
        zapOut: (params) => zap.zapOutThroughDlmmPro({ ...params, poolAddress: input.pool }),
      }
    );
    return { pool: input.pool, position: result.position, ...zapped, closed: input.close };
  },
});

export const zapOutCommands = [zapOutDammV2, zapOutDlmm, zapOutDlmmPro];
