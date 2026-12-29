import { address as toAddress, isAddress } from '@solana/kit';
import Decimal from 'decimal.js';
import { z } from 'zod';

const DECIMAL = /^\d+(\.\d+)?$/;

const decimal = (message: string) =>
  z
    .union([z.string(), z.number()])
    // String() writes a small number with an exponent.
    .transform((value) => (typeof value === 'number' ? new Decimal(value).toFixed() : value))
    .pipe(z.string().regex(DECIMAL, message));

export const address = (description: string) =>
  z
    .string()
    .refine(isAddress, 'must be a base58 Solana address')
    .transform((value) => toAddress(value))
    .meta({ description, format: 'address' });

/** An amount in token units, kept as a string so that it converts to base units exactly. */
export const amount = (description: string) =>
  decimal('must be an amount in token units, such as 1.5').meta({ description, format: 'amount' });

export const price = (description: string) =>
  decimal('must be a price, such as 0.0001').meta({ description, format: 'price' });

export const integer = (description: string, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) =>
  z.number().int().min(min).max(max).meta({ description });

export const bps = (description: string, { min = 0, max = 10_000 } = {}) =>
  integer(description, { min, max });

/** A slot or a unix timestamp in seconds, depending on the activation type of the pool. */
export const point = (description: string) =>
  z.number().int().nonnegative().transform(BigInt).meta({ description });

export const flag = (description: string) => z.boolean().prefault(false).meta({ description });

export const slippageBps = () => bps('Slippage tolerance in basis points').prefault(100);

export const activationType = () =>
  z
    .enum(['slot', 'timestamp'])
    .prefault('timestamp')
    .meta({ description: 'Unit of every activation point and duration of the pool' });
