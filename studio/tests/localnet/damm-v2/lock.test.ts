import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { createPool, getPositions, type Setup } from './setup';

const vesting = {
  cliffUnlockBps: 1000,
  bpsPerPeriod: 900,
  periodFrequency: 1,
  numberOfPeriod: 10,
};

describe('damm-v2 locks', () => {
  let setup: Setup;

  before(async () => {
    setup = await createPool();
  });

  const first = async () => (await getPositions(setup.wallet, setup.pool))[0];

  it('releases a schedule as it vests', async () => {
    const { wallet, pool } = setup;
    await wallet.run('damm-v2-lock-position', { pool, bps: 5000, vesting });
    const locked = await first();
    assert.notEqual(locked.vestingLiquidity, '0');

    await setTimeout(4000);
    const { result } = await wallet.run('damm-v2-refresh-vesting', { pool });
    assert.ok(Number(result.releasedBase) > 0);
    const refreshed = await first();
    assert.ok(BigInt(refreshed.vestingLiquidity) < BigInt(locked.vestingLiquidity));
  });

  it('holds a second schedule, withdraws what vested and locks the rest for good', async () => {
    const { wallet, pool } = setup;
    const slow = { ...vesting, periodFrequency: 3600 };
    await wallet.run('damm-v2-lock-position', { pool, bps: 5000, vesting: slow });
    const before = await first();
    await setTimeout(2000);
    await wallet.run('damm-v2-refresh-vesting', { pool });
    await wallet.run('damm-v2-remove-liquidity', { pool, bps: 5000 });
    await wallet.run('damm-v2-lock-position', { pool, permanent: true });
    const after = await first();
    assert.equal(after.unlockedLiquidity, '0');
    assert.ok(BigInt(after.vestingLiquidity) <= BigInt(before.vestingLiquidity));
    assert.notEqual(after.permanentLockedLiquidity, '0');
    await assert.rejects(
      wallet.run('damm-v2-remove-liquidity', { pool, close: true }),
      /locked liquidity/
    );
  });

  it('rejects a schedule that does not add up', async () => {
    const { wallet, pool } = setup;
    const { result } = await wallet.run('damm-v2-open-position', { pool, quoteAmount: '1' });
    await assert.rejects(
      wallet.run('damm-v2-lock-position', {
        pool,
        position: result.position,
        vesting: { ...vesting, numberOfPeriod: 5 },
      }),
      /must be 10000/
    );
  });
});
