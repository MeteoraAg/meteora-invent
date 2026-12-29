import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { createPool, type Setup } from './setup';

describe('dlmm-pro pools', () => {
  let setup: Setup;

  before(async () => {
    setup = await createPool();
  });

  it('has the parameters it was created with', async () => {
    const { wallet, pool } = setup;
    const { result } = await wallet.run('dlmm-pro-get-pool', { pool });
    assert.equal(result.creator, wallet.address);
    assert.equal(result.tickSpacing, 10);
    assert.equal(result.liquidityMining, true);
    assert.equal(Number(result.price), 1);
  });

  it('creates a pool from a static config', async () => {
    const { wallet, baseMint, quoteMint, pool } = setup;
    const { result } = await wallet.run('dlmm-pro-create-pool', {
      baseMint,
      quoteMint,
      initialPrice: '1',
      configIndex: 0,
    });
    assert.notEqual(result.pool, pool);
    const { result: created } = await wallet.run('dlmm-pro-get-pool', { pool: result.pool });
    assert.equal(created.creator, wallet.address);
    assert.equal(Number(created.price), 1);
  });

  it('moves the price of an empty pool', async () => {
    const { wallet, pool } = setup;
    const { result: synced } = await wallet.run('dlmm-pro-sync-price', { pool, price: '2' });
    const { result } = await wallet.run('dlmm-pro-get-pool', { pool });
    assert.equal(result.price, synced.price);
    assert.ok(Math.abs(Number(result.price) - 2) < 0.001);
  });

  it('extends the oracle', async () => {
    const { wallet, pool } = setup;
    await wallet.run('dlmm-pro-increase-oracle-length', { pool, length: 10 });
  });
});
