import { CpAmm, SwapMode } from '@meteora-ag/cp-amm-sdk';
import { getBinArrayLowerUpperBinId, type BinArrayAccount } from '@meteora-ag/dlmm';
import { DlmmProClient } from '@meteora-ag/dlmm-pro-sdk';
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
import { toUiAmount, withSlippage } from '../../core/amount';
import { defineCommand } from '../../core/command';
import type { Context } from '../../core/context';
import { invalidInput } from '../../core/errors';
import { address, bps, flag, slippageBps } from '../../core/schema';
import { NATIVE_MINT } from '../../core/token';
import type { Step } from '../../core/transaction';
import { buildRemoval as buildDammRemoval } from '../damm-v2/position';
import { position as dammPosition } from '../damm-v2/shared';
import { buildRemoval as buildDlmmProRemoval } from '../dlmm-pro/position';
import { position as dlmmProPosition } from '../dlmm-pro/shared';
import { buildRemoval as buildDlmmRemoval } from '../dlmm/position';
import { position as dlmmPosition } from '../dlmm/shared';
import { createZap, jupiterConfig, jupiterQuoteOptions, splitQuoteOptions, toStep } from './shared';

/** The bin arrays the Zap SDK passes to the swap, so the quote reaches no further. */
const SWAP_BIN_ARRAYS = 5;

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

const cannotSwapAll = () =>
  invalidInput('The pool cannot swap all of the withdrawal. Lower --bps, or withdraw both tokens');

/** The bin arrays as the withdrawal leaves them. */
function withdrawFromBinArrays(
  binArrays: BinArrayAccount[],
  withdrawn: { binId: number; amountX: bigint; amountY: bigint }[]
): BinArrayAccount[] {
  const amounts = new Map(withdrawn.map((bin) => [bin.binId, bin]));
  return binArrays.map(({ publicKey, account }) => {
    const [lowerBinId] = getBinArrayLowerUpperBinId(account.index);
    const bins = account.bins.map((bin, index) => {
      const { amountX = 0n, amountY = 0n } = amounts.get(lowerBinId! + index) ?? {};
      return { ...bin, amountX: bin.amountX - amountX, amountY: bin.amountY - amountY };
    });
    return { publicKey, account: { ...account, bins } };
  });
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
    const { steps, loadedPool, nftMint, currentPoint, liquidityDelta, withdrawn } =
      await buildDammRemoval(context, input);
    const { state, base, quote } = loadedPool;
    const zap = createZap(context);

    const zapped = await zapOut(
      context,
      input,
      owner,
      steps,
      [
        { mint: base.mint, amount: withdrawn.base },
        { mint: quote.mint, amount: withdrawn.quote },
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
              tokenAAmount: state.tokenAAmount - withdrawn.base,
              tokenBAmount: state.tokenBAmount - withdrawn.quote,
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
    return { pool: input.pool, position: nftMint, ...zapped, closed: input.close };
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
    const { steps, dlmm, position, bins, amountX, amountY } = await buildDlmmRemoval(
      context,
      input
    );
    const zap = createZap(context);

    const zapped = await zapOut(
      context,
      input,
      owner,
      steps,
      [
        { mint: dlmm.tokenX.mint, amount: amountX },
        { mint: dlmm.tokenY.mint, amount: amountY },
      ],
      {
        async quote(inputMint, amountIn) {
          const swapForY = inputMint === dlmm.lbPair.tokenXMint;
          const binArrays = withdrawFromBinArrays(
            await dlmm.getBinArrayForSwap(swapForY, SWAP_BIN_ARRAYS),
            bins
          );
          try {
            return dlmm.swapQuote(amountIn, swapForY, input.slippageBps, binArrays).outAmount;
          } catch (error) {
            throw (error as Error).name === 'SWAP_QUOTE_INSUFFICIENT_LIQUIDITY'
              ? cannotSwapAll()
              : error;
          }
        },
        zapOut: (params) => zap.zapOutThroughDlmm({ ...params, lbPairAddress: input.pool }),
      }
    );
    return { pool: input.pool, position, ...zapped, closed: input.close };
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
    const { steps, loadedPool, nftMint, amountX, amountY } = await buildDlmmProRemoval(
      context,
      input
    );
    const { state, mintX, mintY } = loadedPool;
    const zap = createZap(context);

    const zapped = await zapOut(
      context,
      input,
      owner,
      steps,
      [
        { mint: mintX, amount: amountX },
        { mint: mintY, amount: amountY },
      ],
      {
        // The SDK quotes the pool as it is, so a withdrawal of much of its liquidity can miss the minimum.
        async quote(inputMint, amountIn) {
          const { quote } = await new DlmmProClient(context.rpc).pool.quoteExactIn({
            pool: input.pool,
            inputAmount: amountIn,
            swapForY: inputMint === state.tokenXMint,
            swapper: owner.address,
          });
          if (quote.amountLeft > 0n) {
            throw cannotSwapAll();
          }
          return quote.transferFeeExcludedOutAmount;
        },
        zapOut: (params) => zap.zapOutThroughDlmmPro({ ...params, poolAddress: input.pool }),
      }
    );
    return { pool: input.pool, position: nftMint, ...zapped, closed: input.close };
  },
});

export const zapOutCommands = [zapOutDammV2, zapOutDlmm, zapOutDlmmPro];
