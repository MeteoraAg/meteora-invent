import type { RootEscrowLock, RootEscrowTree } from '@meteora-ag/met-lock-sdk';
import type { Address } from '@solana/kit';
import { readFileSync, writeFileSync } from 'node:fs';
import { extname } from 'node:path';
import { z } from 'zod';
import { invalidInput } from '../../core/errors';
import { address, amount } from '../../core/schema';

const recipientRows = z
  .array(
    z.strictObject({
      recipient: address('Wallet that can claim the tokens'),
      amount: amount('Total amount to lock'),
      cliffAmount: amount('Part of the amount that unlocks at the cliff').prefault('0'),
    })
  )
  .min(1);

/** Reads a JSON array, or a CSV file whose first line names the columns. */
export function readRecipients(path: string) {
  const text = readText(path);
  const rows =
    extname(path).toLowerCase() === '.csv' ? parseCsv(path, text) : parseJson(path, text);
  const result = recipientRows.safeParse(rows);
  if (!result.success) {
    const [issue] = result.error.issues;
    throw invalidInput(`${path}: entry ${issue!.path.join('.')}: ${issue!.message}`);
  }
  return result.data;
}

function parseCsv(path: string, text: string) {
  const [header = [], ...rows] = text
    .trim()
    .split(/\r?\n/)
    .map((line) => line.split(',').map((cell) => cell.trim()));
  return rows.map((cells, index) => {
    // A thousands separator would otherwise cut an amount short.
    if (cells.length !== header.length) {
      throw invalidInput(`${path}:${index + 2} does not have ${header.length} columns`);
    }
    return Object.fromEntries(header.map((column, i) => [column, cells[i] || undefined]));
  });
}

const units = z.string().regex(/^\d+$/).transform(BigInt);
const mode = z.number().int().min(0).max(3);

const proofsFile = z.strictObject({
  rootEscrow: address('Root escrow of the locks'),
  locks: z.array(
    z.strictObject({
      recipient: address('Wallet that can claim the tokens'),
      vestingStartTime: units,
      cliffTime: units,
      frequency: units,
      cliffUnlockAmount: units,
      amountPerPeriod: units,
      numberOfPeriod: units,
      updateRecipientMode: mode,
      cancelMode: mode,
      proof: z.array(z.hex().transform((hex) => Buffer.from(hex, 'hex'))),
    })
  ),
});

/** Amounts are in base units, so that the schedules hash to the same root when they are read back. */
export function writeProofs(
  path: string,
  rootEscrow: Address,
  locks: RootEscrowLock[],
  { proofs }: RootEscrowTree
) {
  const file = {
    rootEscrow,
    locks: locks.map((lock, i) => ({
      ...lock,
      proof: proofs[i]!.map((node) => Buffer.from(new Uint8Array(node)).toString('hex')),
    })),
  };
  const json = JSON.stringify(
    file,
    (_, value) => (typeof value === 'bigint' ? value.toString() : value),
    2
  );
  try {
    // The proofs of an earlier root escrow may be the only copy, so never overwrite a file.
    writeFileSync(path, `${json}\n`, { flag: 'wx' });
  } catch (error) {
    throw invalidInput(`Cannot write ${path}: ${(error as Error).message}. Pass another --output`);
  }
}

export function readProofs(path: string) {
  const result = proofsFile.safeParse(parseJson(path, readText(path)));
  if (!result.success) {
    throw invalidInput(`${path} is not a proofs file written by lock-create-root-escrow`);
  }
  return result.data;
}

function readText(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    throw invalidInput(`Cannot read the file ${path}`);
  }
}

function parseJson(path: string, text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw invalidInput(`${path} is not valid JSON: ${(error as Error).message}`);
  }
}
