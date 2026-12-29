import {
  DEFAULT_BIN_PER_POSITION,
  getAndCapMaxActiveBinSlippage,
  MAX_ACTIVE_BIN_SLIPPAGE,
  type default as DLMM,
} from '@meteora-ag/dlmm';
import {
  DlmmDirectSwapQuoteRoute,
  DlmmSingleSided,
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
  binsMoved,
  createZap,
  createZapBinArrays,
  jupiterConfig,
  jupiterQuoteOptions,
  readInput,
  requireMainnet,
  splitQuoteOptions,
  swapRoute,
  toStep,
  zapInInput,
} from './shared';

/** A range entirely above or below the current price holds one token only. */
function singleSidedOf(minDeltaId: number, maxDeltaId: number) {
  if (minDeltaId > 0) {
    return DlmmSingleSided.X;
  }
  return maxDeltaId < 0 ? DlmmSingleSided.Y : undefined;
}

/** Finds the swap that leaves both tokens in the proportion of the range, and the zap for it. */
async function planSwap(
  context: Context,
  dlmm: DLMM,
  owner: TransactionSigner,
  estimateInput: EstimateDlmmDirectSwapParams
) {
  const zap = createZap(context);
  const { tokenXMint, tokenYMint, binStep } = dlmm.lbPair;
  const { inputTokenMint, amountIn, minDeltaId, swapSlippageBps } = estimateInput;
  const slippage = swapSlippageBps / 100;
  const activeBinSlippage = getAndCapMaxActiveBinSlippage(
    slippage,
    binStep,
    MAX_ACTIVE_BIN_SLIPPAGE
  );
  const zapInput = {
    user: owner,
    favorXInActiveId: minDeltaId >= 0,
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
      maxActiveBinSlippage: activeBinSlippage,
      indirectSwapEstimate: result,
    });
    return { params, result, route: 'jupiter', swapped: amountIn };
  }

  const { result, context: estimate } = await estimateDlmmDirectSwap({
    ...estimateInput,
    jupiterQuoteOptions,
  });
  const poolQuote =
    result.quote?.route === DlmmDirectSwapQuoteRoute.Dlmm ? result.quote.originalQuote : undefined;
  const params = await zap.getZapInDlmmDirectParams({
    ...estimate,
    ...zapInput,
    maxActiveBinSlippage:
      activeBinSlippage + (poolQuote ? await binsMoved(dlmm, poolQuote.endPrice) : 0),
    directSwapEstimate: result,
  });
  const swapped = result.swapAmount;
  return { params, result, route: swapRoute(swapped, poolQuote !== undefined), swapped };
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
      strategy: input.strategy,
      singleSided: singleSidedOf(minDeltaId, maxDeltaId),
      config: jupiterConfig(context),
    });
    const position = await generateKeyPairSigner();
    const built = await createZap(context).buildZapInDlmmTransaction({ ...params, position });
    built.instructions.unshift(...(await createZapBinArrays(dlmm, minBinId, owner)));
    await context.send(toStep('Zap in', built));
    return {
      pool: input.pool,
      position: position.address,
      minPrice: priceOfBin(grid, minBinId),
      maxPrice: priceOfBin(grid, maxBinId),
      route,
      swappedAmount: toUiAmount(swapped, inputDecimals),
      expectedX: toUiAmount(result.postSwapX, grid.decimalsX),
      expectedY: toUiAmount(result.postSwapY, grid.decimalsY),
    };
  },
});
