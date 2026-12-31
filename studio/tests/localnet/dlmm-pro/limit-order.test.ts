import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { createPool, deposit, type Setup } from './setup';

describe('dlmm-pro limit orders', () => {
  let setup: Setup;

  before(async () => {
    setup = await createPool();
    await setup.wallet.run('dlmm-pro-open-position', { pool: setup.pool, ...deposit });
  });

  it('fills an ask that the price crosses', async () => {
    const { wallet, pool, baseMint, quoteMint } = setup;
    const { result: ask } = await wallet.run('dlmm-pro-place-limit-order', {
      pool,
      side: 'ask',
      orders: [
        { price: '1.01', amount: '10' },
        { price: '1.2', amount: '20' },
      ],
    });
    await wallet.run('dlmm-pro-swap', { pool, inputMint: quoteMint, amountIn: '200' });

    const { result } = await wallet.run('dlmm-pro-get-limit-orders', { pool });
    const [{ orders }] = result.limitOrders;
    assert.deepEqual(
      orders.map(({ status }: { status: string }) => status),
      ['filled', 'open']
    );
    assert.deepEqual(
      orders.map(({ filled }: { filled: string }) => filled),
      ['10', '0']
    );
    await wallet.run('dlmm-pro-set-limit-order-delegate', {
      limitOrder: ask.limitOrder,
      delegate: baseMint,
    });
  });

  it('cancels every order', async () => {
    const { wallet, pool } = setup;
    await wallet.run('dlmm-pro-place-limit-order', {
      pool,
      side: 'bid',
      orders: [{ price: '0.95', amount: '10' }],
    });
    const { result } = await wallet.run('dlmm-pro-cancel-limit-order', { pool, all: true });
    assert.equal(result.cancelled.length, 2);
    const { result: left } = await wallet.run('dlmm-pro-get-limit-orders', { pool });
    assert.deepEqual(left.limitOrders, []);
  });
});
