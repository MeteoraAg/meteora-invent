import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { createWallet } from '../harness';
import { createPool, getPool, SOL, URI } from './setup';

describe('dbc trading', () => {
  let setup: Awaited<ReturnType<typeof createPool>>;

  before(async () => {
    setup = await createPool({ buyAmount: '0.5' });
  });

  it('creates the config and the pool together', async () => {
    const { wallet, pool, created } = setup;
    const state = await getPool(wallet, pool);
    assert.equal(state.poolConfig, created.poolConfig);
    assert.equal(state.creator, wallet.address);
    assert.ok(Number(state.quoteReserve) > 0);
  });

  it('simulates a launch before sending it', async () => {
    const { wallet, created } = setup;
    const { transactions } = await wallet.simulate('dbc-create-pool', {
      poolConfig: created.poolConfig,
      name: 'Dry',
      symbol: 'DRY',
      uri: URI,
      buyAmount: '0.1',
    });
    assert.deepEqual(
      transactions.map(({ status }) => status),
      ['simulated']
    );
  });

  it('buys and sells with an exact amount on either side', async () => {
    const { wallet, pool, baseMint } = setup;
    const { result: quote } = await wallet.run('dbc-get-quote', {
      pool,
      inputMint: SOL,
      amountIn: '0.2',
    });
    const { result: bought } = await wallet.run('dbc-swap', {
      pool,
      inputMint: SOL,
      amountIn: '0.2',
    });
    assert.equal(bought.quotedAmountOut, quote.quotedAmountOut);
    await wallet.run('dbc-swap', { pool, inputMint: SOL, amountOut: '1000' });
    await wallet.run('dbc-swap', { pool, inputMint: baseMint, amountIn: '1000' });
    const { result: sold } = await wallet.run('dbc-swap', {
      pool,
      inputMint: baseMint,
      amountOut: '0.05',
    });
    assert.ok(Number(sold.maximumAmountIn) > Number(sold.quotedAmountIn));
  });

  it('publishes partner and pool metadata', async () => {
    const { wallet, pool } = setup;
    const metadata = {
      name: 'Studio',
      website: 'https://example.com',
      logo: 'https://example.com/logo.png',
    };
    await wallet.run('dbc-create-partner-metadata', metadata);
    await wallet.run('dbc-create-pool-metadata', { pool, ...metadata });
  });

  it('hands the pool to a new creator', async () => {
    const { wallet, pool } = setup;
    const { address: newCreator } = await createWallet();
    await wallet.run('dbc-transfer-pool-creator', { pool, newCreator });
    assert.equal((await getPool(wallet, pool)).creator, newCreator);
  });
});
