import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { createTokens, range, type Tokens } from './setup';

describe('zap on DLMM Pro', () => {
  let tokens: Tokens;
  let pool: string;
  let position: string;

  const getPositions = async () =>
    (await tokens.wallet.run('dlmm-pro-get-positions', { pool })).result.positions;
  const getPosition = async (mint: string) =>
    (await getPositions()).find((item: { position: string }) => item.position === mint);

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
      ...range,
      amountX: '100000',
      amountY: '100000',
    });
  });

  it('opens a position from one token', async () => {
    const { result } = await tokens.wallet.run('zap-in-dlmm-pro', {
      pool,
      inputMint: tokens.quoteMint,
      amountIn: '1000',
      ...range,
    });
    position = result.position;
    assert.equal(result.route, 'pool');
    const { ranges } = await getPosition(position);
    const total = (side: 'amountX' | 'amountY') =>
      ranges.reduce((sum: number, item: Record<string, string>) => sum + Number(item[side]), 0);
    assert.ok(total('amountX') > 450);
    assert.ok(total('amountY') > 450);
  });

  it('opens a range below the current price from the other token', async () => {
    const { result } = await tokens.wallet.run('zap-in-dlmm-pro', {
      pool,
      inputMint: tokens.baseMint,
      amountIn: '100',
      minPrice: '0.92',
      maxPrice: '0.96',
      strategy: 'bid-ask',
      layout: 'vertical',
    });
    assert.equal(result.expectedX, '0');
    assert.ok(await getPosition(result.position));
  });

  it('withdraws a share into one token', async () => {
    const { result } = await tokens.wallet.run('zap-out-dlmm-pro', {
      pool,
      position,
      bps: 5000,
      outputMint: tokens.baseMint,
    });
    assert.ok(Number(result.quotedAmountOut) > 450);
  });

  it('withdraws everything into one token and closes the position', async () => {
    await tokens.wallet.run('zap-out-dlmm-pro', {
      pool,
      position,
      outputMint: tokens.quoteMint,
      close: true,
    });
    assert.equal(await getPosition(position), undefined);
  });
});
