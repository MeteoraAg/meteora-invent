import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { createWallet } from '../harness';
import { createPool, getPositions, SOL, type Setup } from './setup';

describe('damm-v2 positions', () => {
  let setup: Setup;
  /** The position the pool was created with. */
  let seed: string;

  before(async () => {
    setup = await createPool();
    seed = (await getPositions(setup.wallet, setup.pool))[0].position;
  });

  const find = async (position: string) =>
    (await getPositions(setup.wallet, setup.pool)).find(
      (candidate: { position: string }) => candidate.position === position
    );

  it('simulates without sending', async () => {
    const { wallet, pool } = setup;
    const { transactions } = await wallet.simulate('damm-v2-open-position', {
      pool,
      quoteAmount: '1',
    });
    assert.ok(transactions.every(({ signature }) => !signature));
    assert.equal((await getPositions(wallet, pool)).length, 1);
  });

  it('opens a position, adds to it, earns and claims fees', async () => {
    const { wallet, pool, baseMint } = setup;
    const { result: opened } = await wallet.run('damm-v2-open-position', {
      pool,
      quoteAmount: '1',
    });
    assert.ok(Math.abs(Number(opened.quoteAmount) - 1) < 0.0001);
    const before = await find(opened.position);
    await wallet.run('damm-v2-add-liquidity', {
      pool,
      position: opened.position,
      baseAmount: '500',
    });
    const added = await find(opened.position);
    assert.ok(Number(added.baseAmount) > Number(before.baseAmount));

    await wallet.run('damm-v2-swap', { pool, inputMint: SOL, amountIn: '2' });
    await wallet.run('damm-v2-swap', { pool, inputMint: baseMint, amountIn: '1000' });
    const earned = await find(opened.position);
    assert.ok(Number(earned.feeBase) > 0 && Number(earned.feeQuote) > 0);
    const { result: claimed } = await wallet.run('damm-v2-claim-fees', { pool });
    assert.equal(claimed.length, 2);
    assert.equal((await find(opened.position)).feeQuote, '0');
  });

  it('withdraws a share, then everything, and closes', async () => {
    const { wallet, pool } = setup;
    const position = (await getPositions(wallet, pool)).find(
      (candidate: { position: string }) => candidate.position !== seed
    ).position;
    const full = await find(position);
    const { result } = await wallet.run('damm-v2-remove-liquidity', { pool, position, bps: 5000 });
    assert.ok(Math.abs(Number(result.withdrawnBase) - Number(full.baseAmount) / 2) < 0.001);
    await assert.rejects(wallet.run('damm-v2-close-position', { pool, position }), /has liquidity/);
    await wallet.run('damm-v2-remove-liquidity', { pool, position, close: true });
    assert.equal(await find(position), undefined);
  });

  it('closes a position that was emptied earlier', async () => {
    const { wallet, pool } = setup;
    const { result } = await wallet.run('damm-v2-open-position', { pool, baseAmount: '100' });
    const { position } = result;
    await wallet.run('damm-v2-remove-liquidity', { pool, position });
    await wallet.run('damm-v2-close-position', { pool, position });
    assert.equal(await find(position), undefined);
  });

  it('splits a position and merges it back', async () => {
    const { wallet, pool } = setup;
    const whole = await find(seed);
    const { result: split } = await wallet.run('damm-v2-split-position', {
      pool,
      position: seed,
      bps: 2500,
    });
    const part = await find(split.newPosition);
    assert.ok(Math.abs(Number(part.baseAmount) / Number(whole.baseAmount) - 0.25) < 0.001);

    await wallet.run('damm-v2-merge-positions', {
      pool,
      position: seed,
      sourcePosition: split.newPosition,
    });
    assert.equal(await find(split.newPosition), undefined);
    const merged = await find(seed);
    assert.ok(Math.abs(Number(merged.baseAmount) / Number(whole.baseAmount) - 1) < 0.001);
  });

  it('splits a share off to another wallet and approves a delegate', async () => {
    const { wallet, pool } = setup;
    const other = await createWallet();
    const { result } = await wallet.run('damm-v2-split-position', {
      pool,
      position: seed,
      bps: 1000,
      owner: other.address,
    });
    const [received] = await getPositions(other, pool);
    assert.equal(received.position, result.newPosition);
    await other.run('damm-v2-set-position-delegate', {
      pool,
      delegate: wallet.address,
      permissions: ['claim-fee-to-owner', 'claim-reward-to-owner'],
    });
    await other.run('damm-v2-remove-liquidity', { pool, close: true });
    assert.deepEqual(await getPositions(other, pool), []);
  });
});
