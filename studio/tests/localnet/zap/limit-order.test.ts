import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { createTokens, type Tokens } from './setup';

describe('zap crossed limit order', () => {
  let tokens: Tokens;
  let pool: string;

  const place = (input: object) =>
    tokens.wallet.run('zap-place-crossed-limit-order', { pool, ...input });

  before(async () => {
    tokens = await createTokens();
    const { result } = await tokens.wallet.run('dlmm-pro-create-pool', {
      baseMint: tokens.baseMint,
      quoteMint: tokens.quoteMint,
      initialPrice: '1',
      type: 'launch',
      parameters: { tickSpacing: 10, baseFee: { mode: 'fixed', feeBps: 100 } },
    });
    pool = result.pool;
    await tokens.wallet.run('dlmm-pro-open-position', {
      pool,
      amountX: '1000',
      amountY: '1000',
      minPrice: '0.8',
      maxPrice: '1.25',
    });
  });

  it('swaps up to the price and rests the remainder', async () => {
    const { result } = await place({ side: 'bid', price: '1.02', amount: '1000' });
    assert.ok(Number(result.restingAmount) > 0);
    assert.ok(Number(result.restingAmount) < 1000);
    const orders = await tokens.wallet.run('dlmm-pro-get-limit-orders', { pool });
    assert.equal(orders.result.limitOrders[0].limitOrder, result.limitOrder);
    assert.equal(orders.result.limitOrders[0].side, 'bid');
  });

  it('leaves no order when the swap takes the whole amount', async () => {
    const { result } = await place({ side: 'bid', price: '1.2', amount: '1' });
    assert.equal(result.limitOrder, null);
    assert.equal(result.restingAmount, '0');
  });
});
