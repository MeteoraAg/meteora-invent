/** Returns null when the text is not a positive amount with at most this many decimals. */
export function parseAmount(text: string, decimals: number): bigint | null {
  const match = /^(\d*)\.?(\d*)$/.exec(text.trim());
  const [, whole = '', fraction = ''] = match ?? [];
  if (!match || !(whole || fraction) || fraction.length > decimals) {
    return null;
  }
  return BigInt(whole + fraction.padEnd(decimals, '0')) || null;
}

export function toDecimalString(amount: bigint, decimals: number): string {
  const digits = amount.toString().padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole;
}

export const toNumber = (amount: bigint, decimals: number) =>
  Number(toDecimalString(amount, decimals));
