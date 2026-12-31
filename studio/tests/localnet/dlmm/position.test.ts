import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { createPool, deposit, type Setup } from './setup';

describe('dlmm positions', () => {
  let setup: Setup;

  before(async () => {
    setup = await createPool();
  });

  const positions = async () => {
    const { wallet, pool } = setup;
    const { result } = await wallet.run('dlmm-get-positions', { pool });
    return result.positions;
  };

  it('simulates without sending', async () => {
    const { wallet, pool } = setup;
    const { transactions } = await wallet.simulate('dlmm-open-position', { pool, ...deposit });
    assert.ok(transactions.every(({ signature }) => !signature));
    assert.deepEqual(await positions(), []);
  });

  it('opens a position and adds to it', async () => {
    const { wallet, pool } = setup;
    const { result } = await wallet.run('dlmm-open-position', {
      pool,
      ...deposit,
      strategy: 'curve',
    });
    const depositedX = Number(result.depositedX);
    assert.ok(depositedX > 990 && depositedX <= 1000);

    const [opened] = await positions();
    assert.equal(opened.position, result.positions[0]);
    assert.equal(opened.bins, result.bins);
    assert.ok(Math.abs(Number(opened.amountX) - depositedX) < 0.001);
    await wallet.run('dlmm-add-liquidity', {
      pool,
      amountX: '500',
      amountY: '500',
      slippageBps: 0,
    });
    const [added] = await positions();
    assert.ok(Number(added.amountX) > Number(opened.amountX) + 490);
  });

  it('earns fees from swaps and claims them', async () => {
    const { wallet, pool, baseMint, quoteMint } = setup;
    await wallet.run('dlmm-swap', { pool, inputMint: baseMint, amountIn: '50' });
    await wallet.run('dlmm-swap', { pool, inputMint: quoteMint, amountIn: '50' });
    const [earned] = await positions();
    assert.ok(Number(earned.feeX) > 0 && Number(earned.feeY) > 0);

    const { result } = await wallet.run('dlmm-claim-fees', { pool });
    assert.equal(result.claimed[0].feeY, earned.feeY);
    const [claimed] = await positions();
    assert.equal(claimed.feeY, '0');
    const again = await wallet.run('dlmm-claim-fees', { pool });
    assert.deepEqual(again.transactions, []);
  });

  it('widens and narrows the range', async () => {
    const { wallet, pool } = setup;
    const [before] = await positions();
    const { result: wider } = await wallet.run('dlmm-increase-position-length', {
      pool,
      minPrice: '0.7',
      maxPrice: '1.5',
    });
    const [widened] = await positions();
    assert.equal(widened.bins, wider.bins);
    await wallet.run('dlmm-decrease-position-length', {
      pool,
      minPrice: before.minPrice,
      maxPrice: before.maxPrice,
    });
    const [narrowed] = await positions();
    assert.equal(narrowed.minPrice, before.minPrice);
    assert.equal(narrowed.maxPrice, before.maxPrice);
  });

  it('centers the position on the current price', async () => {
    const { wallet, pool, quoteMint } = setup;
    await wallet.run('dlmm-swap', { pool, inputMint: quoteMint, amountIn: '1200' });
    const [before] = await positions();
    const { result } = await wallet.run('dlmm-rebalance-position', { pool, slippageBps: 0 });
    const [after] = await positions();
    assert.equal(after.minPrice, result.minPrice);
    assert.ok(Number(after.minPrice) > Number(before.minPrice));
    assert.equal(after.bins, before.bins);
    assert.equal(after.inRange, true);
  });

  it('lets anyone claim, then stops that', async () => {
    const { wallet, pool } = setup;
    await wallet.run('dlmm-set-permissionless-claim', { pool });
    await wallet.run('dlmm-set-permissionless-claim', { pool, enabled: false });
  });

  it('withdraws a share, then closes', async () => {
    const { wallet, pool } = setup;
    const [before] = await positions();
    const { result } = await wallet.run('dlmm-remove-liquidity', { pool, bps: 5000 });
    const [halved] = await positions();
    const left = Number(before.amountY) - Number(result.withdrawnY);
    assert.ok(Math.abs(Number(halved.amountY) - left) < 0.001);
    await wallet.run('dlmm-remove-liquidity', { pool, close: true });
    assert.deepEqual(await positions(), []);
  });

  it('closes an emptied position that still has fees to claim', async () => {
    const { wallet, pool, baseMint } = setup;
    await wallet.run('dlmm-open-position', { pool, ...deposit });
    await wallet.run('dlmm-swap', { pool, inputMint: baseMint, amountIn: '50' });
    await wallet.run('dlmm-remove-liquidity', { pool });
    const [emptied] = await positions();
    assert.ok(Number(emptied.feeX) > 0);
    await wallet.run('dlmm-close-position', { pool });
    assert.deepEqual(await positions(), []);
  });

  it('takes one token when the range is on one side of the price', async () => {
    const { wallet, pool } = setup;
    const { result: current } = await wallet.run('dlmm-get-positions', { pool });
    const price = Number(current.price);
    const above = {
      pool,
      minPrice: String(price * 1.05),
      maxPrice: String(price * 1.1),
    };
    await assert.rejects(
      wallet.run('dlmm-open-position', { ...above, amountY: '10' }),
      /takes --amount-x/
    );
    const { result } = await wallet.run('dlmm-open-position', { ...above, amountX: '10' });
    assert.equal(result.depositedY, '0');
    const [opened] = await positions();
    assert.equal(opened.inRange, false);
    assert.equal(opened.amountY, '0');
  });
});
