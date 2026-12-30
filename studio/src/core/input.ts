import { readFileSync } from 'node:fs';
import { parseArgs, type ParseArgsConfig } from 'node:util';
import { parse as parseJsonc, printParseErrorCode, type ParseError } from 'jsonc-parser';
import { z } from 'zod';
import type { Command } from './command';
import { invalidInput } from './errors';

export type JsonSchema = z.core.JSONSchema.BaseSchema;

export const GLOBAL_FLAGS = {
  send: {
    type: 'boolean',
    description: 'Send the transactions. Without it they are only simulated',
  },
  rpc: { type: 'string', description: 'RPC URL, or mainnet, devnet or localnet' },
  keypair: { type: 'string', description: 'Keypair file of the wallet, instead of PRIVATE_KEY' },
  wallet: { type: 'string', description: 'Address to read or simulate for, without its key' },
  config: {
    type: 'string',
    description: 'JSONC file with the input, under the name of the command',
  },
  'priority-fee': { type: 'string', description: 'Priority fee of each transaction in lamports' },
  'jito-tip': {
    type: 'string',
    description:
      'Send the transactions as one Jito bundle with this tip in lamports (mainnet only)',
  },
  json: { type: 'boolean', description: 'Print the result as JSON' },
  help: { type: 'boolean', description: 'Show the options of the command' },
} as const;

export type GlobalFlags = {
  [Name in keyof typeof GLOBAL_FLAGS]?: (typeof GLOBAL_FLAGS)[Name]['type'] extends 'boolean'
    ? boolean
    : string;
};

export const toFlag = (name: string) =>
  name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

export const inputSchema = (command: Command): JsonSchema =>
  z.toJSONSchema(command.input, { io: 'input' });

export function inputProperties(command: Command): [name: string, schema: JsonSchema][] {
  return Object.entries(inputSchema(command).properties ?? {}).map(([name, schema]) => [
    name,
    schema as JsonSchema,
  ]);
}

/** The schemas a value can match: a nullable field is a union of its schema and null. */
export const variants = (schema: JsonSchema): JsonSchema[] =>
  ((schema.anyOf ?? schema.oneOf) as JsonSchema[] | undefined)?.flatMap(variants) ?? [schema];

export const jsonTypes = (schema: JsonSchema): string[] =>
  variants(schema).flatMap(({ type }) => type ?? 'string');

export function parseFlags(command: Command, argv: string[]) {
  const properties = inputProperties(command);
  const options: ParseArgsConfig['options'] = { ...GLOBAL_FLAGS };
  for (const [name, schema] of properties) {
    options[toFlag(name)] = { type: jsonTypes(schema)[0] === 'boolean' ? 'boolean' : 'string' };
  }

  let values: Record<string, unknown>;
  try {
    ({ values } = parseArgs({ args: argv, options, allowNegative: true }));
  } catch (error) {
    throw invalidInput((error as Error).message);
  }

  const input: Record<string, unknown> = {};
  for (const [name, schema] of properties) {
    const value = values[toFlag(name)];
    if (value !== undefined) {
      input[name] = typeof value === 'string' ? parseFlag(name, value, jsonTypes(schema)) : value;
    }
  }
  return { globals: values as GlobalFlags, input };
}

function parseFlag(name: string, value: string, types: string[]): unknown {
  if (value === 'null' && types.includes('null')) {
    return null;
  }
  if (types.includes('string')) {
    return value;
  }
  try {
    return JSON.parse(value);
  } catch {
    throw invalidInput(`--${toFlag(name)} expects ${types.join(' or ')}, received "${value}"`);
  }
}

export function readConfig(path: string, command: Command): Record<string, unknown> {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw invalidInput(`Cannot read the config file ${path}`);
  }
  const errors: ParseError[] = [];
  const config = parseJsonc(text, errors, { allowTrailingComma: true });
  const [error] = errors;
  if (error) {
    const line = text.slice(0, error.offset).split('\n').length;
    throw invalidInput(`${path}:${line}: ${printParseErrorCode(error.error)}`);
  }
  const block = config?.[command.name];
  if (!block) {
    throw invalidInput(`${path} has no "${command.name}" block`);
  }
  return block;
}

export function parseInput(command: Command, input: Record<string, unknown>) {
  const result = command.input.strict().safeParse(input);
  if (result.success) {
    return result.data;
  }
  const issues = result.error.issues.map(({ path, message }) => ({
    field: path.join('.'),
    message: message.endsWith('received undefined')
      ? 'is required'
      : message.replace('Invalid input: ', ''),
  }));
  const lines = issues.map(({ field, message }) => (field ? `${field}: ${message}` : message));
  throw invalidInput(`Invalid input for ${command.name}\n  ${lines.join('\n  ')}`, { issues });
}
