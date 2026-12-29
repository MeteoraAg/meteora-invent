import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { createPool, deposit, type Setup } from './setup';

describe('dlmm swaps and limit orders', () => {
  let setup: Setup;

  before(async () => {
    setup = await createPool();
    await setup.wallet.run('dlmm-open-position', { pool: setup.pool, ...deposit });
  });

  const limitOrders = async () => {
    const { wallet, pool } = setup;
    const { result } = await wallet.run('dlmm-get-limit-orders', { pool });
    return result.limitOrders;
  };

  it('swaps an exact input', async () => {
    const { wallet, pool, baseMint } = setup;
    const sell = { pool, inputMint: baseMint, amountIn: '50' };
    const { result: quote } = await wallet.run('dlmm-get-quote', sell);
    const { result } = await wallet.run('dlmm-swap', sell);
    assert.equal(result.quotedAmountOut, quote.amountOut);
    assert.ok(Number(result.minimumAmountOut) < Number(quote.amountOut));
  });

  it('swaps for an exact output', async () => {
    const { wallet, pool, quoteMint } = setup;
    const buy = { pool, inputMint: quoteMint, amountOut: '25' };
    const { result: quote } = await wallet.run('dlmm-get-quote', buy);
    assert.equal(quote.amountOut, '25');
    const { result } = await wallet.run('dlmm-swap', buy);
    assert.equal(result.quotedAmountIn, quote.amountIn);
    assert.ok(Number(result.maximumAmountIn) > Number(quote.amountIn));
  });

  it('fills an ask that the price crosses', async () => {
    const { wallet, pool, quoteMint } = setup;
    await wallet.run('dlmm-place-limit-order', {
      pool,
      side: 'ask',
      orders: [
        { price: '1.02', amount: '10' },
        { price: '1.3', amount: '20' },
      ],
    });
    await wallet.run('dlmm-swap', { pool, inputMint: quoteMint, amountIn: '400' });

    const [{ orders }] = await limitOrders();
    assert.deepEqual(
      orders.map(({ status }: { status: string }) => status),
      ['filled', 'open']
    );
    assert.equal(orders[0].filled, '10');
    assert.ok(Number(orders[0].received) > 10);
  });

  it('cancels one order, then every order', async () => {
    const { wallet, pool } = setup;
    const { result: bid } = await wallet.run('dlmm-place-limit-order', {
      pool,
      side: 'bid',
      orders: [{ price: '0.8', amount: '10' }],
    });
    await wallet.run('dlmm-cancel-limit-order', { pool, limitOrder: bid.limitOrder });
    assert.equal((await limitOrders()).length, 1);
    await wallet.run('dlmm-cancel-limit-order', { pool, all: true });
    assert.deepEqual(await limitOrders(), []);
  });
});
