import { derivePosition } from '@meteora-ag/dlmm';
import { z } from 'zod';
import { toBaseUnits } from '../../core/amount';
import { defineCommand } from '../../core/command';
import type { Context } from '../../core/context';
import { invalidInput } from '../../core/errors';
import { address, amount, point, price } from '../../core/schema';
import type { Step } from '../../core/transaction';
import {
  binAtOrAbove,
  binAtOrBelow,
  loadPool,
  pool,
  priceGrid,
  priceOfBin,
  sdkPriceOfBin,
} from './shared';

const seedInput = {
  pool: pool(),
  seedAmount: amount('Token X to seed, taken from the wallet'),
  owner: address('Owner of the positions. Defaults to the wallet').optional(),
  feeOwner: address('Wallet the fees of the positions go to. Defaults to the owner').optional(),
  lockReleasePoint: point(
    'Slot or timestamp, in the activation type of the pool, until which the liquidity cannot be withdrawn'
  ).prefault(0),
};

async function loadSeed(context: Context, input: z.output<z.ZodObject<typeof seedInput>>) {
  const wallet = await context.wallet();
  const dlmm = await loadPool(context, input.pool);
  const grid = priceGrid(dlmm);
  const owner = input.owner ?? wallet.address;
  return {
    wallet,
    dlmm,
    grid,
    seedAmount: toBaseUnits(input.seedAmount, grid.decimalsX),
    owner,
    feeOwner: input.feeOwner ?? owner,
  };
}

const seedLiquidityLfg = defineCommand({
  name: 'dlmm-seed-liquidity-lfg',
  product: 'dlmm',
  access: 'write',
  summary: 'Seed a pool that has not activated yet with token X along a price curve',
  input: z.strictObject({
    ...seedInput,
    minPrice: price('Lowest price of the curve, at or above the pool price. Rounds down to a bin'),
    maxPrice: price('Price the curve ends below. Rounds up to a bin'),
    curvature: z.number().min(0.05).max(100).prefault(0.6).meta({
      description:
        'Shape of the curve, 0.05 to 100. Above 1 puts more at the low prices, below 1 more at the high prices',
    }),
  }),
  async run(context, input) {
    const { wallet, dlmm, grid, seedAmount, owner, feeOwner } = await loadSeed(context, input);
    const minBinId = binAtOrBelow(grid, input.minPrice);
    const maxBinId = binAtOrAbove(grid, input.maxPrice);

    // The wallet as the base of the position addresses makes a second run finish a partial one.
    const seed = await dlmm.seedLiquidity(
      owner,
      seedAmount,
      input.curvature,
      sdkPriceOfBin(grid, minBinId),
      sdkPriceOfBin(grid, maxBinId),
      wallet,
      wallet,
      feeOwner,
      wallet,
      input.lockReleasePoint,
      true
    );
    const proof = seed.sendPositionOwnerTokenProveIxs;
    const steps: Step[] = [
      ...(proof.length > 0
        ? [{ label: 'Send ownership proof to the position owner', instructions: proof }]
        : []),
      ...seed.initializeBinArraysAndPositionIxs.map((instructions, index) => ({
        label: `Create accounts ${index + 1} of ${seed.initializeBinArraysAndPositionIxs.length}`,
        instructions,
        dependsOnPrevious: proof.length > 0,
      })),
      ...seed.addLiquidityIxs.map((instructions, index) => ({
        label: `Deposit ${index + 1} of ${seed.addLiquidityIxs.length}`,
        instructions,
        dependsOnPrevious: true,
      })),
    ];
    await context.send(...steps);
    return {
      pool: input.pool,
      owner,
      feeOwner,
      seedAmount: input.seedAmount,
      minPrice: priceOfBin(grid, minBinId),
      maxPrice: priceOfBin(grid, maxBinId),
    };
  },
});

const seedLiquiditySingleBin = defineCommand({
  name: 'dlmm-seed-liquidity-single-bin',
  product: 'dlmm',
  access: 'write',
  summary: 'Seed a pool that has not activated yet with token X at one price',
  input: z.strictObject({
    ...seedInput,
    price: price('Token Y per token X, at or above the pool price. Rounds up to a bin'),
  }),
  async run(context, input) {
    const { wallet, dlmm, grid, seedAmount, owner, feeOwner } = await loadSeed(context, input);
    const binId = binAtOrAbove(grid, input.price);
    if (binId < dlmm.lbPair.activeId) {
      throw invalidInput(
        `--price must be at or above the pool price of ${priceOfBin(grid, dlmm.lbPair.activeId)}`
      );
    }
    const { instructions } = await dlmm.seedLiquiditySingleBin(
      wallet,
      wallet,
      seedAmount,
      sdkPriceOfBin(grid, binId),
      true,
      owner,
      feeOwner,
      wallet,
      input.lockReleasePoint,
      true
    );
    await context.send({ label: 'Seed liquidity', instructions });
    const [position] = await derivePosition(
      input.pool,
      wallet.address,
      binId,
      1,
      dlmm.programAddress
    );
    return {
      pool: input.pool,
      position,
      owner,
      feeOwner,
      seedAmount: input.seedAmount,
      price: priceOfBin(grid, binId),
    };
  },
});

export const launchCommands = [seedLiquidityLfg, seedLiquiditySingleBin];
