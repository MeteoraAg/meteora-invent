import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { createWallet, type Wallet } from '../harness';
import { curve, getBalances, getPool, receivedSol, SOL, URI } from './setup';

describe('dbc launch', () => {
  let partner: Wallet;
  let creator: Wallet;
  let poolConfig: string;
  let pool: string;

  before(async () => {
    [partner, creator] = await Promise.all([createWallet(), createWallet()]);
  });

  it('creates a config for another partner', async () => {
    const { result } = await creator.run('dbc-create-config', {
      feeClaimer: partner.address,
      curve,
      token: { leftover: '1000000' },
      fees: { creatorTradingFeePercentage: 40, poolCreationFee: '0.1' },
      migration: { feePercentage: 10, creatorFeePercentage: 25 },
      liquidity: {
        partner: {
          percentage: 20,
          permanentlyLockedPercentage: 10,
          vesting: {
            percentage: 20,
            bpsPerPeriod: 1000,
            periods: 10,
            cliffDuration: 0,
            duration: 86400,
          },
        },
        creator: { percentage: 40, permanentlyLockedPercentage: 10 },
      },
      creatorVesting: { amount: '10000000', periods: 10, duration: 86400 },
    });
    poolConfig = result.poolConfig;
    assert.equal(result.migrationQuoteThreshold, '5');

    const { result: config } = await creator.run('dbc-get-config', { poolConfig });
    assert.equal(config.feeClaimer, partner.address);
    assert.deepEqual(config.fees.tradingFee, { mode: 'fixed', feeBps: 100 });
    assert.equal(config.fees.poolCreationFee, '0.1');
    assert.equal(config.migration.poolFeeBps, 100);
    assert.equal(config.liquidity.partner.vestingPercentage, 20);
    assert.equal(config.creatorVestingAmount, '10000000');
  });

  it('launches a token with a first buy', async () => {
    const { result } = await creator.run('dbc-create-pool', {
      poolConfig,
      name: 'Launch',
      symbol: 'LAUNCH',
      uri: URI,
      buyAmount: '1',
    });
    pool = result.pool;
    assert.ok(Number(result.quotedAmountOut) > 0);

    const state = await getPool(creator, pool);
    assert.equal(state.migrated, false);
    assert.ok(state.progressPercentage > 0 && state.progressPercentage < 100);
    const { result: found } = await creator.run('dbc-get-pool', { baseMint: result.baseMint });
    assert.equal(found.pool, pool);
  });

  it('refuses to migrate an unfinished curve', async () => {
    await assert.rejects(creator.run('dbc-migrate-to-damm-v2', { pool }), /The curve has raised/);
  });

  it('completes the curve with a buy that pays only what is left', async () => {
    const { result } = await creator.run('dbc-swap', {
      pool,
      inputMint: SOL,
      amountIn: '50',
    });
    assert.ok(Number(result.amountIn) < 5);
    assert.equal((await getPool(creator, pool)).progressPercentage, 100);
  });

  it('migrates to DAMM v2', async () => {
    const { result } = await creator.run('dbc-migrate-to-damm-v2', { pool });
    const state = await getPool(creator, pool);
    assert.equal(state.migrated, true);
    assert.equal(state.migratedPool, result.dammV2Pool);
  });

  it('pays the trading fees of each side to its own wallet only', async () => {
    await assert.rejects(
      creator.run('dbc-claim-trading-fee', { pool, as: 'partner' }),
      /The partner of this pool is/
    );
    const before = await getPool(creator, pool);
    const claimed = await Promise.all([
      partner.run('dbc-claim-trading-fee', { pool, as: 'partner' }),
      creator.run('dbc-claim-trading-fee', { pool, as: 'creator' }),
    ]);
    assert.equal(claimed[0].result.quote, before.unclaimedPartnerFees.quote);
    assert.equal(claimed[1].result.quote, before.unclaimedCreatorFees.quote);
    assert.ok(Number(claimed[0].result.quote) > 0);
    const after = await getPool(creator, pool);
    assert.equal(after.unclaimedPartnerFees.quote, '0');
    assert.equal(after.unclaimedCreatorFees.quote, '0');
  });

  it('splits the migration fee', async () => {
    for (const [wallet, as, fee] of [
      [partner, 'partner', 0.375],
      [creator, 'creator', 0.125],
    ] as const) {
      const received = await receivedSol(wallet, async () => {
        const { result } = await wallet.run('dbc-withdraw-migration-fee', { pool, as });
        assert.equal(Number(result.quote), fee);
      });
      assert.equal(received, fee);
    }
  });

  it('withdraws the surplus of both sides', async () => {
    // A partial fill completes the curve at the threshold, so there is next to nothing above it.
    for (const [wallet, as] of [
      [partner, 'partner'],
      [creator, 'creator'],
    ] as const) {
      const { result } = await wallet.run('dbc-withdraw-surplus', { pool, as });
      assert.ok(Number(result.quote) < 0.000001);
    }
  });

  it('pays the pool creation fee to the partner', async () => {
    const received = await receivedSol(partner, async () => {
      const { result } = await partner.run('dbc-claim-pool-creation-fee', { pool });
      assert.equal(result.sol, '0.09');
    });
    assert.equal(received, 0.09);
  });

  it('sends the leftover tokens to their receiver', async () => {
    const { baseMint } = await getPool(creator, pool);
    const held = async () => {
      const { tokens } = await getBalances(creator);
      return Number(tokens.find(({ mint }: { mint: string }) => mint === baseMint).amount);
    };
    const before = await held();
    const { result } = await partner.run('dbc-withdraw-leftover', { pool });
    assert.equal(result.leftoverReceiver, creator.address);
    assert.ok(Number(result.amount) >= 1_000_000);
    assert.ok(Math.abs((await held()) - before - Number(result.amount)) < 0.01);
  });
});
