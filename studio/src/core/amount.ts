import { invalidInput } from './errors';

/** Converts a decimal string such as "1.5" to base units without going through floating point. */
export function toBaseUnits(amount: string, decimals: number): bigint {
  const [whole = '0', fraction = ''] = amount.split('.');
  if (fraction.length > decimals) {
    throw invalidInput(`${amount} has more than the ${decimals} decimals of the token`);
  }
  return BigInt(whole + fraction.padEnd(decimals, '0'));
}

export function toUiAmount(amount: bigint, decimals: number): string {
  if (amount < 0n) {
    return `-${toUiAmount(-amount, decimals)}`;
  }
  const digits = amount.toString().padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole;
}

export const withSlippage = (amount: bigint, slippageBps: number) => ({
  min: (amount * BigInt(10_000 - slippageBps)) / 10_000n,
  max: (amount * BigInt(10_000 + slippageBps)) / 10_000n,
});
