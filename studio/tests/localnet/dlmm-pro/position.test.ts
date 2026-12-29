import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { createPool, deposit, type Setup } from './setup';

describe('dlmm-pro positions', () => {
  let setup: Setup;

  before(async () => {
    setup = await createPool();
  });

  const positions = async () => {
    const { wallet, pool } = setup;
    const { result } = await wallet.run('dlmm-pro-get-positions', { pool });
    return result.positions;
  };

  it('simulates without sending', async () => {
    const { wallet, pool } = setup;
    const { transactions } = await wallet.simulate('dlmm-pro-open-position', { pool, ...deposit });
    assert.ok(transactions.every(({ signature }) => !signature));
    assert.deepEqual(await positions(), []);
  });

  it('opens a position and adds to it', async () => {
    const { wallet, pool } = setup;
    const { result } = await wallet.run('dlmm-pro-open-position', {
      pool,
      ...deposit,
      strategy: 'curve',
    });
    const depositedX = Number(result.depositedX);
    assert.ok(depositedX > 0 && depositedX <= 1000);

    const [opened] = await positions();
    assert.equal(opened.position, result.position);
    await wallet.run('dlmm-pro-add-liquidity', { pool, amountX: '500', amountY: '500' });
    const [added] = await positions();
    assert.ok(Number(added.ranges[0].amountX) > Number(opened.ranges[0].amountX));
  });

  it('earns fees from swaps, compounds and claims them', async () => {
    const { wallet, pool, baseMint, quoteMint } = setup;
    const sell = { pool, inputMint: baseMint, amountIn: '50' };
    const { result: quote } = await wallet.run('dlmm-pro-get-quote', sell);
    const { result: swap } = await wallet.run('dlmm-pro-swap', sell);
    assert.equal(swap.quotedAmountOut, quote.amountOut);
    await wallet.run('dlmm-pro-swap', { pool, inputMint: quoteMint, amountIn: '50' });
    const [earned] = await positions();
    assert.ok(Number(earned.feeX) > 0 && Number(earned.feeY) > 0);

    await wallet.run('dlmm-pro-compound-fees', { pool });
    await wallet.run('dlmm-pro-swap', sell);
    const { result: claimed } = await wallet.run('dlmm-pro-claim-fees', { pool });
    assert.ok(Number(claimed[0].feeY) > 0);
    const [emptied] = await positions();
    assert.equal(emptied.feeY, '0');
  });

  it('delegates, withdraws and closes', async () => {
    const { wallet, pool, baseMint } = setup;
    await wallet.run('dlmm-pro-set-position-delegate', {
      pool,
      delegate: baseMint,
      permissions: ['claim-fee'],
    });
    await wallet.run('dlmm-pro-remove-liquidity', { pool, bps: 5000 });
    await wallet.run('dlmm-pro-remove-liquidity', { pool, close: true });
    assert.deepEqual(await positions(), []);
  });

  it('locks a share on a schedule and the rest for good', async () => {
    const { wallet, pool } = setup;
    await wallet.run('dlmm-pro-open-position', { pool, ...deposit });
    await wallet.run('dlmm-pro-lock-position', {
      pool,
      bps: 5000,
      vesting: {
        cliffUnlockBps: 1000,
        bpsPerPeriod: 900,
        periodFrequency: 3600,
        numberOfPeriod: 10,
      },
    });
    await wallet.run('dlmm-pro-lock-position', { pool, permanent: true });
    const [{ ranges }] = await positions();
    assert.equal(ranges[0].unlockedLiquidity, '0');
    assert.notEqual(ranges[0].vestingLiquidity, '0');
    assert.notEqual(ranges[0].permanentLockedLiquidity, '0');
  });
});
