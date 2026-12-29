import {
  deriveEventAuthority,
  getSetPermissionlessOperationBitsInstruction,
  POSITION_MAX_LENGTH,
  ResizeSide,
} from '@meteora-ag/dlmm';
import { z } from 'zod';
import { toBaseUnits, toUiAmount } from '../../core/amount';
import { defineCommand } from '../../core/command';
import type { Context } from '../../core/context';
import { invalidInput } from '../../core/errors';
import { amount, slippageBps } from '../../core/schema';
import {
  binAtOrAbove,
  binAtOrBelow,
  findPosition,
  loadPool,
  pool,
  position,
  priceGrid,
  priceOfBin,
  rangePrice,
  strategy,
  toSteps,
} from './shared';

const rebalancePosition = defineCommand({
  name: 'dlmm-rebalance-position',
  product: 'dlmm',
  access: 'write',
  summary: 'Center a position on the current price and put its liquidity and fees back into it',
  input: z.strictObject({
    pool: pool(),
    position: position(),
    strategy: strategy(),
    amountX: amount('Token X to add from the wallet').prefault('0'),
    amountY: amount('Token Y to add from the wallet').prefault('0'),
    slippageBps: slippageBps(),
  }),
  async run(context, input) {
    const owner = await context.wallet();
    const dlmm = await loadPool(context, input.pool);
    const grid = priceGrid(dlmm);
    const { publicKey, positionData } = await findPosition(dlmm, owner.address, input.position);
    const simulation = await dlmm.simulateRebalancePositionWithBalancedStrategy(
      publicKey,
      positionData,
      input.strategy,
      toBaseUnits(input.amountX, grid.decimalsX),
      toBaseUnits(input.amountY, grid.decimalsY),
      0,
      0
    );
    const { initBinArrayInstructions, rebalancePositionInstruction } = await dlmm.rebalancePosition(
      simulation,
      Math.max(1, Math.ceil(input.slippageBps / grid.binStep)),
      owner,
      owner,
      input.slippageBps / 100
    );
    const rebalance = { label: 'Rebalance position', instructions: rebalancePositionInstruction };
    await context.send(
      ...(initBinArrayInstructions.length > 0
        ? [
            { label: 'Initialize bin arrays', instructions: initBinArrayInstructions },
            { ...rebalance, dependsOnPrevious: true },
          ]
        : [rebalance])
    );
    const { rebalancePosition: moved, simulationResult } = simulation;
    return {
      pool: input.pool,
      position: publicKey,
      minPrice: priceOfBin(grid, moved.lowerBinId),
      maxPrice: priceOfBin(grid, moved.upperBinId),
      paidX: toUiAmount(simulationResult.actualAmountXDeposited, grid.decimalsX),
      paidY: toUiAmount(simulationResult.actualAmountYDeposited, grid.decimalsY),
      receivedX: toUiAmount(simulationResult.actualAmountXWithdrawn, grid.decimalsX),
      receivedY: toUiAmount(simulationResult.actualAmountYWithdrawn, grid.decimalsY),
    };
  },
});

const resizeInput = {
  pool: pool(),
  position: position(),
  minPrice: rangePrice('Lower').optional(),
  maxPrice: rangePrice('Upper').optional(),
};

async function loadResize(context: Context, input: z.output<z.ZodObject<typeof resizeInput>>) {
  if (input.minPrice === undefined && input.maxPrice === undefined) {
    throw invalidInput('Pass --min-price, --max-price or both');
  }
  const owner = await context.wallet();
  const dlmm = await loadPool(context, input.pool);
  const grid = priceGrid(dlmm);
  const target = await findPosition(dlmm, owner.address, input.position);
  const { lowerBinId, upperBinId } = target.positionData;
  const minBinId = input.minPrice ? binAtOrBelow(grid, input.minPrice) : lowerBinId;
  const maxBinId = input.maxPrice ? binAtOrAbove(grid, input.maxPrice) : upperBinId;
  const result = {
    pool: input.pool,
    position: target.publicKey,
    minPrice: priceOfBin(grid, minBinId),
    maxPrice: priceOfBin(grid, maxBinId),
    bins: maxBinId - minBinId + 1,
  };
  return { owner, dlmm, target, minBinId, maxBinId, result };
}

/** Each chunk of a resize starts from the length the one before it leaves. */
const toSequentialSteps = (...[label, chunks]: Parameters<typeof toSteps>) =>
  toSteps(label, chunks).map((step, index) => ({ ...step, dependsOnPrevious: index > 0 }));

const increasePositionLength = defineCommand({
  name: 'dlmm-increase-position-length',
  product: 'dlmm',
  access: 'write',
  summary: 'Widen the price range of a position without depositing',
  input: z.strictObject(resizeInput),
  async run(context, input) {
    const { owner, dlmm, target, minBinId, maxBinId, result } = await loadResize(context, input);
    const { lowerBinId, upperBinId } = target.positionData;
    if (minBinId > lowerBinId || maxBinId < upperBinId) {
      throw invalidInput(
        'The new range must cover the current one. To shrink it, run dlmm-decrease-position-length'
      );
    }
    if (result.bins > Number(POSITION_MAX_LENGTH)) {
      throw invalidInput(`A position spans at most ${POSITION_MAX_LENGTH} bins`);
    }
    const sides = [
      { side: ResizeSide.Lower, length: lowerBinId - minBinId },
      { side: ResizeSide.Upper, length: maxBinId - upperBinId },
    ].filter(({ length }) => length > 0);
    if (sides.length === 0) {
      throw invalidInput('The position already covers this range');
    }
    const chunks = [];
    for (const { side, length } of sides) {
      const built = await dlmm.increasePositionLength(target.publicKey, side, length, owner, owner);
      chunks.push(...(built ?? []));
    }
    await context.send(...toSequentialSteps('Increase position length', chunks));
    return result;
  },
});

const decreasePositionLength = defineCommand({
  name: 'dlmm-decrease-position-length',
  product: 'dlmm',
  access: 'write',
  summary: 'Narrow the price range of a position by dropping empty bins and get their rent back',
  input: z.strictObject(resizeInput),
  async run(context, input) {
    const { owner, dlmm, target, minBinId, maxBinId, result } = await loadResize(context, input);
    const { lowerBinId, upperBinId, positionBinData } = target.positionData;
    if (minBinId < lowerBinId || maxBinId > upperBinId || maxBinId < minBinId) {
      throw invalidInput('The new range must be inside the current one');
    }
    const dropsLiquidity = positionBinData.some(
      (bin) => (bin.binId < minBinId || bin.binId > maxBinId) && bin.positionLiquidity !== '0'
    );
    if (dropsLiquidity) {
      throw invalidInput(
        'Bins outside the new range hold liquidity. Withdraw it first with dlmm-remove-liquidity'
      );
    }
    const sides = [
      { side: ResizeSide.Lower, length: minBinId - lowerBinId },
      { side: ResizeSide.Upper, length: upperBinId - maxBinId },
    ].filter(({ length }) => length > 0);
    if (sides.length === 0) {
      throw invalidInput('The position already has this range');
    }
    const chunks = [];
    for (const { side, length } of sides) {
      const built = await dlmm.decreasePositionLength(target.publicKey, side, length, owner);
      chunks.push(...(built ?? []));
    }
    await context.send(...toSequentialSteps('Decrease position length', chunks));
    return result;
  },
});

const setPermissionlessClaim = defineCommand({
  name: 'dlmm-set-permissionless-claim',
  product: 'dlmm',
  access: 'write',
  summary: 'Let any wallet claim the fees of a position to its fee owner, or stop that',
  input: z.strictObject({
    pool: pool(),
    position: position(),
    enabled: z.boolean().prefault(true).meta({ description: 'Whether anyone can claim' }),
  }),
  async run(context, input) {
    const owner = await context.wallet();
    const dlmm = await loadPool(context, input.pool);
    const { publicKey } = await findPosition(dlmm, owner.address, input.position);
    const instructions = input.enabled
      ? (await dlmm.enablePositionPermissionlessClaimFee({ position: publicKey, owner }))
          .instructions
      : [
          getSetPermissionlessOperationBitsInstruction({
            position: publicKey,
            owner,
            eventAuthority: (await deriveEventAuthority(dlmm.programAddress))[0],
            program: dlmm.programAddress,
            bits: 0,
          }),
        ];
    await context.send({ label: 'Set permissionless claim', instructions });
    return { pool: input.pool, position: publicKey, enabled: input.enabled };
  },
});

export const resizeCommands = [
  rebalancePosition,
  increasePositionLength,
  decreasePositionLength,
  setPermissionlessClaim,
];
