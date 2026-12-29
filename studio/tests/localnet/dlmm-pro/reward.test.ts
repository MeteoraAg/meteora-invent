import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { createPool, deposit, type Setup } from './setup';

describe('dlmm-pro rewards', () => {
  let setup: Setup;

  before(async () => {
    setup = await createPool();
    await setup.wallet.run('dlmm-pro-open-position', { pool: setup.pool, ...deposit });
  });

  it('funds a reward that positions can claim', async () => {
    const { wallet, pool, quoteMint } = setup;
    await wallet.run('dlmm-pro-initialize-reward', { pool, rewardMint: quoteMint });
    await wallet.run('dlmm-pro-set-reward-emission', { pool, amount: '1000', duration: 86_400 });
    const { transactions } = await wallet.run('dlmm-pro-claim-fees', { pool });
    assert.ok(transactions.some(({ label }) => label.includes('Claim reward')));
  });

  it('keeps ineligible rewards in the pool while it emits', async () => {
    const { wallet, pool } = setup;
    await assert.rejects(
      wallet.run('dlmm-pro-withdraw-ineligible-rewards', { pool }),
      /InvalidRewardState/
    );
  });

  it('hands the reward to another authority', async () => {
    const { wallet, pool, baseMint } = setup;
    await wallet.run('dlmm-pro-update-reward-authority', { pool, authority: baseMint });
    await assert.rejects(
      wallet.run('dlmm-pro-set-reward-emission', { pool, amount: '1', duration: 86_400 }),
      /fails in simulation/
    );
  });
});
