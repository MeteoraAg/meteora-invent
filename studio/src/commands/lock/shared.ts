import { readClock } from '@meteora-ag/dlmm-pro-sdk';
import {
  calculateTotalLockedVestingAmount,
  getClaimableAmount,
  getUnlockedAmount,
  LockClient,
  type Escrow,
  type VestingSchedule,
} from '@meteora-ag/met-lock-sdk';
import type { Address } from '@solana/kit';
import { z } from 'zod';
import { toUiAmount } from '../../core/amount';
import type { Context } from '../../core/context';
import { invalidInput } from '../../core/errors';
import { address, integer } from '../../core/schema';

export const escrow = () => address('Escrow address');

export const createClient = ({ rpc }: Context) => new LockClient(rpc);

/** The unix time of the chain, which decides what has unlocked. */
export const readNow = async ({ rpc }: Context): Promise<bigint> =>
  (await readClock(rpc)).timestamp;

/** Far beyond any real schedule, and below a time in milliseconds. */
const MAX_TIMESTAMP = 100_000_000_000;

const timestamp = (description: string) =>
  integer(description, { max: MAX_TIMESTAMP }).transform(BigInt);

/** In the order of the CancelMode and UpdateRecipientMode values of the program. */
const PARTIES = ['neither', 'creator', 'recipient', 'both'] as const;

const parties = (description: string) => z.enum(PARTIES).prefault('neither').meta({ description });

export const scheduleFields = {
  startTime: timestamp('Unix timestamp of the start of the schedule. Defaults to now').optional(),
  cliffTime: timestamp(
    'Unix timestamp when the cliff amount unlocks and the periods start. Defaults to the start'
  ).optional(),
  period: integer('Seconds between two unlocks', { min: 1 }).optional(),
  numberOfPeriods: integer(
    'Number of unlocks after the cliff. Without them everything unlocks at the cliff'
  ).prefault(0),
  cancelBy: parties('Who can cancel the lock'),
  changeRecipientBy: parties('Who can change the recipient'),
};

type ScheduleInput = z.output<z.ZodObject<typeof scheduleFields>>;

/**
 * The schedule that locks exactly `total`: the periods unlock equal amounts, and the cliff takes
 * what the division leaves over.
 */
export function buildSchedule(
  input: ScheduleInput,
  {
    recipient,
    total,
    cliff,
    now,
  }: { recipient: Address; total: bigint; cliff: bigint; now: bigint }
): VestingSchedule {
  const { period, numberOfPeriods } = input;
  if ((period === undefined) !== (numberOfPeriods === 0)) {
    throw invalidInput(
      'Pass --period and --number-of-periods together, or neither to unlock everything at the cliff'
    );
  }
  if (cliff > total) {
    throw invalidInput(`The cliff amount of ${recipient} is more than the amount to lock`);
  }
  const periods = BigInt(numberOfPeriods);
  const amountPerPeriod = periods ? (total - cliff) / periods : 0n;
  if (periods && amountPerPeriod === 0n) {
    throw invalidInput(
      `The amount of ${recipient} leaves nothing to unlock per period. Lower the cliff amount or the number of periods`
    );
  }
  const startTime = input.startTime ?? now;
  return {
    vestingStartTime: startTime,
    cliffTime: input.cliffTime ?? startTime,
    frequency: BigInt(period ?? 0),
    cliffUnlockAmount: total - amountPerPeriod * periods,
    amountPerPeriod,
    numberOfPeriod: periods,
    cancelMode: PARTIES.indexOf(input.cancelBy),
    updateRecipientMode: PARTIES.indexOf(input.changeRecipientBy),
  };
}

/** The last second a Date can hold. A schedule can end after it. */
const MAX_DATE_SECONDS = 8_640_000_000_000n;

export const toIsoTime = (seconds: bigint): string =>
  seconds > MAX_DATE_SECONDS ? 'never' : new Date(Number(seconds) * 1000).toISOString();

export const totalOf = ({ cliffUnlockAmount, amountPerPeriod, numberOfPeriod }: VestingSchedule) =>
  calculateTotalLockedVestingAmount(cliffUnlockAmount, amountPerPeriod, numberOfPeriod);

export function describeSchedule(schedule: VestingSchedule, decimals: number) {
  const cliffTime = BigInt(schedule.cliffTime);
  return {
    total: toUiAmount(totalOf(schedule), decimals),
    startTime: toIsoTime(BigInt(schedule.vestingStartTime)),
    cliffTime: toIsoTime(cliffTime),
    cliffAmount: toUiAmount(BigInt(schedule.cliffUnlockAmount), decimals),
    period: Number(schedule.frequency),
    numberOfPeriods: Number(schedule.numberOfPeriod),
    amountPerPeriod: toUiAmount(BigInt(schedule.amountPerPeriod), decimals),
    endTime: toIsoTime(cliffTime + BigInt(schedule.frequency) * BigInt(schedule.numberOfPeriod)),
    cancelBy: PARTIES[schedule.cancelMode],
    changeRecipientBy: PARTIES[schedule.updateRecipientMode],
  };
}

/** What is claimable, claimed and still locked at `now`. A cancelled lock stopped unlocking. */
export function describeBalances(state: Escrow, decimals: number, now: bigint) {
  const total = totalOf(state);
  const cancelled = state.cancelledAt !== 0n;
  const unlocked = getUnlockedAmount(state, cancelled ? state.cancelledAt : now);
  const claimed = state.totalClaimedAmount;

  let status: 'cancelled' | 'claimed' | 'locked' | 'vesting' | 'unlocked';
  if (cancelled) {
    status = 'cancelled';
  } else if (claimed >= total) {
    status = 'claimed';
  } else if (now < state.cliffTime) {
    status = 'locked';
  } else {
    status = unlocked < total ? 'vesting' : 'unlocked';
  }

  return {
    status,
    claimable: toUiAmount(getClaimableAmount(state, now), decimals),
    claimed: toUiAmount(claimed, decimals),
    locked: toUiAmount(cancelled ? 0n : total - unlocked, decimals),
  };
}
