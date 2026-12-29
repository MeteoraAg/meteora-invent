import {
  CollectFeeMode,
  deriveRewardVaultAddress,
  getTokenProgram,
  MAX_REWARD_DURATION,
  MIN_REWARD_DURATION,
  NUM_REWARDS,
} from '@meteora-ag/cp-amm-sdk';
import type { Address } from '@solana/kit';
import { z } from 'zod';
import { toBaseUnits } from '../../core/amount';
import { defineCommand } from '../../core/command';
import type { Context } from '../../core/context';
import { notFound } from '../../core/errors';
import { address, amount, integer } from '../../core/schema';
import { fetchDecimals, fetchMints } from '../../core/token';
import type { Step } from '../../core/transaction';
import { createClient, pool } from './shared';

/** The slot of the pool creator. Only Meteora's operators can set up the other one. */
const CREATOR_REWARD_INDEX = 0;

const rewardIndex = () =>
  integer('Reward slot. The pool creator has slot 0', { max: NUM_REWARDS - 1 }).prefault(
    CREATOR_REWARD_INDEX
  );

const duration = () =>
  integer('Seconds over which each funding is emitted', {
    min: MIN_REWARD_DURATION,
    max: MAX_REWARD_DURATION,
  });

async function loadReward(context: Context, poolAddress: Address, index: number) {
  const state = await createClient(context).fetchPoolState(poolAddress);
  const reward = state.rewardInfos[index]!;
  if (!reward.initialized) {
    throw notFound(
      `Pool ${poolAddress} has no reward in slot ${index}. Its creator can set one with damm-v2-initialize-reward`
    );
  }
  return { state, reward };
}

const initializeReward = defineCommand({
  name: 'damm-v2-initialize-reward',
  product: 'damm-v2',
  access: 'write',
  summary: 'Set the reward token of a pool that the wallet created',
  input: z.strictObject({
    pool: pool(),
    rewardMint: address('Mint of the reward token'),
    duration: duration(),
    funder: address('Wallet that can fund the reward. Defaults to the wallet').optional(),
  }),
  async run(context, input) {
    const creator = await context.wallet();
    const [mint] = await fetchMints(context, [input.rewardMint]);
    const funder = input.funder ?? creator.address;
    const { instructions } = await createClient(context).initializeReward({
      pool: input.pool,
      rewardIndex: CREATOR_REWARD_INDEX,
      rewardMint: input.rewardMint,
      rewardMintProgram: mint.tokenProgram,
      rewardDuration: BigInt(input.duration),
      funder,
      creator,
      payer: creator,
    });
    await context.send({ label: 'Initialize reward', instructions });
    return { pool: input.pool, rewardMint: input.rewardMint, duration: input.duration, funder };
  },
});

const fundReward = defineCommand({
  name: 'damm-v2-fund-reward',
  product: 'damm-v2',
  access: 'write',
  summary: 'Fund the reward of a pool and emit it evenly over its duration',
  input: z.strictObject({
    pool: pool(),
    amount: amount('Reward tokens to add'),
    rewardIndex: rewardIndex(),
  }),
  async run(context, input) {
    const funder = await context.wallet();
    const { reward } = await loadReward(context, input.pool, input.rewardIndex);
    const [decimals] = await fetchDecimals(context, [reward.mint]);
    const { instructions } = await createClient(context).fundReward({
      pool: input.pool,
      funder,
      rewardIndex: input.rewardIndex,
      rewardMint: reward.mint,
      rewardVault: await deriveRewardVaultAddress(input.pool, input.rewardIndex),
      rewardMintProgram: getTokenProgram(reward.rewardTokenFlag),
      amount: toBaseUnits(input.amount, decimals),
      // Rewards that no liquidity was there to earn join this emission.
      carryForward: true,
    });
    await context.send({ label: 'Fund reward', instructions });
    return {
      pool: input.pool,
      rewardMint: reward.mint,
      amount: input.amount,
      duration: reward.rewardDuration,
    };
  },
});

const updateRewardDuration = defineCommand({
  name: 'damm-v2-update-reward-duration',
  product: 'damm-v2',
  access: 'write',
  summary: 'Change the reward duration of a pool that the wallet created, between emissions',
  input: z.strictObject({ pool: pool(), duration: duration() }),
  async run(context, input) {
    const { instructions } = await createClient(context).updateRewardDuration({
      pool: input.pool,
      signer: await context.wallet(),
      rewardIndex: CREATOR_REWARD_INDEX,
      newDuration: BigInt(input.duration),
    });
    await context.send({ label: 'Update reward duration', instructions });
    return { pool: input.pool, duration: input.duration };
  },
});

const updateRewardFunder = defineCommand({
  name: 'damm-v2-update-reward-funder',
  product: 'damm-v2',
  access: 'write',
  summary: 'Change the wallet that can fund the reward of a pool that the wallet created',
  input: z.strictObject({ pool: pool(), funder: address('New reward funder') }),
  async run(context, input) {
    const { instructions } = await createClient(context).updateRewardFunder({
      pool: input.pool,
      signer: await context.wallet(),
      rewardIndex: CREATOR_REWARD_INDEX,
      newFunder: input.funder,
    });
    await context.send({ label: 'Update reward funder', instructions });
    return { pool: input.pool, funder: input.funder };
  },
});

const withdrawIneligibleRewards = defineCommand({
  name: 'damm-v2-withdraw-ineligible-rewards',
  product: 'damm-v2',
  access: 'write',
  summary: 'Withdraw the rewards no position could earn, after the emission has ended',
  input: z.strictObject({ pool: pool(), rewardIndex: rewardIndex() }),
  async run(context, input) {
    const client = createClient(context);
    const funder = await context.wallet();
    const { state, reward } = await loadReward(context, input.pool, input.rewardIndex);
    const params = { pool: input.pool, funder, rewardIndex: input.rewardIndex };
    const ineligible = await client.withdrawIneligibleReward(params);
    const steps: Step[] = [
      { label: 'Withdraw ineligible rewards', instructions: ineligible.instructions },
    ];
    // The liquidity a compounding pool keeps for itself earns rewards that only the funder can take.
    if (state.collectFeeMode === CollectFeeMode.Compounding) {
      const { instructions } = await client.withdrawDeadLiquidityReward(params);
      steps.push({ label: 'Withdraw dead liquidity rewards', instructions });
    }
    await context.send(...steps);
    return { pool: input.pool, rewardMint: reward.mint };
  },
});

export const rewardCommands = [
  initializeReward,
  fundReward,
  updateRewardDuration,
  updateRewardFunder,
  withdrawIneligibleRewards,
];
