import {
  BaseFeeMode,
  calculateFeeSchedulerEndingBaseFeeBps,
  feeNumeratorToBps,
  getPriceFromSqrtPrice,
  type PoolConfig,
} from '@meteora-ag/dynamic-bonding-curve-sdk';
import { toNumber } from './amount';
import { formatAmount, formatPercent } from './format';
import type { LaunchConfig } from './market';

/** The terms of every token that launches with a config, as label and value. */
export function describeTerms(launch: LaunchConfig): [label: string, value: string][] {
  const { config, quoteDecimals, quoteSymbol } = launch;
  const supply = toNumber(config.preMigrationTokenSupply, config.tokenDecimal);
  const marketCap = (sqrtPrice: bigint) => {
    const price = getPriceFromSqrtPrice(sqrtPrice, config.tokenDecimal, quoteDecimals);
    return `${formatAmount(price.toNumber() * supply)} ${quoteSymbol}`;
  };
  return [
    ['Supply', formatAmount(supply)],
    ['Starting market cap', marketCap(config.sqrtStartPrice)],
    ['Graduation market cap', marketCap(config.migrationSqrtPrice)],
    [
      'Graduates after raising',
      `${formatAmount(toNumber(config.migrationQuoteThreshold, quoteDecimals))} ${quoteSymbol}`,
    ],
    ['Trading fee', describeFee(config)],
    ['Fee share of the creator', formatPercent(config.creatorTradingFeePercentage)],
    ['Liquidity after graduation', describeLiquidity(config)],
  ];
}

function describeFee({ poolFees }: PoolConfig): string {
  const { cliffFeeNumerator, firstFactor, secondFactor, thirdFactor, baseFeeMode } =
    poolFees.baseFee;
  const starting = feeNumeratorToBps(cliffFeeNumerator) / 100;
  const dynamic = poolFees.dynamicFee.initialized ? ', plus a dynamic fee' : '';
  if (baseFeeMode === BaseFeeMode.RateLimiter) {
    return `${formatPercent(starting)}${dynamic}`;
  }
  const ending =
    calculateFeeSchedulerEndingBaseFeeBps(
      Number(cliffFeeNumerator),
      firstFactor,
      Number(secondFactor),
      Number(thirdFactor),
      baseFeeMode
    ) / 100;
  const base =
    ending === starting
      ? formatPercent(starting)
      : `${formatPercent(starting)}, falling to ${formatPercent(ending)}`;
  return `${base}${dynamic}`;
}

/** Only the permanently locked share stays in the pool for good, the rest can be withdrawn. */
function describeLiquidity(config: PoolConfig): string {
  const locked =
    config.partnerPermanentLockedLiquidityPercentage +
    config.creatorPermanentLockedLiquidityPercentage;
  const vesting = [config.partnerLiquidityVestingInfo, config.creatorLiquidityVestingInfo].reduce(
    (total, info) => total + (info.isInitialized ? info.vestingPercentage : 0),
    0
  );
  const parts: [share: number, label: string][] = [
    [locked, 'locked for good'],
    [vesting, 'vesting'],
    [100 - locked - vesting, 'withdrawable'],
  ];
  return parts
    .filter(([share]) => share > 0)
    .map(([share, label]) => `${share}% ${label}`)
    .join(', ');
}
