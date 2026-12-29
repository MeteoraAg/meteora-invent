import DLMM, {
  buildLiquidityStrategyParameters,
  calculateTransferFeeExcludedAmount,
  DEFAULT_ADDRESS,
  getLiquidityStrategyParameterBuilder,
  StrategyType,
  toAmountIntoBins,
  type LbPosition,
  type TokenReserve,
} from '@meteora-ag/dlmm';
import { generateKeyPairSigner, type TransactionSigner } from '@solana/kit';
import { z } from 'zod';
import { toBaseUnits, toUiAmount } from '../../core/amount';
import { defineCommand } from '../../core/command';
import type { Context } from '../../core/context';
import { invalidInput } from '../../core/errors';
import { address, amount, bps, flag } from '../../core/schema';
import type { Step } from '../../core/transaction';
import {
  binAtOrAbove,
  binAtOrBelow,
  findPosition,
  findPositions,
  loadPool,
  pool,
  position,
  priceGrid,
  priceOfBin,
  rangePrice,
  strategy,
  toSteps,
  wholeUnits,
} from './shared';

const depositInput = {
  pool: pool(),
  amountX: amount('Token X to deposit').prefault('0'),
  amountY: amount('Token Y to deposit').prefault('0'),
  strategy: strategy(),
  slippageBps: bps('How far the current price can move before the deposit fails', {
    min: 1,
  }).prefault(100),
};

interface BinRange {
  minBinId: number;
  maxBinId: number;
}

/** Bins above the current price hold token X only, bins below it token Y only. */
function toDeposit(
  dlmm: DLMM,
  { minBinId, maxBinId }: BinRange,
  input: { amountX: string; amountY: string; strategy: StrategyType }
) {
  const totalX = toBaseUnits(input.amountX, dlmm.tokenX.mint.data.decimals);
  const totalY = toBaseUnits(input.amountY, dlmm.tokenY.mint.data.decimals);
  const { activeId } = dlmm.lbPair;
  if (minBinId > activeId && totalX === 0n) {
    throw invalidInput('The range is above the current price, so it takes --amount-x');
  }
  if (maxBinId < activeId && totalY === 0n) {
    throw invalidInput('The range is below the current price, so it takes --amount-y');
  }
  if (totalX === 0n && totalY === 0n) {
    throw invalidInput('Pass --amount-x, --amount-y or both');
  }
  return {
    totalX,
    totalY,
    strategy: { minBinId, maxBinId, strategyType: input.strategy, singleSidedX: totalY === 0n },
  };
}

/** The share of the amounts that the shape puts into the bins. */
function depositedAmounts(dlmm: DLMM, { totalX, totalY, strategy }: ReturnType<typeof toDeposit>) {
  const { activeId, binStep } = dlmm.lbPair;
  const minDeltaId = strategy.minBinId - activeId;
  const maxDeltaId = strategy.maxBinId - activeId;
  const { deltaX, deltaY, x0, y0 } = buildLiquidityStrategyParameters(
    totalX,
    totalY,
    minDeltaId,
    maxDeltaId,
    binStep,
    strategy.singleSidedX,
    activeId,
    getLiquidityStrategyParameterBuilder(strategy.strategyType)
  );
  const bins = toAmountIntoBins(
    activeId,
    minDeltaId,
    maxDeltaId,
    deltaX,
    deltaY,
    x0,
    y0,
    binStep,
    strategy.singleSidedX
  );
  return {
    depositedX: toUiAmount(
      bins.reduce((total, bin) => total + bin.amountX, 0n),
      dlmm.tokenX.mint.data.decimals
    ),
    depositedY: toUiAmount(
      bins.reduce((total, bin) => total + bin.amountY, 0n),
      dlmm.tokenY.mint.data.decimals
    ),
  };
}

const openPosition = defineCommand({
  name: 'dlmm-open-position',
  product: 'dlmm',
  access: 'write',
  summary: 'Open a position over a price range and deposit into it',
  input: z.strictObject({
    ...depositInput,
    minPrice: rangePrice('Lower'),
    maxPrice: rangePrice('Upper'),
  }),
  async run(context, input) {
    const owner = await context.wallet();
    const dlmm = await loadPool(context, input.pool);
    const grid = priceGrid(dlmm);
    const range = {
      minBinId: binAtOrBelow(grid, input.minPrice),
      maxBinId: binAtOrAbove(grid, input.maxPrice),
    };
    if (range.maxBinId < range.minBinId) {
      throw invalidInput('--max-price must not be below --min-price');
    }
    const deposit = toDeposit(dlmm, range, input);

    const { instructionsByPositions } =
      await dlmm.initializeMultiplePositionAndAddLiquidityByStrategy(
        (count) => Promise.all(Array.from({ length: count }, () => generateKeyPairSigner())),
        deposit.totalX,
        deposit.totalY,
        deposit.strategy,
        owner,
        owner,
        input.slippageBps / 100
      );

    const steps = instructionsByPositions.flatMap(
      ({ initializeAtaIxs, initializePositionIx, addLiquidityIxs }, index): Step[] => {
        const name =
          instructionsByPositions.length > 1
            ? ` ${index + 1} of ${instructionsByPositions.length}`
            : '';
        return [
          {
            label: `Open position${name}`,
            instructions: [...initializeAtaIxs, initializePositionIx],
          },
          ...addLiquidityIxs.map((instructions, chunk) => ({
            label: `Add liquidity to position${name}, part ${chunk + 1} of ${addLiquidityIxs.length}`,
            instructions,
            dependsOnPrevious: true,
          })),
        ];
      }
    );
    await context.send(...steps);

    return {
      pool: input.pool,
      positions: instructionsByPositions.map(({ positionKeypair }) => positionKeypair.address),
      minPrice: priceOfBin(grid, range.minBinId),
      maxPrice: priceOfBin(grid, range.maxBinId),
      bins: range.maxBinId - range.minBinId + 1,
      ...depositedAmounts(dlmm, deposit),
    };
  },
});

const addLiquidity = defineCommand({
  name: 'dlmm-add-liquidity',
  product: 'dlmm',
  access: 'write',
  summary: 'Deposit into a position over its whole price range',
  input: z.strictObject({ ...depositInput, position: position() }),
  async run(context, input) {
    const user = await context.wallet();
    const dlmm = await loadPool(context, input.pool);
    const { publicKey, positionData } = await findPosition(dlmm, user.address, input.position);
    const deposit = toDeposit(
      dlmm,
      { minBinId: positionData.lowerBinId, maxBinId: positionData.upperBinId },
      input
    );
    const chunks = await dlmm.addLiquidityByStrategyChunkable({
      positionPubKey: publicKey,
      totalXAmount: deposit.totalX,
      totalYAmount: deposit.totalY,
      strategy: deposit.strategy,
      user,
      slippage: input.slippageBps / 100,
    });
    await context.send(...toSteps('Add liquidity', chunks));
    return { pool: input.pool, position: publicKey, ...depositedAmounts(dlmm, deposit) };
  },
});

const holdsLiquidity = ({ positionData }: LbPosition) =>
  positionData.positionBinData.some((bin) => bin.positionLiquidity !== '0');

const hasClaimable = ({ positionData }: LbPosition) =>
  positionData.feeX > 0n ||
  positionData.feeY > 0n ||
  positionData.rewardOne > 0n ||
  positionData.rewardTwo > 0n;

/** Withdraws the share of the bins in the range, and claims and closes with `close`. */
const withdraw = (
  dlmm: DLMM,
  owner: TransactionSigner,
  { publicKey }: LbPosition,
  { minBinId, maxBinId }: BinRange,
  bps: number,
  close: boolean
) =>
  dlmm.removeLiquidity({
    user: owner,
    position: publicKey,
    fromBinId: minBinId,
    toBinId: maxBinId,
    bps,
    shouldClaimAndClose: close,
  });

const removalInput = {
  pool: pool(),
  position: position(),
  bps: bps('Share of the liquidity to withdraw', { min: 1 }).prefault(10_000),
  minPrice: rangePrice('Lower').optional(),
  maxPrice: rangePrice('Upper').optional(),
  close: flag('Also claim the fees and rewards, then close the position. Needs the whole of it'),
};

const removeLiquidity = defineCommand({
  name: 'dlmm-remove-liquidity',
  product: 'dlmm',
  access: 'write',
  summary: 'Withdraw a share of the liquidity of a position, and optionally close it',
  input: z.strictObject(removalInput),
  async run(context, input) {
    const { steps, dlmm, position, amountX, amountY } = await buildRemoval(context, input);
    await context.send(...steps);
    return {
      pool: input.pool,
      position,
      withdrawnX: toUiAmount(amountX, dlmm.tokenX.mint.data.decimals),
      withdrawnY: toUiAmount(amountY, dlmm.tokenY.mint.data.decimals),
      closed: input.close,
    };
  },
});

/**
 * The steps of a withdrawal, what they take from each bin, and what they send to the wallet without
 * the claims of a close.
 */
export async function buildRemoval(
  context: Context,
  input: z.output<z.ZodObject<typeof removalInput>>
) {
  const partial =
    input.bps !== 10_000 || input.minPrice !== undefined || input.maxPrice !== undefined;
  if (input.close && partial) {
    throw invalidInput('--close withdraws everything, so drop --bps, --min-price and --max-price');
  }
  const owner = await context.wallet();
  const dlmm = await loadPool(context, input.pool);
  const target = await findPosition(dlmm, owner.address, input.position);
  const { lowerBinId, upperBinId, positionBinData } = target.positionData;
  const grid = priceGrid(dlmm);
  const range = {
    minBinId: input.minPrice
      ? Math.max(binAtOrBelow(grid, input.minPrice), lowerBinId)
      : lowerBinId,
    maxBinId: input.maxPrice
      ? Math.min(binAtOrAbove(grid, input.maxPrice), upperBinId)
      : upperBinId,
  };
  const share = (amount: string) => (wholeUnits(amount) * BigInt(input.bps)) / 10_000n;
  const bins = positionBinData
    .filter(
      (bin) =>
        bin.binId >= range.minBinId && bin.binId <= range.maxBinId && bin.positionLiquidity !== '0'
    )
    .map(({ binId, positionXAmount, positionYAmount }) => ({
      binId,
      amountX: share(positionXAmount),
      amountY: share(positionYAmount),
    }));
  if (bins.length === 0) {
    throw invalidInput(
      input.close
        ? 'The position holds no liquidity. Close it with dlmm-close-position'
        : 'The position holds no liquidity in this range'
    );
  }

  const chunks = await withdraw(dlmm, owner, target, range, input.bps, input.close);
  const received = ({ mint }: TokenReserve, amounts: bigint[]) =>
    calculateTransferFeeExcludedAmount(
      amounts.reduce((total, amount) => total + amount, 0n),
      mint,
      dlmm.clock.epoch
    ).amount;
  return {
    steps: toSteps('Remove liquidity', chunks),
    dlmm,
    position: target.publicKey,
    bins,
    amountX: received(
      dlmm.tokenX,
      bins.map(({ amountX }) => amountX)
    ),
    amountY: received(
      dlmm.tokenY,
      bins.map(({ amountY }) => amountY)
    ),
  };
}

const closePosition = defineCommand({
  name: 'dlmm-close-position',
  product: 'dlmm',
  access: 'write',
  summary: 'Close an empty position, claim what it has earned and get its rent back',
  input: z.strictObject({ pool: pool(), position: position() }),
  async run(context, input) {
    const owner = await context.wallet();
    const dlmm = await loadPool(context, input.pool);
    const target = await findPosition(dlmm, owner.address, input.position);
    if (holdsLiquidity(target)) {
      throw invalidInput(
        'The position still holds liquidity. Run dlmm-remove-liquidity with --close instead'
      );
    }
    const { lowerBinId, upperBinId } = target.positionData;
    const chunks = hasClaimable(target)
      ? await withdraw(
          dlmm,
          owner,
          target,
          { minBinId: lowerBinId, maxBinId: upperBinId },
          10_000,
          true
        )
      : [await dlmm.closePosition({ owner, position: target })];
    await context.send(...toSteps('Close position', chunks));
    return { pool: input.pool, position: target.publicKey };
  },
});

/** Fees and rewards as they arrive in the wallet, after any transfer fee of the mint. */
function claimable(dlmm: DLMM, { positionData }: LbPosition) {
  const rewards = [
    positionData.rewardOneExcludeTransferFee,
    positionData.rewardTwoExcludeTransferFee,
  ];
  return {
    feeX: toUiAmount(positionData.feeXExcludeTransferFee, dlmm.tokenX.mint.data.decimals),
    feeY: toUiAmount(positionData.feeYExcludeTransferFee, dlmm.tokenY.mint.data.decimals),
    rewards: dlmm.rewards.flatMap((reward, index) =>
      reward
        ? [
            {
              mint: reward.publicKey,
              amount: toUiAmount(rewards[index]!, reward.mint.data.decimals),
            },
          ]
        : []
    ),
  };
}

const claimFees = defineCommand({
  name: 'dlmm-claim-fees',
  product: 'dlmm',
  access: 'write',
  summary: 'Claim the fees and rewards of one position, or of every position on a pool',
  input: z.strictObject({
    pool: pool(),
    position: address('Position address. Defaults to every position on the pool').optional(),
  }),
  async run(context, input) {
    const owner = await context.wallet();
    const dlmm = await loadPool(context, input.pool);
    const targets = input.position
      ? [await findPosition(dlmm, owner.address, input.position)]
      : await findPositions(dlmm, owner.address);
    const positions = targets.filter(hasClaimable);
    if (positions.length > 0) {
      const chunks = await dlmm.claimAllRewards({ owner, positions });
      await context.send(...toSteps('Claim fees and rewards', chunks));
    }
    const claimed = positions.map((target) => ({
      position: target.publicKey,
      ...claimable(dlmm, target),
    }));
    return { pool: input.pool, claimed };
  },
});

const getPositions = defineCommand({
  name: 'dlmm-get-positions',
  product: 'dlmm',
  access: 'read',
  summary: 'List the positions of the wallet on a pool, with their amounts, fees and rewards',
  input: z.strictObject({ pool: pool() }),
  async run(context, input) {
    const { address: owner } = await context.wallet();
    const dlmm = await loadPool(context, input.pool);
    const grid = priceGrid(dlmm);
    const { activeId } = dlmm.lbPair;
    const positions = await findPositions(dlmm, owner);
    return {
      pool: input.pool,
      owner,
      price: priceOfBin(grid, activeId),
      positions: positions.map((item) => {
        const { positionData } = item;
        return {
          position: item.publicKey,
          minPrice: priceOfBin(grid, positionData.lowerBinId),
          maxPrice: priceOfBin(grid, positionData.upperBinId),
          bins: positionData.upperBinId - positionData.lowerBinId + 1,
          inRange: activeId >= positionData.lowerBinId && activeId <= positionData.upperBinId,
          amountX: toUiAmount(positionData.totalXAmountExcludeTransferFee, grid.decimalsX),
          amountY: toUiAmount(positionData.totalYAmountExcludeTransferFee, grid.decimalsY),
          ...claimable(dlmm, item),
          feeOwner: positionData.feeOwner === DEFAULT_ADDRESS ? owner : positionData.feeOwner,
        };
      }),
    };
  },
});

export const positionCommands = [
  getPositions,
  openPosition,
  addLiquidity,
  removeLiquidity,
  closePosition,
  claimFees,
];
