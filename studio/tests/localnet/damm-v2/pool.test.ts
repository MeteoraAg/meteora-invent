import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { createToken, createWallet, type Wallet } from '../harness';
import { parameters, SOL } from './setup';

describe('damm-v2 pools', () => {
  let wallet: Wallet;

  before(async () => {
    wallet = await createWallet();
  });

  const create = async (input: object) => {
    const baseMint = await createToken(wallet, 'BASE');
    const { result } = await wallet.run('damm-v2-create-pool', {
      baseMint,
      baseAmount: '10000',
      initialPrice: '0.001',
      ...input,
    });
    const { result: pool } = await wallet.run('damm-v2-get-pool', { pool: result.pool });
    return { baseMint, created: result, pool };
  };

  it('creates a balanced pool and swaps both ways', async () => {
    const { baseMint, created, pool } = await create({
      quoteAmount: '10',
      parameters: { ...parameters, collectFeeIn: 'quote' },
    });
    assert.equal(pool.price, '0.001');
    assert.equal(pool.currentFeeBps, 100);
    assert.equal(pool.collectFeeIn, 'quote');
    assert.ok(Number(created.baseAmount) <= 10_000 && Number(created.quoteAmount) <= 10);

    const buy = { pool: created.pool, inputMint: SOL, amountIn: '1' };
    const { result: quote } = await wallet.run('damm-v2-get-quote', buy);
    const { result: bought, transactions } = await wallet.run('damm-v2-swap', buy);
    assert.equal(bought.quotedAmountOut, quote.amountOut);
    const { SOL: paid, [baseMint]: received } = transactions[0]!.balanceChanges!;
    assert.equal(received, quote.amountOut);
    assert.ok(Number(paid) < -1 && Number(paid) > -1.01);
    assert.ok(Number(bought.minimumAmountOut) < Number(quote.amountOut));

    const exactOut = { pool: created.pool, inputMint: baseMint, amountOut: '0.5' };
    const { result: cost } = await wallet.run('damm-v2-get-quote', exactOut);
    const { result: sold } = await wallet.run('damm-v2-swap', exactOut);
    assert.equal(sold.quotedAmountIn, cost.amountIn);
    assert.ok(Number(sold.maximumAmountIn) > Number(cost.amountIn));
    await assert.rejects(
      wallet.run('damm-v2-swap', { ...exactOut, amountIn: '1' }),
      /either --amount-in or --amount-out/
    );
  });

  it('creates a pool of base tokens only, with a locked position', async () => {
    const { created, pool } = await create({
      parameters: {
        baseFee: {
          mode: 'time-exponential',
          startingFeeBps: 5000,
          endingFeeBps: 100,
          periods: 60,
          duration: 3600,
        },
      },
      lockLiquidity: true,
    });
    assert.equal(created.quoteAmount, '0');
    assert.equal(pool.minPrice, '0.001');
    assert.equal(pool.price, '0.001');
    assert.ok(pool.currentFeeBps > 4000);
    const { result } = await wallet.run('damm-v2-get-positions', { pool: created.pool });
    assert.equal(result.positions[0].unlockedLiquidity, '0');
    assert.notEqual(result.positions[0].permanentLockedLiquidity, '0');
  });

  it('creates a compounding pool that opens later, for another creator', async () => {
    const { address: creator } = await createWallet();
    const activationPoint = Math.floor(Date.now() / 1000) + 3600;
    const { created, pool } = await create({
      quoteAmount: '10',
      activationPoint,
      creator,
      parameters: {
        baseFee: {
          mode: 'market-cap-linear',
          startingFeeBps: 1000,
          endingFeeBps: 100,
          periods: 10,
          priceMultiple: 100,
          expiration: 86_400,
        },
        collectFeeIn: 'compounding',
        compoundingFeeBps: 5000,
      },
    });
    assert.equal(pool.collectFeeIn, 'compounding');
    assert.equal(pool.price, '0.001');
    assert.equal(pool.minPrice, undefined);
    assert.equal(pool.activationPoint, String(activationPoint));
    assert.equal(pool.creator, creator);
    await assert.rejects(
      wallet.run('damm-v2-swap', { pool: created.pool, inputMint: SOL, amountIn: '1' }),
      /disabled/i
    );
  });

  it('creates a pool from a static config', async () => {
    const { created, pool } = await create({ quoteAmount: '10', type: 'config', configIndex: 1 });
    assert.equal(pool.collectFeeIn, 'quote');
    assert.equal(pool.currentFeeBps, 25);
    assert.equal(pool.price, '0.001');
    await wallet.run('damm-v2-swap', { pool: created.pool, inputMint: SOL, amountIn: '1' });
  });

  it('says why a config pool needs quote tokens', async () => {
    await assert.rejects(create({ type: 'config', configIndex: 0 }), /without quote tokens/);
  });
});
