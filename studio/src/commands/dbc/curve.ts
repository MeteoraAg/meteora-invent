import {
  ActivationType,
  BaseFeeMode,
  buildCurve,
  buildCurveWithCustomSqrtPrices,
  buildCurveWithLiquidityWeights,
  buildCurveWithMarketCap,
  buildCurveWithMidPrice,
  buildCurveWithTwoSegments,
  CollectFeeMode,
  DammV2BaseFeeMode,
  DammV2DynamicFeeMode,
  getSqrtPriceFromPrice,
  MAX_CREATOR_MIGRATION_FEE_PERCENTAGE,
  MAX_CURVE_POINT,
  MAX_FEE_BPS,
  MAX_MIGRATED_POOL_FEE_BPS,
  MAX_MIGRATION_FEE_PERCENTAGE,
  MIN_FEE_BPS,
  MIN_MIGRATED_POOL_FEE_BPS,
  MigratedCollectFeeMode,
  MigrationFeeOption,
  MigrationOption,
  TokenAuthorityOption,
  TokenType,
  validateConfigParameters,
  type BuildCurveBaseParams,
  type ConfigParameters,
} from '@meteora-ag/dynamic-bonding-curve-sdk';
import type { Address } from '@solana/kit';
import { z } from 'zod';
import { invalidInput } from '../../core/errors';
import { activationType, address, amount, bps, integer, price } from '../../core/schema';
import { NATIVE_MINT } from '../../core/token';

const marketCaps = {
  initialMarketCap: amount('Market cap in quote tokens at the first price of the curve'),
  migrationMarketCap: amount('Market cap in quote tokens at which the pool migrates'),
};

const supplyOnMigration = z
  .number()
  .positive()
  .max(100)
  .meta({ description: 'Percentage of the total supply that goes into the DAMM v2 pool' });

const weight = z.number().positive();

const curve = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('supply-on-migration'),
    percentageSupplyOnMigration: supplyOnMigration,
    migrationQuoteThreshold: amount('Quote tokens the curve raises before the pool migrates'),
  }),
  z.strictObject({ type: z.literal('market-cap'), ...marketCaps }),
  z.strictObject({
    type: z.literal('two-segments'),
    ...marketCaps,
    percentageSupplyOnMigration: supplyOnMigration,
  }),
  z.strictObject({
    type: z.literal('mid-price'),
    ...marketCaps,
    midPrice: price('Price in quote tokens where the first segment ends'),
    percentageSupplyOnMigration: supplyOnMigration,
  }),
  z.strictObject({
    type: z.literal('liquidity-weights'),
    ...marketCaps,
    liquidityWeights: z
      .array(weight)
      .length(MAX_CURVE_POINT)
      .meta({ description: 'Relative liquidity of the 16 segments, lowest price first' }),
  }),
  z.strictObject({
    type: z.literal('custom-prices'),
    prices: z
      .array(price('Quote tokens per base token'))
      .min(2)
      .max(MAX_CURVE_POINT + 1)
      .meta({
        description: 'Rising prices that bound the segments, from the first price to migration',
      }),
    liquidityWeights: z
      .array(weight)
      .optional()
      .meta({ description: 'Relative liquidity of each segment. Equal when left out' }),
  }),
]);

const scheduleFields = {
  startingFeeBps: bps('Fee at the start of the schedule', { min: MIN_FEE_BPS, max: MAX_FEE_BPS }),
  endingFeeBps: bps('Fee at the end of the schedule', { min: MIN_FEE_BPS, max: MAX_FEE_BPS }),
  periods: integer('Number of steps the fee falls in', { min: 1 }),
  duration: integer('Slots or seconds from the activation point to the ending fee', { min: 1 }),
};

const tradingFee = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('fixed'),
    feeBps: bps('Fee of every swap', { min: MIN_FEE_BPS, max: MAX_FEE_BPS }),
  }),
  z.strictObject({ mode: z.enum(['linear', 'exponential']), ...scheduleFields }),
]);

const fees = z.strictObject({
  tradingFee: tradingFee
    .prefault({ mode: 'fixed', feeBps: 100 })
    .meta({ description: 'Fee of swaps on the bonding curve' }),
  dynamicFee: z
    .boolean()
    .prefault(true)
    .meta({ description: 'Add a fee that rises with volatility, up to 20% of the trading fee' }),
  collectFeeIn: z.enum(['quote', 'output']).prefault('quote').meta({
    description: 'Token of the fee: always the quote token, or the output of each swap',
  }),
  creatorTradingFeePercentage: integer(
    'Share of the trading fee and surplus that goes to the pool creator. The partner gets the rest',
    { max: 100 }
  ).prefault(50),
  poolCreationFee: amount(
    'SOL a creator pays to open a pool: 0, or 0.001 to 100. The partner claims 90% of it'
  ).prefault('0'),
  minimumFeeOnFirstSwap: z.boolean().prefault(false).meta({
    description: 'Charge the ending fee on a first buy made in the transaction that opens the pool',
  }),
});

const marketCapSchedule = z.strictObject({
  mode: z.enum(['linear', 'exponential']).meta({ description: 'Shape of the fee decline' }),
  endingFeeBps: bps('Fee once the price has risen by the multiple', {
    min: MIN_MIGRATED_POOL_FEE_BPS,
    max: MAX_MIGRATED_POOL_FEE_BPS,
  }),
  periods: integer('Number of price steps the fee falls in', { min: 1 }),
  priceMultiple: z
    .number()
    .gt(1)
    .meta({ description: 'Multiple of the migration price at which the ending fee applies' }),
  expiration: integer('Seconds after which the ending fee applies at any price', { min: 1 }),
});

const migratedPoolFee = z.strictObject({
  feeBps: bps('Swap fee of the DAMM v2 pool', {
    min: MIN_MIGRATED_POOL_FEE_BPS,
    max: MAX_MIGRATED_POOL_FEE_BPS,
  }).prefault(100),
  collectFeeIn: z.enum(['quote', 'output', 'compounding']).prefault('quote').meta({
    description: 'Token of the fee, or compounding to add part of it back to the liquidity',
  }),
  compoundingFeeBps: bps('Share of the fee added to the liquidity, with compounding').optional(),
  dynamicFee: z.boolean().prefault(true).meta({
    description: 'Add a fee that rises with volatility',
  }),
  marketCapSchedule: marketCapSchedule
    .optional()
    .meta({ description: 'Lowers the fee from feeBps as the price rises' }),
});

const migration = z.strictObject({
  poolFee: migratedPoolFee.prefault({}).meta({ description: 'Fee of the DAMM v2 pool' }),
  feePercentage: integer('Percentage of the raised quote tokens kept as a migration fee', {
    max: MAX_MIGRATION_FEE_PERCENTAGE,
  }).prefault(0),
  creatorFeePercentage: integer('Share of the migration fee that goes to the pool creator', {
    max: MAX_CREATOR_MIGRATION_FEE_PERCENTAGE,
  }).prefault(0),
});

const vestingSchedule = z.strictObject({
  percentage: integer('Percentage of all migrated liquidity that vests', { min: 1, max: 100 }),
  bpsPerPeriod: bps('Share of the vesting liquidity released each period'),
  periods: integer('Number of release periods', { min: 1 }),
  cliffDuration: integer('Seconds after migration before the first release'),
  duration: integer('Seconds over which the periods run, after the cliff', { min: 1 }),
});

const liquidityShare = z.strictObject({
  percentage: integer('Percentage of the liquidity that can be withdrawn at once', {
    max: 100,
  }).prefault(0),
  permanentlyLockedPercentage: integer('Percentage locked forever. It still earns fees', {
    max: 100,
  }).prefault(0),
  vesting: vestingSchedule.optional().meta({
    description: 'Liquidity that unlocks over time. What the periods leave unlocks at the cliff',
  }),
});

const liquidity = z.strictObject({
  partner: liquidityShare.prefault({}).meta({ description: 'Liquidity of the partner' }),
  creator: liquidityShare.prefault({}).meta({ description: 'Liquidity of the pool creator' }),
});

const token = z.strictObject({
  type: z
    .enum(['spl', 'token-2022'])
    .prefault('spl')
    .meta({ description: 'Token program of the mint that each pool creates' }),
  decimals: z.literal([6, 7, 8, 9]).prefault(6).meta({ description: 'Decimals of the token' }),
  totalSupply: amount('Total supply of the token').prefault('1000000000'),
  updateAuthority: z
    .enum(['immutable', 'creator', 'partner'])
    .prefault('immutable')
    .meta({ description: 'Who can edit the token metadata' }),
  leftover: amount(
    'Tokens kept out of the curve for the leftover receiver to withdraw after migration'
  ).prefault('0'),
});

const creatorVesting = z.strictObject({
  amount: amount('Tokens locked for the pool creator, taken from the total supply'),
  cliffAmount: amount('Tokens of that amount released at the cliff').prefault('0'),
  periods: integer('Number of release periods', { min: 1 }),
  duration: integer('Seconds over which the periods run, after the cliff', { min: 1 }),
  cliffDuration: integer('Seconds after migration before the cliff').prefault(0),
});

export const configFields = {
  quoteMint: address('Mint of the token buyers pay with').prefault(NATIVE_MINT),
  feeClaimer: address('Partner that claims the fees. Defaults to the wallet').optional(),
  leftoverReceiver: address('Receives the leftover tokens. Defaults to the wallet').optional(),
  curve: curve.meta({ description: 'Shape of the bonding curve' }),
  token: token.prefault({}).meta({ description: 'The token that each pool creates' }),
  fees: fees.prefault({}).meta({ description: 'Fees on the bonding curve and who gets them' }),
  migration: migration.prefault({}).meta({ description: 'Migration to DAMM v2' }),
  liquidity: liquidity
    .prefault({
      partner: { permanentlyLockedPercentage: 50 },
      creator: { permanentlyLockedPercentage: 50 },
    })
    .meta({
      description:
        'Split of the DAMM v2 liquidity. All percentages add up to 100, and at least 10% stays locked for a day',
    }),
  creatorVesting: creatorVesting
    .optional()
    .meta({ description: 'Token allocation of the pool creator, released after migration' }),
  activationType: activationType(),
};

export type ConfigInput = z.output<z.ZodObject<typeof configFields>>;

const BASE_FEE_MODES = {
  fixed: BaseFeeMode.FeeSchedulerLinear,
  linear: BaseFeeMode.FeeSchedulerLinear,
  exponential: BaseFeeMode.FeeSchedulerExponential,
} as const;

const COLLECT_FEE_MODES = {
  quote: CollectFeeMode.QuoteToken,
  output: CollectFeeMode.OutputToken,
};

const UPDATE_AUTHORITIES = {
  immutable: TokenAuthorityOption.Immutable,
  creator: TokenAuthorityOption.CreatorUpdateAuthority,
  partner: TokenAuthorityOption.PartnerUpdateAuthority,
};

const MIGRATED_COLLECT_FEE_MODES = {
  quote: MigratedCollectFeeMode.QuoteToken,
  output: MigratedCollectFeeMode.OutputToken,
  compounding: MigratedCollectFeeMode.Compounding,
};

const MARKET_CAP_FEE_MODES = {
  linear: DammV2BaseFeeMode.FeeMarketCapSchedulerLinear,
  exponential: DammV2BaseFeeMode.FeeMarketCapSchedulerExponential,
};

function toBaseFeeParams(fee: ConfigInput['fees']['tradingFee']) {
  const schedule =
    fee.mode === 'fixed'
      ? {
          startingFeeBps: fee.feeBps,
          endingFeeBps: fee.feeBps,
          numberOfPeriod: 0,
          totalDuration: 0,
        }
      : {
          startingFeeBps: fee.startingFeeBps,
          endingFeeBps: fee.endingFeeBps,
          numberOfPeriod: fee.periods,
          totalDuration: fee.duration,
        };
  return { baseFeeMode: BASE_FEE_MODES[fee.mode], feeSchedulerParam: schedule };
}

function toMigratedPoolFee(fee: ConfigInput['migration']['poolFee']) {
  const { marketCapSchedule: schedule } = fee;
  return {
    poolFeeBps: fee.feeBps,
    collectFeeMode: MIGRATED_COLLECT_FEE_MODES[fee.collectFeeIn],
    compoundingFeeBps: fee.compoundingFeeBps,
    dynamicFee: fee.dynamicFee ? DammV2DynamicFeeMode.Enabled : DammV2DynamicFeeMode.Disabled,
    ...(schedule && {
      baseFeeMode: MARKET_CAP_FEE_MODES[schedule.mode],
      marketCapFeeSchedulerParams: {
        endingBaseFeeBps: schedule.endingFeeBps,
        numberOfPeriod: schedule.periods,
        priceMultiple: schedule.priceMultiple,
        schedulerExpirationDuration: schedule.expiration,
      },
    }),
  };
}

function toVestingInfo(vesting: ConfigInput['liquidity']['partner']['vesting']) {
  return (
    vesting && {
      vestingPercentage: vesting.percentage,
      bpsPerPeriod: vesting.bpsPerPeriod,
      numberOfPeriods: vesting.periods,
      cliffDurationFromMigrationTime: vesting.cliffDuration,
      totalDuration: vesting.duration,
    }
  );
}

// The curve builders take token amounts and market caps as numbers.
function toBuildParams(input: ConfigInput, quoteDecimals: number): BuildCurveBaseParams {
  const { token, fees, migration, liquidity, creatorVesting: vesting } = input;
  return {
    token: {
      tokenType: token.type === 'spl' ? TokenType.SPLToken : TokenType.Token2022,
      tokenBaseDecimal: token.decimals,
      tokenQuoteDecimal: quoteDecimals,
      tokenAuthorityOption: UPDATE_AUTHORITIES[token.updateAuthority],
      totalTokenSupply: Number(token.totalSupply),
      leftover: Number(token.leftover),
    },
    fee: {
      baseFeeParams: toBaseFeeParams(fees.tradingFee),
      dynamicFeeEnabled: fees.dynamicFee,
      collectFeeMode: COLLECT_FEE_MODES[fees.collectFeeIn],
      creatorTradingFeePercentage: fees.creatorTradingFeePercentage,
      poolCreationFee: Number(fees.poolCreationFee),
      enableFirstSwapWithMinFee: fees.minimumFeeOnFirstSwap,
    },
    migration: {
      migrationOption: MigrationOption.MET_DAMM_V2,
      migrationFeeOption: MigrationFeeOption.Customizable,
      migrationFee: {
        feePercentage: migration.feePercentage,
        creatorFeePercentage: migration.creatorFeePercentage,
      },
      migratedPoolFee: toMigratedPoolFee(migration.poolFee),
    },
    liquidityDistribution: {
      partnerLiquidityPercentage: liquidity.partner.percentage,
      partnerPermanentLockedLiquidityPercentage: liquidity.partner.permanentlyLockedPercentage,
      partnerLiquidityVestingInfoParams: toVestingInfo(liquidity.partner.vesting),
      creatorLiquidityPercentage: liquidity.creator.percentage,
      creatorPermanentLockedLiquidityPercentage: liquidity.creator.permanentlyLockedPercentage,
      creatorLiquidityVestingInfoParams: toVestingInfo(liquidity.creator.vesting),
    },
    lockedVesting: {
      totalLockedVestingAmount: Number(vesting?.amount ?? 0),
      cliffUnlockAmount: Number(vesting?.cliffAmount ?? 0),
      numberOfVestingPeriod: vesting?.periods ?? 0,
      totalVestingDuration: vesting?.duration ?? 0,
      cliffDurationFromMigrationTime: vesting?.cliffDuration ?? 0,
    },
    activationType:
      input.activationType === 'slot' ? ActivationType.Slot : ActivationType.Timestamp,
  };
}

function buildParameters(input: ConfigInput, quoteDecimals: number): ConfigParameters {
  const params = toBuildParams(input, quoteDecimals);
  const { curve } = input;
  if (curve.type === 'custom-prices') {
    return buildCurveWithCustomSqrtPrices({
      ...params,
      sqrtPrices: curve.prices.map((value) =>
        getSqrtPriceFromPrice(value, params.token.tokenBaseDecimal, quoteDecimals)
      ),
      liquidityWeights: curve.liquidityWeights,
    });
  }
  if (curve.type === 'supply-on-migration') {
    return buildCurve({
      ...params,
      percentageSupplyOnMigration: curve.percentageSupplyOnMigration,
      migrationQuoteThreshold: Number(curve.migrationQuoteThreshold),
    });
  }
  const caps = {
    ...params,
    initialMarketCap: Number(curve.initialMarketCap),
    migrationMarketCap: Number(curve.migrationMarketCap),
  };
  switch (curve.type) {
    case 'market-cap':
      return buildCurveWithMarketCap(caps);
    case 'two-segments':
      return buildCurveWithTwoSegments({
        ...caps,
        percentageSupplyOnMigration: curve.percentageSupplyOnMigration,
      });
    case 'mid-price':
      return buildCurveWithMidPrice({
        ...caps,
        midPrice: Number(curve.midPrice),
        percentageSupplyOnMigration: curve.percentageSupplyOnMigration,
      });
    case 'liquidity-weights':
      return buildCurveWithLiquidityWeights({
        ...caps,
        liquidityWeights: curve.liquidityWeights,
      });
  }
}

/** Builds the curve and runs the SDK checks on it, so that a config that cannot exist says why. */
export function toConfigParameters(
  input: ConfigInput,
  quoteDecimals: number,
  { feeClaimer, leftoverReceiver }: { feeClaimer: Address; leftoverReceiver: Address }
): ConfigParameters {
  try {
    const parameters = buildParameters(input, quoteDecimals);
    validateConfigParameters({ ...parameters, leftoverReceiver }, { feeClaimer });
    return parameters;
  } catch (error) {
    throw invalidInput(`The SDK rejects this config: ${(error as Error).message}`);
  }
}
