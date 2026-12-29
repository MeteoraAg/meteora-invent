import { getBinArrayIndexesCoverage } from '@meteora-ag/dlmm';
import { DlmmDirectSwapQuoteRoute, estimateDlmmRebalanceSwap } from '@meteora-ag/zap-sdk';
import { z } from 'zod';
import { toUiAmount } from '../../core/amount';
import { defineCommand } from '../../core/command';
import { address, slippageBps } from '../../core/schema';
import { findPosition, loadPool, position, priceGrid, priceOfBin, strategy } from '../dlmm/shared';
import {
  binsMoved,
  createZap,
  createZapBinArrays,
  jupiterConfig,
  jupiterQuoteOptions,
  toStep,
} from './shared';

const rebalanceDlmmPosition = defineCommand({
  name: 'zap-rebalance-dlmm-position',
  product: 'zap',
  access: 'write',
  summary: 'Center a DLMM position on the current price, swapping so both sides are funded',
  input: z.strictObject({
    pool: address('Pool address'),
    position: position(),
    strategy: strategy(),
    slippageBps: slippageBps(),
  }),
  async run(context, input) {
    const owner = await context.wallet();
    const dlmm = await loadPool(context, input.pool);
    const target = await findPosition(dlmm, owner.address, input.position);
    const { lowerBinId, upperBinId } = target.positionData;
    const width = upperBinId - lowerBinId + 1;
    const minDeltaId = -Math.floor((width - 1) / 2);
    const maxDeltaId = minDeltaId + width - 1;

    const { result, context: estimate } = await estimateDlmmRebalanceSwap({
      user: owner.address,
      rpc: context.rpc,
      lbPair: input.pool,
      position: target.publicKey,
      minDeltaId,
      maxDeltaId,
      strategy: input.strategy,
      swapSlippageBps: input.slippageBps,
      jupiterQuoteOptions,
      config: jupiterConfig(context),
    });
    const { activeId, binStep } = dlmm.lbPair;
    const movedBins =
      result.quote?.route === DlmmDirectSwapQuoteRoute.Dlmm
        ? await binsMoved(dlmm, result.quote.originalQuote.endPrice)
        : 0;
    const built = await createZap(context).rebalanceDlmmPosition({
      ...estimate,
      user: owner,
      // The swap of the rebalance moves the price itself, on top of the tolerance.
      liquiditySlippageBps: input.slippageBps + movedBins * binStep,
      favorXInActiveId: false,
      directSwapEstimate: result,
    });
    // The SDK creates the bin arrays of the new range, so only a range within one array needs more.
    const minBinId = activeId + minDeltaId;
    if (getBinArrayIndexesCoverage(minBinId, activeId + maxDeltaId).length === 1) {
      built.instructions.unshift(...(await createZapBinArrays(dlmm, minBinId, owner)));
    }
    await context.send(toStep('Rebalance position', built));

    const grid = priceGrid(dlmm);
    return {
      pool: input.pool,
      position: target.publicKey,
      minPrice: priceOfBin(grid, minBinId),
      maxPrice: priceOfBin(grid, activeId + maxDeltaId),
      expectedX: toUiAmount(built.estimation.afterSwap.tokenX, grid.decimalsX),
      expectedY: toUiAmount(built.estimation.afterSwap.tokenY, grid.decimalsY),
    };
  },
});

export const rebalanceCommands = [rebalanceDlmmPosition];
