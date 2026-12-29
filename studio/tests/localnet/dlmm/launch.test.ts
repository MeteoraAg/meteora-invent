import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { createPool, inOneDay, type Setup } from './setup';

describe('dlmm launches', () => {
  let setup: Setup;

  before(async () => {
    setup = await createPool({ activationPoint: inOneDay() });
  });

  const positions = async () => {
    const { wallet, pool } = setup;
    const { result } = await wallet.run('dlmm-get-positions', { pool });
    return result.positions;
  };

  it('seeds a price curve, and a second run has nothing left to do', async () => {
    const { wallet, pool } = setup;
    const curve = { pool, seedAmount: '1000000', minPrice: '1', maxPrice: '2' };
    await wallet.run('dlmm-seed-liquidity-lfg', curve);

    const seeded = await positions();
    const total = seeded.reduce(
      (sum: number, { amountX }: { amountX: string }) => sum + Number(amountX),
      0
    );
    assert.ok(seeded.length > 1);
    assert.ok(Math.abs(total - 1_000_000) < 1);
    const { transactions } = await wallet.run('dlmm-seed-liquidity-lfg', curve);
    assert.deepEqual(transactions, []);
  });

  it('seeds one bin', async () => {
    const { wallet, pool } = setup;
    const { result } = await wallet.run('dlmm-seed-liquidity-single-bin', {
      pool,
      seedAmount: '5000',
      price: '3',
    });
    const seeded = await positions();
    const single = seeded.find(
      ({ position }: { position: string }) => position === result.position
    );
    assert.equal(single.bins, 1);
    assert.equal(single.amountX, '5000');
  });
});
