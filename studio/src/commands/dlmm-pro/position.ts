import {
  ActivationType,
  amountsFromShape,
  buildLiquidityShape,
  calculateTransferFeeExcludedAmount,
  DEFAULT_ADDRESS,
  encodeAddLiquidityByWeight,
  getAmountsFromLiquidity,
  liquidityBitmap,
  LiquidityLayout,
  MAX_BASIS_POINT,
  MAX_LIQUIDITY_WEIGHT,
  multiplierFromAmounts,
  POSITION_MAX_RANGE,
  PositionDelegatePermission,
  positionDelegatePermissionMask,
  positionTotalLiquidity,
  readClock,
  StrategyType,
  type DecodedPosition,
  type DecodedPositionWithReward,
  type PositionVesting,
  type TickRange,
} from '@meteora-ag/dlmm-pro-sdk';
import { generateKeyPairSigner, type Address, type TransactionSigner } from '@solana/kit';
import { z } from 'zod';
import { toBaseUnits, toUiAmount } from '../../core/amount';
import { defineCommand } from '../../core/command';
import type { Context } from '../../core/context';
import { invalidInput, notFound } from '../../core/errors';
import { address, amount, bps, flag, integer, point, price, slippageBps } from '../../core/schema';
import { fetchDecimals } from '../../core/token';
import type { Step } from '../../core/transaction';
import {
  approveNftDelegate,
  createClient,
  findPosition,
  findPositions,
  loadPool,
  pool,
  position,
  priceOfSqrtPrice,
  priceOfTick,
  tickAtOrAbove,
  tickAtOrBelow,
  type LoadedPool,
  type Position,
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

const depositInput = {
  pool: pool(),
  amountX: amount('Most token X to deposit').prefault('0'),
  amountY: amount('Most token Y to deposit').prefault('0'),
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
};

type Deposit = z.output<z.ZodObject<typeof depositInput>>;

const openPosition = defineCommand({
  name: 'dlmm-pro-open-position',
  product: 'dlmm-pro',
  access: 'write',
  summary: 'Open a position over a price range and deposit into it',
  input: z.strictObject(depositInput),
  async run(context, input) {
    const client = createClient(context);
    const owner = await context.wallet();
    const loadedPool = await loadPool(context, input.pool);
    const { grid, state, mintX, mintY } = loadedPool;
    const { ranges, multiplier, limits } = await shapeDeposit(context, loadedPool, input);
    const deposits = amountsFromShape({
      ranges,
      multiplier,
      currentTickId: state.tickCurrentId,
      currentSqrtPrice: state.sqrtPrice,
    });

    const nftMint = await generateKeyPairSigner();
    const opened = await client.position.openPosition({
      pool: input.pool,
      nftMint,
      owner: owner.address,
      payer: owner,
      tickRanges: ranges,
    });
    const funded = await client.position.addLiquidityByWeight({
      ...positionAccounts(loadedPool, owner, nftMint.address),
      tickRanges: ranges,
      parameters: encodeAddLiquidityByWeight({ ranges, multiplier, ...limits }),
    });
    await context.send(
      { label: 'Open position', instructions: opened.instructions },
      { label: 'Add liquidity', instructions: funded.instructions, dependsOnPrevious: true }
    );
    return {
      position: nftMint.address,
      pool: input.pool,
      minPrice: priceOfTick(grid, Math.min(...ranges.map(({ tickLowerId }) => tickLowerId))),
      maxPrice: priceOfTick(grid, Math.max(...ranges.map(({ tickUpperId }) => tickUpperId))),
      ranges: ranges.length,
      depositedX: toUiAmount(sum(deposits.map(({ amountX }) => amountX)), mintX.data.decimals),
      depositedY: toUiAmount(sum(deposits.map(({ amountY }) => amountY)), mintY.data.decimals),
    };
  },
});

const addLiquidity = defineCommand({
  name: 'dlmm-pro-add-liquidity',
  product: 'dlmm-pro',
  access: 'write',
  summary: 'Deposit into the ranges a position has, in the proportion of their liquidity',
  input: z.strictObject({
    pool: pool(),
    position: position(),
    amountX: depositInput.amountX,
    amountY: depositInput.amountY,
  }),
  async run(context, input) {
    const owner = await context.wallet();
    const loadedPool = await loadPool(context, input.pool);
    const { state, mintX, mintY } = loadedPool;
    const target = await findPosition(context, loadedPool, owner.address, input.position);
    const liquidities = target.ranges.map(positionTotalLiquidity);
    const largest = liquidities.reduce((max, liquidity) => (liquidity > max ? liquidity : max), 0n);
    if (largest === 0n) {
      throw invalidInput('The position is empty, open a new one with dlmm-pro-open-position');
    }
    const ranges = target.ranges
      .map(({ tickLowerId, tickUpperId }, index) => ({
        tickLowerId,
        tickUpperId,
        index,
        weight: Number((liquidities[index]! * MAX_WEIGHT) / largest),
      }))
      .filter(({ weight }) => weight > 0);
    const limits = {
      maxAmountX: toBaseUnits(input.amountX, mintX.data.decimals),
      maxAmountY: toBaseUnits(input.amountY, mintY.data.decimals),
    };
    const { epoch } = await readClock(context.rpc);
    const multiplier = multiplierFromAmounts({
      ranges,
      tickSpacing: state.tickSpacing,
      currentTickId: state.tickCurrentId,
      currentSqrtPrice: state.sqrtPrice,
      amountX: limits.maxAmountX,
      amountY: limits.maxAmountY,
      mintX,
      mintY,
      epoch,
    });
    const { instructions } = await createClient(context).position.addLiquidityByWeight({
      ...positionAccounts(loadedPool, owner, target.nftMint),
      tickRanges: ranges.map(toTickRange),
      parameters: encodeAddLiquidityByWeight({
        ranges,
        positionIndexes: ranges.map(({ index }) => index),
        multiplier,
        ...limits,
        expectedLayoutVersion: target.layoutVersion,
      }),
    });
    await context.send({ label: 'Add liquidity', instructions });
    return { position: target.nftMint, pool: input.pool };
  },
});

const MAX_WEIGHT = BigInt(MAX_LIQUIDITY_WEIGHT);

const removeLiquidity = defineCommand({
  name: 'dlmm-pro-remove-liquidity',
  product: 'dlmm-pro',
  access: 'write',
  summary: 'Withdraw a share of the unlocked liquidity of a position, and optionally close it',
  input: z.strictObject({
    pool: pool(),
    position: position(),
    bps: bps('Share of the unlocked liquidity to withdraw', { min: 1 }).prefault(10_000),
    slippageBps: slippageBps(),
    close: flag('Also claim the fees and rewards, then close the position. Needs a bps of 10000'),
  }),
  async run(context, input) {
    if (input.close && input.bps !== 10_000) {
      throw invalidInput('--close needs a --bps of 10000');
    }
    const client = createClient(context);
    const owner = await context.wallet();
    const loadedPool = await loadPool(context, input.pool);
    const { state, mintX, mintY } = loadedPool;
    const target = await findPosition(context, loadedPool, owner.address, input.position);
    const tickRanges = target.ranges.map(toTickRange);
    const accounts = positionAccounts(loadedPool, owner, target.nftMint);

    const clock = await readClock(context.rpc);
    const now = state.activationType === ActivationType.Slot ? clock.slot : clock.timestamp;
    const unlocked = target.ranges.map((range) => unlockedLiquidity(target.vesting, range, now));
    const withdrawals = target.ranges.map((range, index) =>
      getAmountsFromLiquidity({
        ...toTickRange(range),
        tickCurrentId: state.tickCurrentId,
        currentSqrtPrice: state.sqrtPrice,
        liquidity: -(unlocked[index]! * BigInt(input.bps)) / BPS,
      })
    );
    const amountX = calculateTransferFeeExcludedAmount(
      mintX,
      clock.epoch,
      sum(withdrawals.map((withdrawal) => withdrawal.amountX))
    ).amount;
    const amountY = calculateTransferFeeExcludedAmount(
      mintY,
      clock.epoch,
      sum(withdrawals.map((withdrawal) => withdrawal.amountY))
    ).amount;

    const steps: Step[] = [];
    if (unlocked.some((liquidity) => liquidity > 0n)) {
      const kept = BigInt(10_000 - input.slippageBps);
      const { instructions } = await client.position.removeLiquidityByBps({
        ...accounts,
        tickRanges,
        parameters: {
          minAmountX: (amountX * kept) / BPS,
          minAmountY: (amountY * kept) / BPS,
          expectedLayoutVersion: target.layoutVersion,
          bps: input.bps,
          bitmap: null,
        },
      });
      steps.push({ label: 'Remove liquidity', instructions });
    }
    if (input.close) {
      const closed = await client.position.closePosition({
        pool: input.pool,
        owner,
        nftMint: target.nftMint,
        rentReceiver: owner.address,
        tickRanges,
      });
      steps.push(...(await claimSteps(context, loadedPool, target, owner)), {
        label: 'Close position',
        instructions: closed.instructions,
        dependsOnPrevious: true,
      });
    }
    if (steps.length === 0) {
      throw invalidInput('The position has no unlocked liquidity to withdraw');
    }
    await context.send(...steps);
    return {
      position: target.nftMint,
      pool: input.pool,
      withdrawnX: toUiAmount(amountX, mintX.data.decimals),
      withdrawnY: toUiAmount(amountY, mintY.data.decimals),
      closed: input.close,
    };
  },
});

const claimFees = defineCommand({
  name: 'dlmm-pro-claim-fees',
  product: 'dlmm-pro',
  access: 'write',
  summary: 'Claim the fees and rewards of one position, or of every position on a pool',
  input: z.strictObject({
    pool: pool(),
    position: address(
      'NFT mint of the position. Defaults to every position on the pool'
    ).optional(),
  }),
  async run(context, input) {
    const owner = await context.wallet();
    const loadedPool = await loadPool(context, input.pool);
    const targets = input.position
      ? [await findPosition(context, loadedPool, owner.address, input.position)]
      : await findPositions(context, loadedPool, owner.address);
    if (targets.length === 0) {
      throw notFound(`${owner.address} has no position on pool ${input.pool}`);
    }
    const claimed = [];
    for (const target of targets) {
      const { feeX, feeY } = await claimableFees(context, loadedPool, target);
      await context.send(...(await claimSteps(context, loadedPool, target, owner)));
      claimed.push({ position: target.nftMint, feeX, feeY });
    }
    return claimed;
  },
});

const compoundFees = defineCommand({
  name: 'dlmm-pro-compound-fees',
  product: 'dlmm-pro',
  access: 'write',
  summary: 'Claim the fees of a position and deposit them back into one of its ranges',
  input: z.strictObject({
    pool: pool(),
    position: position(),
    range: integer('Index of the range, as shown by dlmm-pro-get-positions').prefault(0),
  }),
  async run(context, input) {
    const owner = await context.wallet();
    const loadedPool = await loadPool(context, input.pool);
    const { mintX, mintY } = loadedPool;
    const target = await findPosition(context, loadedPool, owner.address, input.position);
    if (!target.ranges[input.range]) {
      throw invalidInput(`--range must be below ${target.ranges.length}`);
    }
    const { instructions, claimable } = await createClient(context).position.compoundFees({
      ...positionAccounts(loadedPool, owner, target.nftMint),
      index: input.range,
    });
    await context.send({ label: 'Compound fees', instructions });
    return {
      position: target.nftMint,
      pool: input.pool,
      feeX: toUiAmount(claimable.feeX, mintX.data.decimals),
      feeY: toUiAmount(claimable.feeY, mintY.data.decimals),
    };
  },
});

const lockPosition = defineCommand({
  name: 'dlmm-pro-lock-position',
  product: 'dlmm-pro',
  access: 'write',
  summary: 'Lock the liquidity of a position for good, or release it on a schedule',
  input: z.strictObject({
    pool: pool(),
    position: position(),
    bps: bps('Share of the unlocked liquidity to lock', { min: 1 }).prefault(10_000),
    permanent: flag('Lock for good. This liquidity can never be withdrawn'),
    vesting: z
      .object({
        cliffPoint: point('When the cliff share unlocks. Defaults to now').optional(),
        cliffUnlockBps: bps('Share released at the cliff'),
        bpsPerPeriod: bps('Share released after each period'),
        periodFrequency: point('Slots or seconds per period'),
        numberOfPeriod: integer('Number of periods', { max: 65_535 }),
      })
      .optional()
      .meta({
        description: 'Release schedule. The cliff and the periods have to add up to 10000 bps',
      }),
  }),
  async run(context, input) {
    if (input.permanent === (input.vesting !== undefined)) {
      throw invalidInput('Pass either --permanent or a vesting schedule');
    }
    const client = createClient(context);
    const owner = await context.wallet();
    const loadedPool = await loadPool(context, input.pool);
    const target = await findPosition(context, loadedPool, owner.address, input.position);
    const accounts = { pool: input.pool, nftMint: target.nftMint, owner };
    const lock = { bps: input.bps, expectedLayoutVersion: target.layoutVersion };
    const { instructions } = input.vesting
      ? await client.position.lockVestingPosition({
          ...accounts,
          parameters: { ...input.vesting, cliffPoint: input.vesting.cliffPoint ?? null, ...lock },
        })
      : await client.position.lockPermanentPosition({ ...accounts, ...lock });
    await context.send({ label: 'Lock position', instructions });
    return { position: target.nftMint, pool: input.pool, lockedBps: input.bps };
  },
});

const DELEGATE_PERMISSIONS = {
  'add-liquidity': PositionDelegatePermission.AddLiquidity,
  'remove-liquidity': PositionDelegatePermission.RemoveLiquidity,
  'claim-fee': PositionDelegatePermission.ClaimFee,
  'claim-reward': PositionDelegatePermission.ClaimReward,
  'update-range': PositionDelegatePermission.UpdatePositionRange,
};

const setPositionDelegate = defineCommand({
  name: 'dlmm-pro-set-position-delegate',
  product: 'dlmm-pro',
  access: 'write',
  summary: 'Let another wallet manage a position. What it withdraws still goes to the owner',
  input: z.strictObject({
    pool: pool(),
    position: position(),
    delegate: address('Wallet to approve on the position NFT. It replaces the current one'),
    permissions: z
      .array(
        z.enum(['add-liquidity', 'remove-liquidity', 'claim-fee', 'claim-reward', 'update-range'])
      )
      .meta({ description: 'What the delegate can do. An empty list revokes everything' }),
  }),
  async run(context, input) {
    const owner = await context.wallet();
    const loadedPool = await loadPool(context, input.pool);
    const { nftMint } = await findPosition(context, loadedPool, owner.address, input.position);
    const approve = await approveNftDelegate(nftMint, owner, input.delegate);
    const { instructions } = await createClient(context).position.updatePositionDelegatePermission({
      nftMint,
      owner,
      permission: positionDelegatePermissionMask(
        input.permissions.map((permission) => DELEGATE_PERMISSIONS[permission])
      ),
    });
    await context.send({ label: 'Set delegate', instructions: [approve, ...instructions] });
    return { position: nftMint, delegate: input.delegate, permissions: input.permissions };
  },
});

const getPositions = defineCommand({
  name: 'dlmm-pro-get-positions',
  product: 'dlmm-pro',
  access: 'read',
  summary: 'List the positions of the wallet on a pool, with their amounts and unclaimed fees',
  input: z.strictObject({ pool: pool() }),
  async run(context, input) {
    const { address: owner } = await context.wallet();
    const loadedPool = await loadPool(context, input.pool);
    const { state, extensions, grid, mintX, mintY } = loadedPool;
    const rewards = (extensions.rewards ?? []).filter(({ mint }) => mint !== DEFAULT_ADDRESS);
    const [positions, rewardDecimals] = await Promise.all([
      findPositions(context, loadedPool, owner),
      rewards.length
        ? fetchDecimals(
            context,
            rewards.map(({ mint }) => mint)
          )
        : [],
    ]);
    return {
      pool: input.pool,
      owner,
      price: priceOfSqrtPrice(grid, state.sqrtPrice),
      positions: await Promise.all(
        positions.map(async (item) => ({
          position: item.nftMint,
          ...(await claimableFees(context, loadedPool, item)),
          rewardsAtLastRefresh: rewards.map(({ mint }, index) => {
            const pending = (item.ranges as DecodedPositionWithReward[]).map(
              (range) => range.rewards[index]!.pendingAmount
            );
            return { mint, amount: toUiAmount(sum(pending), rewardDecimals[index]!) };
          }),
          ranges: item.ranges.map((range) => {
            const { amountX, amountY } = getAmountsFromLiquidity({
              ...toTickRange(range),
              tickCurrentId: state.tickCurrentId,
              currentSqrtPrice: state.sqrtPrice,
              liquidity: -positionTotalLiquidity(range),
            });
            return {
              minPrice: priceOfTick(grid, range.tickLowerId),
              maxPrice: priceOfTick(grid, range.tickUpperId),
              amountX: toUiAmount(amountX, mintX.data.decimals),
              amountY: toUiAmount(amountY, mintY.data.decimals),
              unlockedLiquidity: range.unlockedLiquidity,
              vestingLiquidity: range.vestingLiquidity,
              permanentLockedLiquidity: range.permanentLockedLiquidity,
            };
          }),
        }))
      ),
    };
  },
});

async function shapeDeposit(
  { rpc }: Context,
  { grid, state, mintX, mintY }: LoadedPool,
  input: Deposit
) {
  const lowerTickId = tickAtOrBelow(grid, input.minPrice);
  const upperTickId = tickAtOrAbove(grid, input.maxPrice);
  if (upperTickId <= lowerTickId) {
    throw invalidInput('--max-price must be above --min-price');
  }
  const { ranges } = buildLiquidityShape({
    strategy: STRATEGIES[input.strategy],
    layout: LAYOUTS[input.layout],
    maxRanges: input.maxRanges,
    minTickId: lowerTickId,
    maxTickId: upperTickId - state.tickSpacing,
    tickSpacing: state.tickSpacing,
    currentTickId: state.tickCurrentId,
  });
  const limits = {
    maxAmountX: toBaseUnits(input.amountX, mintX.data.decimals),
    maxAmountY: toBaseUnits(input.amountY, mintY.data.decimals),
  };
  const { epoch } = await readClock(rpc);
  const multiplier = multiplierFromAmounts({
    ranges,
    tickSpacing: state.tickSpacing,
    currentTickId: state.tickCurrentId,
    currentSqrtPrice: state.sqrtPrice,
    amountX: limits.maxAmountX,
    amountY: limits.maxAmountY,
    mintX,
    mintY,
    epoch,
  });
  return { ranges, multiplier, limits };
}

const positionAccounts = (
  { address: poolAddress, state }: LoadedPool,
  owner: TransactionSigner,
  nftMint: Address
) => ({
  pool: poolAddress,
  nftMint,
  owner: owner.address,
  signer: owner,
  tokenXMint: state.tokenXMint,
  tokenYMint: state.tokenYMint,
});

const toTickRange = ({ tickLowerId, tickUpperId }: TickRange): TickRange => ({
  tickLowerId,
  tickUpperId,
});

const sum = (values: bigint[]) => values.reduce((total, value) => total + value, 0n);

async function claimableFees(
  context: Context,
  { address, mintX, mintY }: LoadedPool,
  item: Position
) {
  const { feeX, feeY } = await createClient(context).position.getClaimableFees({
    pool: address,
    nftMint: item.nftMint,
  });
  return {
    feeX: toUiAmount(feeX, mintX.data.decimals),
    feeY: toUiAmount(feeY, mintY.data.decimals),
  };
}

/** Claims every reward slot in use: what it accrued is only known once the claim refreshes it. */
async function claimSteps(
  context: Context,
  loadedPool: LoadedPool,
  target: Position,
  owner: TransactionSigner
): Promise<Step[]> {
  const client = createClient(context);
  const refresh = {
    bitmap: liquidityBitmap(target.ranges.map((_, index) => index)),
    tickRanges: target.ranges.map(toTickRange),
  };
  const accounts = positionAccounts(loadedPool, owner, target.nftMint);
  const fees = await client.position.claimFee({ ...accounts, ...refresh });
  const steps: Step[] = [{ label: 'Claim fees', instructions: fees.instructions }];
  for (const [rewardIndex, { mint }] of (loadedPool.extensions.rewards ?? []).entries()) {
    if (mint !== DEFAULT_ADDRESS) {
      const { instructions } = await client.reward.claimReward({
        ...accounts,
        ...refresh,
        rewardMint: mint,
        rewardIndex,
      });
      steps.push({ label: `Claim reward ${rewardIndex}`, instructions });
    }
  }
  return steps;
}

const BPS = BigInt(MAX_BASIS_POINT);

/** A withdrawal first releases what has vested, so the account shows less than what it can withdraw. */
function unlockedLiquidity(vesting: PositionVesting, range: DecodedPosition, now: bigint): bigint {
  if (vesting.initialize !== 1 || now < vesting.cliffPoint) {
    return range.unlockedLiquidity;
  }
  let vestedBps = BigInt(vesting.cliffUnlockBps);
  if (vesting.periodFrequency > 0n && vesting.bpsPerPeriod > 0) {
    const periods = (now - vesting.cliffPoint) / vesting.periodFrequency;
    vestedBps =
      periods >= vesting.numberOfPeriod ? BPS : vestedBps + periods * BigInt(vesting.bpsPerPeriod);
  }
  const vested = ((range.vestingLiquidity + range.releasedVestingLiquidity) * vestedBps) / BPS;
  return range.unlockedLiquidity + vested - range.releasedVestingLiquidity;
}

export const positionCommands = [
  getPositions,
  openPosition,
  addLiquidity,
  removeLiquidity,
  claimFees,
  compoundFees,
  lockPosition,
  setPositionDelegate,
];
