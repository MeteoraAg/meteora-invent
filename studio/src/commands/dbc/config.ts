import {
  ActivationType,
  BaseFeeMode,
  calculateFeeSchedulerEndingBaseFeeBps,
  CollectFeeMode,
  derivePartnerMetadata,
  feeNumeratorToBps,
  getMigrationThresholdPrice,
  MigrationFeeOption,
  MigrationOption,
  TokenAuthorityOption,
  TokenType,
  type ConfigParameters,
  type PoolConfig,
} from '@meteora-ag/dynamic-bonding-curve-sdk';
import { generateKeyPairSigner } from '@solana/kit';
import { z } from 'zod';
import { toUiAmount } from '../../core/amount';
import { defineCommand } from '../../core/command';
import type { Context } from '../../core/context';
import { address } from '../../core/schema';
import { fetchDecimals, SOL_DECIMALS } from '../../core/token';
import { configFields, toConfigParameters, type ConfigInput } from './curve';
import { createClient, fetchConfig, priceOfSqrtPrice } from './shared';

const FIXED_MIGRATED_FEE_BPS = [25, 30, 100, 200, 400, 600];

const BASE_FEE_MODE_NAMES = {
  [BaseFeeMode.FeeSchedulerLinear]: 'linear',
  [BaseFeeMode.FeeSchedulerExponential]: 'exponential',
  [BaseFeeMode.RateLimiter]: 'rate-limiter',
};

const UPDATE_AUTHORITY_NAMES = {
  [TokenAuthorityOption.CreatorUpdateAuthority]: 'creator',
  [TokenAuthorityOption.Immutable]: 'immutable',
  [TokenAuthorityOption.PartnerUpdateAuthority]: 'partner',
  [TokenAuthorityOption.CreatorUpdateAndMintAuthority]: 'creator-with-mint',
  [TokenAuthorityOption.PartnerUpdateAndMintAuthority]: 'partner-with-mint',
};

/** The accounts and parameters of a new config, with the wallet paying for it. */
export async function prepareConfig(context: Context, input: ConfigInput) {
  const [wallet, config, [quoteDecimals]] = await Promise.all([
    context.wallet(),
    generateKeyPairSigner(),
    fetchDecimals(context, [input.quoteMint]),
  ]);
  const accounts = {
    config,
    quoteMint: input.quoteMint,
    feeClaimer: input.feeClaimer ?? wallet.address,
    leftoverReceiver: input.leftoverReceiver ?? wallet.address,
    payer: wallet,
  };
  const parameters = toConfigParameters(input, quoteDecimals, accounts);
  return { accounts, parameters, quoteDecimals };
}

export function describeCurve(parameters: ConfigParameters, quoteDecimals: number) {
  const { sqrtStartPrice, migrationQuoteThreshold, curve, tokenDecimal } = parameters;
  const migrationSqrtPrice = getMigrationThresholdPrice(
    migrationQuoteThreshold,
    sqrtStartPrice,
    curve
  );
  return {
    initialPrice: priceOfSqrtPrice(sqrtStartPrice, tokenDecimal, quoteDecimals),
    migrationPrice: priceOfSqrtPrice(migrationSqrtPrice, tokenDecimal, quoteDecimals),
    migrationQuoteThreshold: toUiAmount(migrationQuoteThreshold, quoteDecimals),
  };
}

function describeTradingFee({ poolFees }: PoolConfig) {
  const { cliffFeeNumerator, firstFactor, secondFactor, thirdFactor, baseFeeMode } =
    poolFees.baseFee;
  const startingFeeBps = feeNumeratorToBps(cliffFeeNumerator);
  if (baseFeeMode === BaseFeeMode.RateLimiter) {
    return { mode: 'rate-limiter', feeBps: startingFeeBps };
  }
  if (firstFactor === 0) {
    return { mode: 'fixed', feeBps: startingFeeBps };
  }
  return {
    mode: BASE_FEE_MODE_NAMES[baseFeeMode as BaseFeeMode],
    startingFeeBps,
    endingFeeBps: calculateFeeSchedulerEndingBaseFeeBps(
      Number(cliffFeeNumerator),
      firstFactor,
      Number(secondFactor),
      Number(thirdFactor),
      baseFeeMode
    ),
    periods: firstFactor,
    duration: firstFactor * Number(secondFactor),
  };
}

const createConfig = defineCommand({
  name: 'dbc-create-config',
  product: 'dbc',
  access: 'write',
  summary:
    'Create a pool config, which sets the curve, fees and migration of the pools opened on it',
  input: z.strictObject(configFields),
  async run(context, input) {
    const { accounts, parameters, quoteDecimals } = await prepareConfig(context, input);
    const { instructions } = await createClient(context).partner.createConfig2({
      ...parameters,
      ...accounts,
    });
    await context.send({ label: 'Create config', instructions });
    return {
      poolConfig: accounts.config.address,
      quoteMint: accounts.quoteMint,
      feeClaimer: accounts.feeClaimer,
      leftoverReceiver: accounts.leftoverReceiver,
      ...describeCurve(parameters, quoteDecimals),
    };
  },
});

const getConfig = defineCommand({
  name: 'dbc-get-config',
  product: 'dbc',
  access: 'read',
  summary: 'Show the curve, fees and migration settings of a pool config',
  input: z.strictObject({ poolConfig: address('DBC pool config address') }),
  async run(context, { poolConfig }) {
    const config = await fetchConfig(context, poolConfig);
    const [quoteDecimals] = await fetchDecimals(context, [config.quoteMint]);
    const decimals = config.tokenDecimal;
    const share = (
      percentage: number,
      permanentlyLockedPercentage: number,
      { vestingPercentage }: { vestingPercentage: number }
    ) => ({ percentage, permanentlyLockedPercentage, vestingPercentage });
    const vesting = config.lockedVestingConfig;
    return {
      poolConfig,
      quoteMint: config.quoteMint,
      feeClaimer: config.feeClaimer,
      leftoverReceiver: config.leftoverReceiver,
      token: {
        type: config.tokenType === TokenType.SPLToken ? 'spl' : 'token-2022',
        decimals,
        updateAuthority:
          UPDATE_AUTHORITY_NAMES[config.tokenUpdateAuthority as TokenAuthorityOption],
        totalSupply: config.fixedTokenSupplyFlag
          ? toUiAmount(config.preMigrationTokenSupply, decimals)
          : undefined,
      },
      initialPrice: priceOfSqrtPrice(config.sqrtStartPrice, decimals, quoteDecimals),
      migrationPrice: priceOfSqrtPrice(config.migrationSqrtPrice, decimals, quoteDecimals),
      migrationQuoteThreshold: toUiAmount(config.migrationQuoteThreshold, quoteDecimals),
      activationType: config.activationType === ActivationType.Slot ? 'slot' : 'timestamp',
      fees: {
        tradingFee: describeTradingFee(config),
        dynamicFee: config.poolFees.dynamicFee.initialized === 1,
        collectFeeIn: config.collectFeeMode === CollectFeeMode.QuoteToken ? 'quote' : 'output',
        creatorTradingFeePercentage: config.creatorTradingFeePercentage,
        poolCreationFee: toUiAmount(config.poolCreationFee, SOL_DECIMALS),
        minimumFeeOnFirstSwap: config.enableFirstSwapWithMinFee === 1,
      },
      migration: {
        to: config.migrationOption === MigrationOption.MET_DAMM_V2 ? 'damm-v2' : 'damm-v1',
        poolFeeBps:
          config.migrationFeeOption === MigrationFeeOption.Customizable
            ? config.migratedPoolFeeBps
            : FIXED_MIGRATED_FEE_BPS[config.migrationFeeOption],
        feePercentage: config.migrationFeePercentage,
        creatorFeePercentage: config.creatorMigrationFeePercentage,
      },
      liquidity: {
        partner: share(
          config.partnerLiquidityPercentage,
          config.partnerPermanentLockedLiquidityPercentage,
          config.partnerLiquidityVestingInfo
        ),
        creator: share(
          config.creatorLiquidityPercentage,
          config.creatorPermanentLockedLiquidityPercentage,
          config.creatorLiquidityVestingInfo
        ),
      },
      creatorVestingAmount: toUiAmount(
        vesting.cliffUnlockAmount + vesting.amountPerPeriod * vesting.numberOfPeriod,
        decimals
      ),
    };
  },
});

const createPartnerMetadata = defineCommand({
  name: 'dbc-create-partner-metadata',
  product: 'dbc',
  access: 'write',
  summary: 'Publish the name, website and logo of the wallet as a partner',
  input: z.strictObject({
    name: z.string().min(1).meta({ description: 'Partner name' }),
    website: z.url().meta({ description: 'Website URL' }),
    logo: z.url().meta({ description: 'Logo image URL' }),
  }),
  async run(context, input) {
    const wallet = await context.wallet();
    const { instructions } = await createClient(context).partner.createPartnerMetadata({
      ...input,
      feeClaimer: wallet,
      payer: wallet,
    });
    await context.send({ label: 'Create partner metadata', instructions });
    return { partnerMetadata: await derivePartnerMetadata(wallet.address), ...input };
  },
});

export const configCommands = [getConfig, createConfig, createPartnerMetadata];
