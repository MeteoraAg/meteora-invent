import { getCurrentPoint, U16_MAX } from '@meteora-ag/cp-amm-sdk';
import { generateKeyPairSigner } from '@solana/kit';
import { z } from 'zod';
import { defineCommand } from '../../core/command';
import { invalidInput } from '../../core/errors';
import { bps, flag, integer, point } from '../../core/schema';
import {
  createClient,
  findPosition,
  liquidityAmounts,
  loadPool,
  loadVesting,
  pool,
  position,
  toUi,
} from './shared';

const vesting = z.strictObject({
  cliffPoint: point('When the cliff share unlocks. Defaults to now').optional(),
  cliffUnlockBps: bps('Share released at the cliff'),
  bpsPerPeriod: bps('Share released after each period'),
  periodFrequency: point('Slots or seconds per period'),
  numberOfPeriod: integer('Number of periods', { max: U16_MAX }),
});

/** Splits the liquidity into the schedule, leaving the remainder of the division to the cliff. */
function toSchedule(liquidity: bigint, input: z.output<typeof vesting>) {
  const { cliffPoint, cliffUnlockBps, bpsPerPeriod, periodFrequency, numberOfPeriod } = input;
  if (cliffUnlockBps + bpsPerPeriod * numberOfPeriod !== 10_000) {
    throw invalidInput('cliffUnlockBps plus bpsPerPeriod times numberOfPeriod must be 10000');
  }
  const liquidityPerPeriod = (liquidity * BigInt(bpsPerPeriod)) / 10_000n;
  return {
    cliffPoint: cliffPoint ?? null,
    periodFrequency,
    cliffUnlockLiquidity: liquidity - liquidityPerPeriod * BigInt(numberOfPeriod),
    liquidityPerPeriod,
    numberOfPeriod,
  };
}

const lockPosition = defineCommand({
  name: 'damm-v2-lock-position',
  product: 'damm-v2',
  access: 'write',
  summary: 'Lock the liquidity of a position for good, or release it on a schedule',
  input: z.strictObject({
    pool: pool(),
    position: position(),
    bps: bps('Share of the unlocked liquidity to lock', { min: 1 }).prefault(10_000),
    permanent: flag('Lock for good. This liquidity can never be withdrawn'),
    vesting: vesting.optional().meta({
      description: 'Release schedule. The cliff and the periods have to add up to 10000 bps',
    }),
  }),
  async run(context, input) {
    if (input.permanent === (input.vesting !== undefined)) {
      throw invalidInput('Pass either --permanent or a vesting schedule');
    }
    const client = createClient(context);
    const owner = await context.wallet();
    const { state } = await loadPool(context, input.pool);
    const target = await findPosition(context, input.pool, owner.address, input.position);
    const now = await getCurrentPoint(context.rpc, state.activationType);
    const { innerReleasable, innerSlotFree } = await loadVesting(context, target, now);
    const unlocked = target.positionState.unlockedLiquidity + innerReleasable;
    const liquidity = (unlocked * BigInt(input.bps)) / 10_000n;
    if (liquidity === 0n) {
      throw invalidInput('The position has no unlocked liquidity to lock');
    }
    const accounts = {
      owner,
      pool: input.pool,
      position: target.position,
      positionNftAccount: target.positionNftAccount,
    };
    let instructions;
    if (input.vesting) {
      const schedule = { ...accounts, ...toSchedule(liquidity, input.vesting), payer: owner };
      // The position holds one schedule itself. Any further one needs an account.
      ({ instructions } = await client.lockPosition(
        innerSlotFree
          ? { ...schedule, innerPosition: true }
          : { ...schedule, vestingAccount: await generateKeyPairSigner() }
      ));
    } else {
      ({ instructions } = await client.permanentLockPosition({
        ...accounts,
        unlockedLiquidity: liquidity,
      }));
    }
    await context.send({ label: 'Lock position', instructions });
    return { position: target.positionState.nftMint, pool: input.pool, lockedBps: input.bps };
  },
});

const refreshVesting = defineCommand({
  name: 'damm-v2-refresh-vesting',
  product: 'damm-v2',
  access: 'write',
  summary: 'Unlock the liquidity of a position that has vested',
  input: z.strictObject({ pool: pool(), position: position() }),
  async run(context, input) {
    const { address: owner } = await context.wallet();
    const { state, base, quote } = await loadPool(context, input.pool);
    const target = await findPosition(context, input.pool, owner, input.position);
    if (target.positionState.vestedLiquidity === 0n) {
      throw invalidInput('The position has no vesting liquidity');
    }
    const now = await getCurrentPoint(context.rpc, state.activationType);
    const { vestings, releasable } = await loadVesting(context, target, now);
    const { instructions } = await createClient(context).refreshVesting({
      owner,
      pool: input.pool,
      position: target.position,
      positionNftAccount: target.positionNftAccount,
      vestingAccounts: vestings.map(({ account }) => account),
    });
    await context.send({ label: 'Refresh vesting', instructions });
    const released = liquidityAmounts(state, releasable);
    return {
      position: target.positionState.nftMint,
      pool: input.pool,
      releasedBase: toUi(base, released.base),
      releasedQuote: toUi(quote, released.quote),
    };
  },
});

export const lockCommands = [lockPosition, refreshVesting];
