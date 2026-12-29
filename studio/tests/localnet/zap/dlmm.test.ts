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
    assert.ok(await getPosition(position));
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
    await other.wallet.run('zap-rebalance-dlmm-position', {
      pool: result.pool,
      position: narrow.result.positions[0],
    });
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
});
