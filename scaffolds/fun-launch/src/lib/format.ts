const SUBSCRIPT_DIGITS = '₀₁₂₃₄₅₆₇₈₉';
const EMPTY = '–';

const thousands = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

function compact(value: number): string {
  if (value >= 1_000) {
    return thousands.format(value);
  }
  return value.toLocaleString('en-US', { maximumFractionDigits: value < 10 ? 2 : 0 });
}

/** Writes a run of zeros after the decimal point as a subscript: 0.00006463 is 0.0₄6463. */
export function formatPrice(value: number | undefined): string {
  if (!value) {
    return EMPTY;
  }
  if (value >= 0.01) {
    return value.toLocaleString('en-US', {
      minimumSignificantDigits: 4,
      maximumSignificantDigits: 5,
    });
  }
  const [digits, exponent] = value.toExponential(3).split('e-');
  const zeros = String(Number(exponent) - 1);
  const subscript = [...zeros].map((digit) => SUBSCRIPT_DIGITS[Number(digit)]).join('');
  return `0.0${subscript}${digits!.replace('.', '')}`;
}

export const formatUsdPrice = (value: number | undefined) =>
  value ? `$${formatPrice(value)}` : EMPTY;

export const formatUsd = (value: number | undefined) =>
  value === undefined ? EMPTY : `$${compact(value)}`;

export const formatCount = (value: number | undefined) =>
  value === undefined ? EMPTY : compact(value);

export const formatAmount = (value: number) =>
  value >= 10_000 ? compact(value) : value.toLocaleString('en-US', { maximumSignificantDigits: 5 });

export function formatChange(percent: number | undefined): string {
  if (percent === undefined) {
    return EMPTY;
  }
  return `${percent.toLocaleString('en-US', {
    maximumFractionDigits: Math.abs(percent) >= 100 ? 0 : 1,
    signDisplay: 'exceptZero',
  })}%`;
}

export const formatPercent = (value: number) =>
  `${value.toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;

export const shortAddress = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;

const AGE_UNITS: [seconds: number, unit: string][] = [
  [86_400, 'd'],
  [3_600, 'h'],
  [60, 'm'],
];

export function formatAge(date: string, now: number): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(date)) / 1000));
  const [size, unit] = AGE_UNITS.find(([unitSeconds]) => seconds >= unitSeconds) ?? [1, 's'];
  return `${Math.floor(seconds / size)}${unit}`;
}
