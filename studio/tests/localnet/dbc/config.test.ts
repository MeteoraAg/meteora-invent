import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { createToken, createWallet, type Wallet } from '../harness';
import { curve, SOL, URI } from './setup';

const marketCaps = { initialMarketCap: '30', migrationMarketCap: '500' };

const curves = [
  { type: 'market-cap', ...marketCaps },
  { type: 'two-segments', ...marketCaps, percentageSupplyOnMigration: 20 },
  { type: 'mid-price', ...marketCaps, midPrice: '0.0000001', percentageSupplyOnMigration: 20 },
  { type: 'liquidity-weights', ...marketCaps, liquidityWeights: Array(16).fill(1) },
  { type: 'custom-prices', prices: ['0.00000003', '0.0000001', '0.0000005'] },
];

describe('dbc configs', () => {
  let wallet: Wallet;

  before(async () => {
    wallet = await createWallet();
  });

  for (const shape of curves) {
    it(`builds a ${shape.type} curve`, async () => {
      const { result } = await wallet.run('dbc-create-config', {
        curve: shape,
        token: { leftover: '1000' },
      });
      assert.ok(Number(result.migrationPrice) > Number(result.initialPrice));
      const { result: config } = await wallet.run('dbc-get-config', {
        poolConfig: result.poolConfig,
      });
      assert.equal(config.initialPrice, result.initialPrice);
    });
  }

  it('launches a Token 2022 mint with a fee schedule and a minimum fee on the first buy', async () => {
    const quoteMint = await createToken(wallet, 'QUOTE');
    const tradingFee = {
      mode: 'exponential',
      startingFeeBps: 5000,
      endingFeeBps: 100,
      periods: 60,
      duration: 600,
    };
    const { result } = await wallet.run('dbc-create-config', {
      quoteMint,
      curve: { ...curve, migrationQuoteThreshold: '10000' },
      token: { type: 'token-2022', decimals: 9, updateAuthority: 'creator' },
      fees: { tradingFee, collectFeeIn: 'output', minimumFeeOnFirstSwap: true },
      migration: {
        poolFee: {
          feeBps: 400,
          collectFeeIn: 'compounding',
          compoundingFeeBps: 5000,
          dynamicFee: false,
          marketCapSchedule: {
            mode: 'linear',
            endingFeeBps: 100,
            periods: 10,
            priceMultiple: 10,
            expiration: 86400,
          },
        },
      },
      activationType: 'slot',
    });
    const { result: config } = await wallet.run('dbc-get-config', {
      poolConfig: result.poolConfig,
    });
    assert.equal(config.quoteMint, quoteMint);
    assert.equal(config.token.type, 'token-2022');
    assert.equal(config.token.updateAuthority, 'creator');
    assert.equal(config.fees.tradingFee.mode, 'exponential');
    assert.equal(config.fees.tradingFee.startingFeeBps, 5000);
    assert.equal(config.migration.poolFeeBps, 400);
    assert.equal(config.activationType, 'slot');

    const { result: launched } = await wallet.run('dbc-create-pool', {
      poolConfig: result.poolConfig,
      name: 'Twenty',
      symbol: 'TWENTY',
      uri: URI,
      buyAmount: '100',
    });
    const { result: balances } = await wallet.run('get-balances');
    const held = balances.tokens.find(({ mint }: { mint: string }) => mint === launched.baseMint);
    // A slot schedule at its ending fee, so the buy receives exactly what was quoted.
    assert.equal(held.amount, launched.quotedAmountOut);
  });

  it('says why the SDK rejects a config', async () => {
    await assert.rejects(
      wallet.run('dbc-create-config', {
        quoteMint: SOL,
        curve,
        liquidity: { partner: { permanentlyLockedPercentage: 50 } },
      }),
      /The SDK rejects this config: Sum of LP percentages must equal 100/
    );
  });
});
