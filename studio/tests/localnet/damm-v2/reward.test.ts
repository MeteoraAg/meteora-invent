import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { createToken } from '../harness';
import { createPool, getPositions, parameters, type Setup } from './setup';

describe('damm-v2 rewards', () => {
  let setup: Setup;
  let rewardMint: string;

  before(async () => {
    setup = await createPool();
    rewardMint = await createToken(setup.wallet, 'REWARD');
  });

  it('changes the duration and withdraws before the first emission', async () => {
    const { wallet, pool } = setup;
    await wallet.run('damm-v2-initialize-reward', { pool, rewardMint, duration: 86_400 });
    await wallet.run('damm-v2-update-reward-duration', { pool, duration: 172_800 });
    await wallet.run('damm-v2-withdraw-ineligible-rewards', { pool });
    const { result } = await wallet.run('damm-v2-get-pool', { pool });
    assert.equal(result.rewards[0].duration, '172800');
  });

  it('funds a reward that positions earn and claim', async () => {
    const { wallet, pool } = setup;
    await wallet.run('damm-v2-fund-reward', { pool, amount: '1000000' });
    await setTimeout(3000);
    const [earned] = await getPositions(wallet, pool);
    assert.ok(Number(earned.rewards[0].amount) > 0);
    const { transactions } = await wallet.run('damm-v2-claim-fees', { pool });
    assert.ok(transactions.some(({ label }) => label.includes('Claim reward')));
    await assert.rejects(
      wallet.run('damm-v2-withdraw-ineligible-rewards', { pool }),
      /RewardNotEnded/
    );
  });

  it('closes a position that still earns', async () => {
    const { wallet, pool } = setup;
    const { result } = await wallet.run('damm-v2-open-position', { pool, quoteAmount: '1' });
    const { position } = result;
    await setTimeout(2000);
    await wallet.run('damm-v2-remove-liquidity', { pool, position, close: true });
    const open = await getPositions(wallet, pool);
    assert.ok(open.every((item: { position: string }) => item.position !== position));
  });

  it('hands the reward to another funder', async () => {
    const { wallet, pool, baseMint } = setup;
    await wallet.run('damm-v2-update-reward-funder', { pool, funder: baseMint });
    await assert.rejects(wallet.run('damm-v2-fund-reward', { pool, amount: '1' }), /InvalidFunder/);
  });

  it('withdraws the dead liquidity reward of a compounding pool', async () => {
    const compounding = await createPool({
      parameters: { ...parameters, collectFeeIn: 'compounding', compoundingFeeBps: 5000 },
    });
    const { wallet, pool, baseMint } = compounding;
    await wallet.run('damm-v2-initialize-reward', { pool, rewardMint: baseMint, duration: 86_400 });
    const { transactions } = await wallet.run('damm-v2-withdraw-ineligible-rewards', { pool });
    assert.ok(transactions[0]!.label.includes('dead liquidity'));
  });
});
