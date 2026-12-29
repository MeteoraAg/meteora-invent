import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { createToken, createWallet, type Wallet } from '../harness';
import { range } from './setup';

const SOL = 'So11111111111111111111111111111111111111112';

describe('zap on pools against SOL', () => {
  let wallet: Wallet;

  before(async () => {
    wallet = await createWallet();
  });

  const createPool = async (product: string, input: object) => {
    const baseMint = await createToken(wallet, 'BASE');
    const { result } = await wallet.run(`${product}-create-pool`, {
      baseMint,
      initialPrice: '1',
      ...input,
    });
    return { pool: result.pool as string, baseMint };
  };

  /** Each zap out has to swap the SOL side or the token side of the withdrawal. */
  const zapInAndOut = async (product: string, pool: string, baseMint: string, input: object) => {
    const opened = await wallet.run(`zap-in-${product}`, {
      pool,
      inputMint: SOL,
      amountIn: '1',
      ...input,
    });
    const { position } = opened.result;
    const toToken = { pool, position, bps: 5000, outputMint: baseMint };
    const dryRun = await wallet.simulate(`zap-out-${product}`, toToken);
    assert.deepEqual(
      dryRun.transactions.map(({ status }) => status),
      ['simulated']
    );
    const first = await wallet.run(`zap-out-${product}`, toToken);
    assert.ok(Number(first.result.quotedAmountOut) > 0.4);
    const second = await wallet.run(`zap-out-${product}`, {
      pool,
      position,
      outputMint: SOL,
      close: true,
    });
    assert.ok(Number(second.result.quotedAmountOut) > 0.4);
  };

  it('zaps SOL in and out of DAMM v2', async () => {
    const { pool, baseMint } = await createPool('damm-v2', {
      baseAmount: '20',
      quoteAmount: '20',
      parameters: { baseFee: { mode: 'fixed', feeBps: 100 } },
    });
    await zapInAndOut('damm-v2', pool, baseMint, {});
  });

  it('zaps SOL in and out of DLMM', async () => {
    const { pool, baseMint } = await createPool('dlmm', {
      quoteMint: SOL,
      type: 'launch',
      binStep: 25,
      baseFeeBps: 100,
    });
    await wallet.run('dlmm-open-position', { pool, ...range, amountX: '20', amountY: '20' });
    await zapInAndOut('dlmm', pool, baseMint, range);
  });

  it('zaps SOL in and out of DLMM Pro', async () => {
    const { pool, baseMint } = await createPool('dlmm-pro', {
      quoteMint: SOL,
      type: 'launch',
      parameters: { tickSpacing: 10, baseFee: { mode: 'fixed', feeBps: 100 } },
    });
    await wallet.run('dlmm-pro-open-position', { pool, ...range, amountX: '20', amountY: '20' });
    await zapInAndOut('dlmm-pro', pool, baseMint, range);
  });
});
