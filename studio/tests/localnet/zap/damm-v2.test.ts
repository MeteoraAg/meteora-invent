import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { createTokens, type Tokens } from './setup';

describe('zap on DAMM v2', () => {
  let tokens: Tokens;
  let pool: string;
  let position: string;

  const getPositions = async () =>
    (await tokens.wallet.run('damm-v2-get-positions', { pool })).result.positions;
  const getPosition = async (mint: string) =>
    (await getPositions()).find((item: { position: string }) => item.position === mint);

  before(async () => {
    tokens = await createTokens();
    const { result } = await tokens.wallet.run('damm-v2-create-pool', {
      baseMint: tokens.baseMint,
      quoteMint: tokens.quoteMint,
      baseAmount: '100000',
      quoteAmount: '100000',
      initialPrice: '1',
      parameters: { baseFee: { mode: 'fixed', feeBps: 100 } },
    });
    pool = result.pool;
  });

  it('opens a position from one token', async () => {
    const { result } = await tokens.wallet.run('zap-in-damm-v2', {
      pool,
      inputMint: tokens.quoteMint,
      amountIn: '1000',
    });
    position = result.position;
    assert.equal(result.route, 'pool');
    const opened = await getPosition(position);
    assert.ok(Number(opened.baseAmount) > 490);
    assert.ok(Number(opened.quoteAmount) > 490);
  });

  it('deposits into a position that exists', async () => {
    const held = await getPosition(position);
    await tokens.wallet.run('zap-in-damm-v2', {
      pool,
      position,
      inputMint: tokens.baseMint,
      amountIn: '1000',
    });
    const grown = await getPosition(position);
    assert.equal((await getPositions()).length, 2);
    assert.ok(Number(grown.unlockedLiquidity) > Number(held.unlockedLiquidity) * 1.9);
  });

  it('withdraws a share into one token', async () => {
    const held = await getPosition(position);
    const { result } = await tokens.wallet.run('zap-out-damm-v2', {
      pool,
      position,
      bps: 5000,
      outputMint: tokens.quoteMint,
    });
    const left = await getPosition(position);
    assert.ok(Number(left.unlockedLiquidity) < Number(held.unlockedLiquidity) * 0.51);
    assert.ok(Number(result.quotedAmountOut) > 970);
  });

  it('withdraws everything into one token and closes the position', async () => {
    await tokens.wallet.run('zap-out-damm-v2', {
      pool,
      position,
      outputMint: tokens.baseMint,
      close: true,
    });
    assert.equal(await getPosition(position), undefined);
  });
});
