import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { createPool, type Setup } from './setup';

/** More bins than one position holds, and more than one transaction deposits into. */
const range = { minPrice: '0.1', maxPrice: '4' };

describe('dlmm wide positions', () => {
  let setup: Setup;

  before(async () => {
    setup = await createPool();
  });

  const positions = async () => {
    const { wallet, pool } = setup;
    const { result } = await wallet.run('dlmm-get-positions', { pool });
    return result.positions;
  };

  it('opens a range over several positions', async () => {
    const { wallet, pool, baseMint } = setup;
    const { result, transactions } = await wallet.run('dlmm-open-position', {
      pool,
      amountX: '100000',
      amountY: '100000',
      strategy: 'bid-ask',
      ...range,
    });
    assert.ok(result.bins > 1400);
    assert.equal(result.positions.length, 2);
    assert.ok(transactions.length > 2);

    const opened = await positions();
    const total = (field: 'amountX' | 'amountY') =>
      opened.reduce((sum: number, item: Record<string, string>) => sum + Number(item[field]), 0);
    assert.equal(
      opened.reduce((sum: number, { bins }: { bins: number }) => sum + bins, 0),
      result.bins
    );
    assert.ok(Math.abs(total('amountX') - Number(result.depositedX)) < 1);
    assert.ok(Math.abs(total('amountY') - Number(result.depositedY)) < 1);
    await wallet.run('dlmm-swap', { pool, inputMint: baseMint, amountIn: '2000' });
  });

  it('adds to, claims from and closes one of them', async () => {
    const { wallet, pool } = setup;
    const [first] = await positions();
    const { position } = first;
    await wallet.run('dlmm-add-liquidity', { pool, position, amountX: '1000', amountY: '1000' });
    await wallet.run('dlmm-claim-fees', { pool });
    await wallet.run('dlmm-remove-liquidity', { pool, position, close: true });
    assert.equal((await positions()).length, 1);
  });
});
