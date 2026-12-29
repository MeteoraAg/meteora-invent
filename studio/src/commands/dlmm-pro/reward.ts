import {
  calculateTransferFeeIncludedAmount,
  CREATOR_REWARD_INDEX,
  DEFAULT_ADDRESS,
  MAX_REWARD_DURATION,
  MIN_REWARD_DURATION,
  readClock,
} from '@meteora-ag/dlmm-pro-sdk';
import type { Address } from '@solana/kit';
import { fetchMint } from '@solana-program/token-2022';
import { z } from 'zod';
import { toBaseUnits } from '../../core/amount';
import { defineCommand } from '../../core/command';
import type { Context } from '../../core/context';
import { notFound } from '../../core/errors';
import { address, amount, integer, point } from '../../core/schema';
import { createClient, findTokenBadges, loadPool, pool } from './shared';

const initializeReward = defineCommand({
  name: 'dlmm-pro-initialize-reward',
  product: 'dlmm-pro',
  access: 'write',
  summary: 'Set the reward token of a liquidity mining pool that the wallet created',
  input: z.strictObject({
    pool: pool(),
    rewardMint: address('Mint of the reward token'),
    authority: address('Wallet that can fund the reward. Defaults to the wallet').optional(),
  }),
  async run(context, { pool, rewardMint, authority }) {
    const creator = await context.wallet();
    const [tokenBadge] = await findTokenBadges(context, [rewardMint]);
    const { instructions } = await createClient(context).reward.initializeReward({
      pool,
      rewardMint,
      rewardAuthority: authority ?? creator.address,
      creator,
      payer: creator,
      tokenBadge,
    });
    await context.send({ label: 'Initialize reward', instructions });
    return { pool, rewardMint, authority: authority ?? creator.address };
  },
});

/** The program rejects a start in the past, so the default leaves time for the transaction to land. */
const START_DELAY = 120n;

const setRewardEmission = defineCommand({
  name: 'dlmm-pro-set-reward-emission',
  product: 'dlmm-pro',
  access: 'write',
  summary: 'Fund the reward of a pool and emit it evenly over a period',
  input: z.strictObject({
    pool: pool(),
    amount: amount('Reward tokens to emit'),
    duration: integer('Length of the period in seconds', {
      min: Number(MIN_REWARD_DURATION),
      max: Number(MAX_REWARD_DURATION),
    }),
    startTime: point('Unix timestamp of the start. Defaults to two minutes from now').optional(),
  }),
  async run(context, input) {
    const funder = await context.wallet();
    const rewardMint = await findRewardMint(context, input.pool);
    const [mint, { timestamp, epoch }] = await Promise.all([
      fetchMint(context.rpc, rewardMint),
      readClock(context.rpc),
    ]);
    const rewards = toBaseUnits(input.amount, mint.data.decimals);
    const duration = BigInt(input.duration);
    const openTime = input.startTime ?? timestamp + START_DELAY;
    const { instructions } = await createClient(context).reward.setRewardEmission({
      pool: input.pool,
      rewardMint,
      funder,
      authority: funder,
      parameters: {
        index: CREATOR_REWARD_INDEX,
        openTime,
        endTime: openTime + duration,
        emissionPerSecond: (rewards << 64n) / duration,
        maxAmount: calculateTransferFeeIncludedAmount(mint, epoch, rewards).amount,
      },
    });
    await context.send({ label: 'Set reward emission', instructions });
    return {
      pool: input.pool,
      rewardMint,
      amount: input.amount,
      startTime: openTime,
      endTime: openTime + duration,
    };
  },
});

const updateRewardAuthority = defineCommand({
  name: 'dlmm-pro-update-reward-authority',
  product: 'dlmm-pro',
  access: 'write',
  summary: 'Change the wallet that can fund the reward of a pool that the wallet created',
  input: z.strictObject({ pool: pool(), authority: address('New reward authority') }),
  async run(context, { pool, authority }) {
    const { instructions } = await createClient(context).reward.updateRewardAuthority({
      pool,
      creator: await context.wallet(),
      newAuthority: authority,
    });
    await context.send({ label: 'Update reward authority', instructions });
    return { pool, authority };
  },
});

const withdrawIneligibleRewards = defineCommand({
  name: 'dlmm-pro-withdraw-ineligible-rewards',
  product: 'dlmm-pro',
  access: 'write',
  summary: 'Withdraw the rewards no liquidity was there to earn, after the emission has ended',
  input: z.strictObject({ pool: pool() }),
  async run(context, { pool }) {
    const rewardMint = await findRewardMint(context, pool);
    const { instructions } = await createClient(context).reward.withdrawIneligibleRewards({
      pool,
      rewardMint,
      authority: await context.wallet(),
      rewardIndex: CREATOR_REWARD_INDEX,
    });
    await context.send({ label: 'Withdraw ineligible rewards', instructions });
    return { pool, rewardMint };
  },
});

async function findRewardMint(context: Context, poolAddress: Address): Promise<Address> {
  const { extensions } = await loadPool(context, poolAddress);
  const mint = extensions.rewards?.[CREATOR_REWARD_INDEX]?.mint;
  if (!mint || mint === DEFAULT_ADDRESS) {
    throw notFound(
      `Pool ${poolAddress} has no reward token. Its creator can set one with dlmm-pro-initialize-reward`
    );
  }
  return mint;
}

export const rewardCommands = [
  initializeReward,
  setRewardEmission,
  updateRewardAuthority,
  withdrawIneligibleRewards,
];
