import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { createTokens, range, type Tokens } from './setup';

describe('zap on DLMM', () => {
  let tokens: Tokens;
  let pool: string;
  let position: string;

  const getPositions = async () =>
    (await tokens.wallet.run('dlmm-get-positions', { pool })).result.positions;
  const getPosition = async (address: string) =>
    (await getPositions()).find((item: { position: string }) => item.position === address);

  before(async () => {
    tokens = await createTokens();
    const { result } = await tokens.wallet.run('dlmm-create-pool', {
      baseMint: tokens.baseMint,
      quoteMint: tokens.quoteMint,
      initialPrice: '1',
      type: 'launch',
      binStep: 25,
      baseFeeBps: 100,
    });
    pool = result.pool;
    await tokens.wallet.run('dlmm-open-position', {
      pool,
      ...range,
      amountX: '100000',
      amountY: '100000',
    });
  });

  it('opens a position from one token', async () => {
    const { result } = await tokens.wallet.run('zap-in-dlmm', {
      pool,
      inputMint: tokens.quoteMint,
      amountIn: '1000',
      ...range,
    });
    position = result.position;
    assert.equal(result.route, 'pool');
    assert.equal((await getPosition(position)).minPrice, result.minPrice);
  });

  it('opens a range above the current price from the other token', async () => {
    const { result } = await tokens.wallet.run('zap-in-dlmm', {
      pool,
      inputMint: tokens.quoteMint,
      amountIn: '100',
      minPrice: '1.03',
      maxPrice: '1.08',
    });
    assert.equal(result.expectedY, '0');
    assert.ok(await getPosition(result.position));
  });

  it('opens a range that ends at the current price from the other token', async () => {
    const { price } = (await tokens.wallet.run('dlmm-get-pool', { pool })).result;
    const { result } = await tokens.wallet.run('zap-in-dlmm', {
      pool,
      inputMint: tokens.baseMint,
      amountIn: '100',
      minPrice: '0.95',
      maxPrice: price,
    });
    assert.equal(result.swappedAmount, '100');
    assert.equal(result.expectedX, '0');
    assert.ok(Number(result.expectedY) > 90);
  });

  it('opens a range that starts at the current price from the other token', async () => {
    const { price } = (await tokens.wallet.run('dlmm-get-pool', { pool })).result;
    const { result } = await tokens.wallet.run('zap-in-dlmm', {
      pool,
      inputMint: tokens.quoteMint,
      amountIn: '100',
      minPrice: price,
      maxPrice: '1.05',
    });
    assert.equal(result.swappedAmount, '100');
    assert.equal(result.expectedY, '0');
    const { amountX } = await getPosition(result.position);
    assert.ok(Number(amountX) > 90);
  });

  it('opens a range that no bin array holds yet', async () => {
    const { result } = await tokens.wallet.run('zap-in-dlmm', {
      pool,
      inputMint: tokens.quoteMint,
      amountIn: '100',
      minPrice: '0.3',
      maxPrice: '0.35',
    });
    assert.ok(await getPosition(result.position));
  });

  it('moves a position to the current price', async () => {
    await tokens.wallet.run('dlmm-swap', {
      pool,
      inputMint: tokens.quoteMint,
      amountIn: '60000',
      slippageBps: 1000,
    });
    const before = await getPosition(position);
    const { result } = await tokens.wallet.run('zap-rebalance-dlmm-position', { pool, position });
    const after = await getPosition(position);
    assert.equal(after.position, before.position);
    assert.notEqual(after.minPrice, before.minPrice);
    assert.equal(after.minPrice, result.minPrice);
    assert.ok(Number(result.expectedX) > 0 && Number(result.expectedY) > 0);
  });

  it('rebalances into a range that a single bin array holds', async () => {
    const other = await createTokens();
    const { result } = await other.wallet.run('dlmm-create-pool', {
      baseMint: other.baseMint,
      quoteMint: other.quoteMint,
      initialPrice: '1.1',
      type: 'launch',
      binStep: 25,
      baseFeeBps: 100,
    });
    const openPosition = (amount: string, minPrice: string, maxPrice: string) =>
      other.wallet.run('dlmm-open-position', {
        pool: result.pool,
        amountX: amount,
        amountY: amount,
        minPrice,
        maxPrice,
      });
    // The swap of a rebalance needs liquidity other than that of the position it moves.
    await openPosition('10000', '1.05', '1.15');
    const narrow = await openPosition('100', '1.08', '1.12');
    const position = narrow.result.positions[0];
    await other.wallet.run('zap-rebalance-dlmm-position', { pool: result.pool, position });
    const { result: held } = await other.wallet.run('dlmm-get-positions', { pool: result.pool });
    const moved = held.positions.find((item: { position: string }) => item.position === position);
    assert.equal(moved.inRange, true);
  });

  it('withdraws a share into one token', async () => {
    const { result } = await tokens.wallet.run('zap-out-dlmm', {
      pool,
      position,
      bps: 5000,
      outputMint: tokens.quoteMint,
    });
    assert.ok(Number(result.quotedAmountOut) > 400);
  });

  it('withdraws everything into one token and closes the position', async () => {
    await tokens.wallet.run('zap-out-dlmm', {
      pool,
      position,
      outputMint: tokens.baseMint,
      close: true,
    });
    assert.equal(await getPosition(position), undefined);
  });

  it('quotes the swap on the liquidity that the withdrawal leaves', async () => {
    const { wallet, baseMint, quoteMint } = await createTokens();
    const created = await wallet.run('dlmm-create-pool', {
      baseMint,
      quoteMint,
      initialPrice: '1',
      type: 'launch',
      binStep: 25,
      baseFeeBps: 100,
    });
    const { pool } = created.result;
    const opened = await wallet.run('dlmm-open-position', {
      pool,
      minPrice: '0.7',
      maxPrice: '1.4',
      amountX: '100000',
      amountY: '100000',
    });
    const zapOut = (bps: number) =>
      wallet.run('zap-out-dlmm', {
        pool,
        position: opened.result.positions[0],
        bps,
        outputMint: quoteMint,
      });

    const { result, transactions } = await zapOut(2000);
    const received = Number(transactions[0]!.balanceChanges![quoteMint]);
    assert.ok(Math.abs(received - Number(result.quotedAmountOut)) < 0.01);
    await assert.rejects(zapOut(7000), /cannot swap all of the withdrawal/);
  });
});
