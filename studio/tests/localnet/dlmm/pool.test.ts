import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { createPool, inOneDay, type Setup } from './setup';

describe('dlmm pools', () => {
  let setup: Setup;

  before(async () => {
    setup = await createPool({ activationPoint: inOneDay(), creatorCanDisable: true });
  });

  const getPool = async (pool: string) => {
    const { result } = await setup.wallet.run('dlmm-get-pool', { pool });
    return result;
  };

  it('has the settings it was created with', async () => {
    const result = await getPool(setup.pool);
    assert.equal(result.type, 'launch');
    assert.equal(result.creator, setup.wallet.address);
    assert.equal(result.binStep, 25);
    assert.equal(result.baseFeeBps, 100);
    assert.equal(result.price, '1');
    assert.equal(result.limitOrders, true);
  });

  it('is disabled and enabled by its creator', async () => {
    const { wallet, pool } = setup;
    await wallet.run('dlmm-set-pool-status', { pool, enabled: false });
    assert.equal((await getPool(pool)).enabled, false);
    await wallet.run('dlmm-set-pool-status', { pool, enabled: true });
    assert.equal((await getPool(pool)).enabled, true);
  });

  it('extends the oracle', async () => {
    const { wallet, pool } = setup;
    await wallet.run('dlmm-increase-oracle-length', { pool, length: 10 });
  });

  it('creates a preset pool and moves its price while it is empty', async () => {
    const { wallet, quoteMint } = await createPool();
    const { result: created } = await wallet.run('dlmm-create-pool', {
      baseMint: quoteMint,
      initialPrice: '0.001',
      binStep: 25,
      baseFeeBps: 25,
    });
    const { result: synced } = await wallet.run('dlmm-sync-price', {
      pool: created.pool,
      price: '0.002',
    });
    const { result } = await wallet.run('dlmm-get-pool', { pool: created.pool });
    assert.equal(result.type, 'preset');
    assert.equal(result.price, synced.price);
    assert.ok(Math.abs(Number(result.price) / 0.002 - 1) < 0.0025);
  });
});
