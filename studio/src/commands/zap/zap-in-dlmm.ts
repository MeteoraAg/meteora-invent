import {
  DEFAULT_BIN_PER_POSITION,
  getAndCapMaxActiveBinSlippage,
  MAX_ACTIVE_BIN_SLIPPAGE,
  type default as DLMM,
} from '@meteora-ag/dlmm';
import {
  DlmmDirectSwapQuoteRoute,
  estimateDlmmDirectSwap,
  estimateDlmmIndirectSwap,
  type EstimateDlmmDirectSwapParams,
} from '@meteora-ag/zap-sdk';
import { generateKeyPairSigner, type TransactionSigner } from '@solana/kit';
import { z } from 'zod';
import { toUiAmount } from '../../core/amount';
import { defineCommand } from '../../core/command';
import type { Context } from '../../core/context';
import { invalidInput } from '../../core/errors';
import {
  binAtOrAbove,
  binAtOrBelow,
  loadPool,
  priceGrid,
  priceOfBin,
  rangePrice,
  strategy,
} from '../dlmm/shared';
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

/** Finds the swap that leaves both tokens in the proportion of the range, and the zap for it. */
async function planSwap(
  context: Context,
  dlmm: DLMM,
  owner: TransactionSigner,
  estimateInput: EstimateDlmmDirectSwapParams & { favorXInActiveId: boolean }
) {
  const zap = createZap(context);
  const { tokenXMint, tokenYMint, binStep } = dlmm.lbPair;
  const { inputTokenMint, amountIn, swapSlippageBps, favorXInActiveId } = estimateInput;
  const slippage = swapSlippageBps / 100;
  const zapInput = {
    user: owner,
    maxActiveBinSlippage: getAndCapMaxActiveBinSlippage(slippage, binStep, MAX_ACTIVE_BIN_SLIPPAGE),
    favorXInActiveId,
    // A swap through the pool is estimated at its minimum output, so the rest may be deposited too.
    maxTransferAmountExtendPercentage: slippage,
  };

  if (inputTokenMint !== tokenXMint && inputTokenMint !== tokenYMint) {
    requireMainnet(context, [tokenXMint, tokenYMint]);
    const { result, context: estimate } = await estimateDlmmIndirectSwap({
      ...estimateInput,
      jupiterQuoteOptions: splitQuoteOptions,
    });
    const params = await zap.getZapInDlmmIndirectParams({
      ...estimate,
      ...zapInput,
      indirectSwapEstimate: result,
    });
    return { params, result, route: 'jupiter', swapped: amountIn };
  }

  const { result, context: estimate } = await estimateDlmmDirectSwap({
    ...estimateInput,
    jupiterQuoteOptions,
  });
  const params = await zap.getZapInDlmmDirectParams({
    ...estimate,
    ...zapInput,
    directSwapEstimate: result,
  });
  const swapped = result.swapAmount;
  const isPoolSwap = result.quote?.route === DlmmDirectSwapQuoteRoute.Dlmm;
  return { params, result, route: swapRoute(swapped, isPoolSwap), swapped };
}

export const zapInDlmm = defineCommand({
  name: 'zap-in-dlmm',
  product: 'zap',
  access: 'write',
  summary: 'Open a DLMM position over a price range from a single token',
  input: z.strictObject({
    ...zapInInput,
    minPrice: rangePrice('Lower'),
    maxPrice: rangePrice('Upper'),
    strategy: strategy(),
  }),
  async run(context, input) {
    const owner = await context.wallet();
    const [dlmm, { amountIn, inputDecimals }] = await Promise.all([
      loadPool(context, input.pool),
      readInput(context, input),
    ]);
    const grid = priceGrid(dlmm);
    const minBinId = binAtOrBelow(grid, input.minPrice);
    const maxBinId = binAtOrAbove(grid, input.maxPrice);
    if (maxBinId < minBinId) {
      throw invalidInput('--max-price must not be below --min-price');
    }
    const width = maxBinId - minBinId + 1;
    if (width > Number(DEFAULT_BIN_PER_POSITION)) {
      throw invalidInput(
        `The range spans ${width} bins and a zap opens a position of at most ${DEFAULT_BIN_PER_POSITION}. Narrow it`
      );
    }

    const minDeltaId = minBinId - dlmm.lbPair.activeId;
    const maxDeltaId = maxBinId - dlmm.lbPair.activeId;
    const { params, result, route, swapped } = await planSwap(context, dlmm, owner, {
      user: owner.address,
      rpc: context.rpc,
      lbPair: input.pool,
      inputTokenMint: input.inputMint,
      amountIn,
      swapSlippageBps: input.slippageBps,
      minDeltaId,
      maxDeltaId,
      // A range that starts at the current price takes token X alone.
      favorXInActiveId: minDeltaId === 0,
      strategy: input.strategy,
      config: jupiterConfig(context),
    });
    const position = await generateKeyPairSigner();
    const built = await createZap(context).buildZapInDlmmTransaction({ ...params, position });
    await context.send(toStep('Zap in', built));
    return {
      pool: input.pool,
      position: position.address,
      minPrice: priceOfBin(grid, params.activeId + minDeltaId),
      maxPrice: priceOfBin(grid, params.activeId + maxDeltaId),
      route,
      swappedAmount: toUiAmount(swapped, inputDecimals),
      expectedX: toUiAmount(result.postSwapX, grid.decimalsX),
      expectedY: toUiAmount(result.postSwapY, grid.decimalsY),
    };
  },
});
