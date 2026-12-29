import {
  ActivationType,
  CpAmm,
  getCurrentPoint,
  PriceRangeViolationError,
  SwapMode,
  type PoolState,
} from '@meteora-ag/cp-amm-sdk';
import {
  getJupiterQuote,
  isSingleSidedA,
  isSingleSidedB,
  ZapInDammV2PoolSwapRoute,
} from '@meteora-ag/zap-sdk';
import { generateKeyPairSigner, type Address, type TransactionSigner } from '@solana/kit';
import { z } from 'zod';
import { toUiAmount, withSlippage } from '../../core/amount';
import { defineCommand } from '../../core/command';
import type { Context } from '../../core/context';
import { invalidInput } from '../../core/errors';
import { address } from '../../core/schema';
import { findPosition, loadPool, toUi, type LoadedPool } from '../damm-v2/shared';
import {
  createZap,
  jupiterConfig,
  jupiterQuoteOptions,
  readInput,
  requireMainnet,
  splitQuoteOptions,
  toStep,
  zapInInput,
  type ZapIn,
} from './shared';

/** A pool cannot quote a swap that would take its price out of its range. */
function withinRange<Quote>(quote: () => Quote): Quote | null {
  try {
    return quote();
  } catch (error) {
    if (error instanceof PriceRangeViolationError) {
      return null;
    }
    throw error;
  }
}

/** The liquidity these amounts give, and whether token A is the one that is left over. */
function depositOf(
  client: CpAmm,
  { base, quote }: LoadedPool,
  poolState: PoolState,
  amountA: bigint,
  amountB: bigint
) {
  const liquidityFrom = (isTokenA: boolean) =>
    client.getDepositQuote({
      inAmount: isTokenA ? amountA : amountB,
      isTokenA,
      minSqrtPrice: poolState.sqrtMinPrice,
      maxSqrtPrice: poolState.sqrtMaxPrice,
      sqrtPrice: poolState.sqrtPrice,
      inputTokenInfo: isTokenA ? base : quote,
      outputTokenInfo: isTokenA ? quote : base,
      collectFeeMode: poolState.collectFeeMode,
      tokenAAmount: poolState.tokenAAmount,
      tokenBAmount: poolState.tokenBAmount,
      liquidity: poolState.liquidity,
    }).liquidityDelta;

  // At the edge of its price range a pool takes one token only.
  if (isSingleSidedA(poolState)) {
    return { liquidity: liquidityFrom(true), excessA: false };
  }
  if (isSingleSidedB(poolState)) {
    return { liquidity: liquidityFrom(false), excessA: true };
  }
  const [fromA, fromB] = [liquidityFrom(true), liquidityFrom(false)];
  return { liquidity: fromA < fromB ? fromA : fromB, excessA: fromA > fromB };
}

/**
 * The zap swaps through the pool whatever does not fit its price, then deposits. This finds that
 * swap by bisection, and the liquidity and price change that come out of it.
 */
async function simulateDeposit(
  context: Context,
  pool: LoadedPool,
  amountA: bigint,
  amountB: bigint
) {
  const { state, base, quote } = pool;
  const client = new CpAmm(context.rpc);
  const currentPoint = await getCurrentPoint(context.rpc, state.activationType);

  const afterSwap = (sellsA: boolean, amountIn: bigint) => {
    const { minimumAmountOut, nextSqrtPrice } = client.getQuote2({
      inputTokenMint: sellsA ? state.tokenAMint : state.tokenBMint,
      slippage: 0,
      poolState: state,
      currentPoint,
      inputTokenInfo: sellsA ? base : quote,
      outputTokenInfo: sellsA ? quote : base,
      tokenADecimal: base.mint.data.decimals,
      tokenBDecimal: quote.mint.data.decimals,
      hasReferral: false,
      swapMode: SwapMode.ExactIn,
      amountIn,
    });
    const a = sellsA ? amountA - amountIn : amountA + minimumAmountOut!;
    const b = sellsA ? amountB + minimumAmountOut! : amountB - amountIn;
    const poolState = { ...state, sqrtPrice: nextSqrtPrice };
    return { a, b, sqrtPrice: nextSqrtPrice, ...depositOf(client, pool, poolState, a, b) };
  };

  let best = {
    a: amountA,
    b: amountB,
    sqrtPrice: state.sqrtPrice,
    ...depositOf(client, pool, state, amountA, amountB),
  };
  const sellsA = best.excessA;
  let low = 0n;
  let high = sellsA ? amountA : amountB;
  while (high - low > 1n) {
    const middle = (low + high) / 2n;
    const swapped = withinRange(() => afterSwap(sellsA, middle));
    if (swapped?.excessA === sellsA) {
      low = middle;
    } else {
      high = middle;
    }
    if (swapped && swapped.liquidity > best.liquidity) {
      best = swapped;
    }
  }
  const moved = best.sqrtPrice - state.sqrtPrice;
  const priceChangeBps = Number(((moved < 0n ? -moved : moved) * 10_000n) / state.sqrtPrice) + 1;
  return { ...best, priceChangeBps };
}

/** The SDK prices the swap with what one input token buys, on the pool and on Jupiter. */
async function quoteOneToken(
  context: Context,
  { state, base, quote }: LoadedPool,
  input: ZapIn,
  user: Address
) {
  const isTokenA = input.inputMint === state.tokenAMint;
  const inAmount = 10n ** BigInt((isTokenA ? base : quote).mint.data.decimals);
  const [currentSlot, currentTime] = await Promise.all([
    getCurrentPoint(context.rpc, ActivationType.Slot),
    getCurrentPoint(context.rpc, ActivationType.Timestamp),
  ]);
  const dammV2Quote = withinRange(() =>
    new CpAmm(context.rpc).getQuote({
      inAmount,
      inputTokenMint: input.inputMint,
      slippage: input.slippageBps,
      poolState: state,
      currentSlot,
      currentTime,
      tokenADecimal: base.mint.data.decimals,
      tokenBDecimal: quote.mint.data.decimals,
      inputTokenInfo: isTokenA ? base : quote,
      outputTokenInfo: isTokenA ? quote : base,
    })
  );
  const jupiterQuote = await getJupiterQuote(
    {
      inputMint: input.inputMint,
      outputMint: isTokenA ? state.tokenBMint : state.tokenAMint,
      amount: inAmount,
      user,
      queryParams: { slippageBps: input.slippageBps, ...jupiterQuoteOptions },
    },
    jupiterConfig(context)
  );
  return { dammV2Quote, jupiterQuote };
}

const zapParams = (input: ZapIn, owner: TransactionSigner, positionNftMint: Address) => ({
  user: owner,
  inputTokenMint: input.inputMint,
  pool: input.pool,
  positionNftMint,
  maxSqrtPriceChangeBps: input.slippageBps,
  maxTransferAmountExtendPercentage: 0,
  slippageBps: input.slippageBps,
});

/** Zaps a token of the pool: Jupiter swaps a part of it, or the pool does while depositing. */
async function planDirect(
  context: Context,
  pool: LoadedPool,
  input: ZapIn,
  amountIn: bigint,
  common: ReturnType<typeof zapParams>
) {
  const params = await createZap(context).getZapInDammV2DirectPoolParams({
    ...common,
    ...(await quoteOneToken(context, pool, input, common.user.address)),
    amountIn,
    jupiterQuoteOptions,
  });
  const { swapInEstimate, isTokenA } = params;
  if (swapInEstimate.route !== ZapInDammV2PoolSwapRoute.Jupiter) {
    const deposit = await simulateDeposit(
      context,
      pool,
      isTokenA ? amountIn : 0n,
      isTokenA ? 0n : amountIn
    );
    const swapped = amountIn - (isTokenA ? deposit.a : deposit.b);
    return { params, deposit, route: 'pool', swapped };
  }
  const [kept, bought] = [params.amount, params.maxTransferAmount];
  const deposit = await simulateDeposit(
    context,
    pool,
    isTokenA ? kept : bought,
    isTokenA ? bought : kept
  );
  return { params, deposit, route: 'jupiter', swapped: swapInEstimate.inAmount };
}

/** Zaps any other token: Jupiter swaps all of it into the two tokens of the pool. */
async function planIndirect(
  context: Context,
  pool: LoadedPool,
  input: ZapIn,
  amountIn: bigint,
  inputDecimals: number,
  common: ReturnType<typeof zapParams>
) {
  const { tokenAMint, tokenBMint } = pool.state;
  requireMainnet(context, [tokenAMint, tokenBMint]);
  const [jupiterQuoteToA, jupiterQuoteToB] = await Promise.all(
    [tokenAMint, tokenBMint].map((outputMint) =>
      getJupiterQuote(
        {
          inputMint: input.inputMint,
          outputMint,
          amount: 10n ** BigInt(inputDecimals),
          user: common.user.address,
          queryParams: { slippageBps: input.slippageBps, ...splitQuoteOptions },
        },
        jupiterConfig(context)
      )
    )
  );
  // With one route the zap swaps into that token, and the pool swaps the rest.
  if (!jupiterQuoteToA && !jupiterQuoteToB) {
    throw invalidInput(
      `Jupiter has no route from ${input.inputMint} to ${tokenAMint} or ${tokenBMint}. Pick a token of the pool`
    );
  }
  const params = (await createZap(context).getZapInDammV2IndirectPoolParams({
    ...common,
    amountIn,
    jupiterQuoteToA: jupiterQuoteToA ?? null,
    jupiterQuoteToB: jupiterQuoteToB ?? null,
    jupiterQuoteOptions: splitQuoteOptions,
  }))!;
  const deposit = await simulateDeposit(
    context,
    pool,
    params.maxTransferAmountA,
    params.maxTransferAmountB
  );
  return { params, deposit, route: 'jupiter', swapped: amountIn };
}

export const zapInDammV2 = defineCommand({
  name: 'zap-in-damm-v2',
  product: 'zap',
  access: 'write',
  summary: 'Add liquidity to a DAMM v2 pool from a single token',
  input: z.strictObject({
    ...zapInInput,
    position: address(
      'NFT mint of a position to deposit into. Without it a new position is opened'
    ).optional(),
  }),
  async run(context, input) {
    const owner = await context.wallet();
    const [pool, { amountIn, inputDecimals }] = await Promise.all([
      loadPool(context, input.pool),
      readInput(context, input),
    ]);
    const { state, base, quote } = pool;
    const existing = input.position
      ? await findPosition(context, input.pool, owner.address, input.position)
      : undefined;
    const newNft = existing ? undefined : await generateKeyPairSigner();
    const nftMint = existing?.positionState.nftMint ?? newNft!.address;

    const common = zapParams(input, owner, nftMint);
    const isPoolToken =
      input.inputMint === state.tokenAMint || input.inputMint === state.tokenBMint;
    const { params, deposit, route, swapped } = isPoolToken
      ? await planDirect(context, pool, input, amountIn, common)
      : await planIndirect(context, pool, input, amountIn, inputDecimals, common);

    const built = await createZap(context).buildZapInDammV2Transaction({
      ...params,
      maxSqrtPricePostSwapChangeBps: input.slippageBps + deposit.priceChangeBps,
      minLiquidity: withSlippage(deposit.liquidity, input.slippageBps).min,
      ...(existing && {
        position: existing.position,
        positionNftAccount: existing.positionNftAccount,
      }),
    });
    if (newNft) {
      const { instructions } = await new CpAmm(context.rpc).createPosition({
        owner: owner.address,
        payer: owner,
        pool: input.pool,
        positionNft: newNft,
      });
      built.instructions.unshift(...instructions);
    }
    await context.send(toStep('Zap in', built));
    return {
      pool: input.pool,
      position: nftMint,
      route,
      swappedAmount: toUiAmount(swapped, inputDecimals),
      expectedBase: toUi(base, deposit.a),
      expectedQuote: toUi(quote, deposit.b),
    };
  },
});
