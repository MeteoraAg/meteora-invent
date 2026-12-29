import {
  buildLiquidityShape,
  LiquidityLayout,
  POSITION_MAX_RANGE,
  StrategyType,
  type Pool,
} from '@meteora-ag/dlmm-pro-sdk';
import {
  DlmmProDirectSwapQuoteRoute,
  estimateDlmmProDirectSwap,
  estimateDlmmProIndirectSwap,
  type EstimateDlmmProDirectSwapParams,
} from '@meteora-ag/zap-sdk';
import { generateKeyPairSigner, type TransactionSigner } from '@solana/kit';
import { z } from 'zod';
import { toUiAmount } from '../../core/amount';
import { defineCommand } from '../../core/command';
import type { Context } from '../../core/context';
import { invalidInput } from '../../core/errors';
import { integer, price } from '../../core/schema';
import { withSlippage } from '../damm-v2/shared';
import { loadPool, priceOfTick, tickAtOrAbove, tickAtOrBelow } from '../dlmm-pro/shared';
import {
  createZap,
  jupiterConfig,
  jupiterQuoteOptions,
  readInput,
  requireMainnet,
  splitQuoteOptions,
  swapRoute,
  toStep,
  zapInInput,
} from './shared';

const STRATEGIES = {
  spot: StrategyType.Spot,
  curve: StrategyType.Curve,
  'bid-ask': StrategyType.BidAsk,
  wave: StrategyType.Wave,
};

const LAYOUTS = {
  horizontal: LiquidityLayout.Horizontal,
  vertical: LiquidityLayout.Vertical,
};

/** Finds the swap that leaves both tokens in the proportion of the ranges, and the zap for it. */
async function planSwap(
  context: Context,
  { tokenXMint, tokenYMint, tickSpacing }: Pool,
  owner: TransactionSigner,
  estimateInput: EstimateDlmmProDirectSwapParams
) {
  const zap = createZap(context);
  const { inputTokenMint, amountIn, swapSlippageBps } = estimateInput;
  const zapInput = (multiplier: bigint) => ({
    user: owner,
    // One tick is one basis point of price.
    maxTickSlippage: Math.max(swapSlippageBps, tickSpacing),
    minMultiplier: withSlippage(multiplier, swapSlippageBps).min,
    maxTransferAmountExtendPercentage: 0,
  });

  if (inputTokenMint !== tokenXMint && inputTokenMint !== tokenYMint) {
    requireMainnet(context, [tokenXMint, tokenYMint]);
    const { result, context: estimate } = await estimateDlmmProIndirectSwap({
      ...estimateInput,
      jupiterQuoteOptions: splitQuoteOptions,
    });
    const params = await zap.getZapInDlmmProIndirectParams({
      ...estimate,
      ...zapInput(result.multiplier),
      indirectSwapEstimate: result,
    });
    return { params, result, route: 'jupiter', swapped: amountIn };
  }

  const { result, context: estimate } = await estimateDlmmProDirectSwap({
    ...estimateInput,
    jupiterQuoteOptions,
  });
  const params = await zap.getZapInDlmmProDirectParams({
    ...estimate,
    ...zapInput(result.multiplier),
    directSwapEstimate: result,
  });
  const isPoolSwap = result.quote?.route === DlmmProDirectSwapQuoteRoute.DlmmPro;
  const swapped = result.swapAmount;
  return { params, result, route: swapRoute(swapped, isPoolSwap), swapped };
}

export const zapInDlmmPro = defineCommand({
  name: 'zap-in-dlmm-pro',
  product: 'zap',
  access: 'write',
  summary: 'Open a DLMM Pro position over a price range from a single token',
  input: z.strictObject({
    ...zapInInput,
    minPrice: price('Lower price of the range, token Y per token X. Rounds down to a usable tick'),
    maxPrice: price('Upper price of the range. Rounds up to a usable tick'),
    strategy: z.enum(['spot', 'curve', 'bid-ask', 'wave']).prefault('spot').meta({
      description:
        'spot is even, curve peaks at the current price, bid-ask at the edges, wave rises to the edges',
    }),
    layout: z
      .enum(['horizontal', 'vertical'])
      .prefault('horizontal')
      .meta({ description: 'Stack the ranges of the shape, or place them side by side' }),
    maxRanges: integer('Most ranges to build the shape from. Fewer cost less rent', {
      min: 1,
      max: POSITION_MAX_RANGE,
    }).prefault(10),
  }),
  async run(context, input) {
    const owner = await context.wallet();
    const [{ state, grid }, { amountIn, inputDecimals }] = await Promise.all([
      loadPool(context, input.pool),
      readInput(context, input),
    ]);
    const minTickId = tickAtOrBelow(grid, input.minPrice);
    const upperTickId = tickAtOrAbove(grid, input.maxPrice);
    if (upperTickId <= minTickId) {
      throw invalidInput('--max-price must be above --min-price');
    }
    const { ranges } = buildLiquidityShape({
      strategy: STRATEGIES[input.strategy],
      layout: LAYOUTS[input.layout],
      maxRanges: input.maxRanges,
      minTickId,
      maxTickId: upperTickId - state.tickSpacing,
      tickSpacing: state.tickSpacing,
      currentTickId: state.tickCurrentId,
    });

    const { params, result, route, swapped } = await planSwap(context, state, owner, {
      user: owner.address,
      rpc: context.rpc,
      pool: input.pool,
      inputTokenMint: input.inputMint,
      amountIn,
      swapSlippageBps: input.slippageBps,
      ranges,
      config: jupiterConfig(context),
    });
    const nftMint = await generateKeyPairSigner();
    const built = await createZap(context).buildZapInDlmmProTransaction({ ...params, nftMint });
    await context.send(toStep('Zap in', built));
    return {
      pool: input.pool,
      position: nftMint.address,
      minPrice: priceOfTick(grid, Math.min(...ranges.map(({ tickLowerId }) => tickLowerId))),
      maxPrice: priceOfTick(grid, Math.max(...ranges.map(({ tickUpperId }) => tickUpperId))),
      route,
      swappedAmount: toUiAmount(swapped, inputDecimals),
      expectedX: toUiAmount(result.postSwapX, grid.decimalsX),
      expectedY: toUiAmount(result.postSwapY, grid.decimalsY),
    };
  },
});
