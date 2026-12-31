import { styleText } from 'node:util';
import Decimal from 'decimal.js';
import type { Command, Product } from './command';
import {
  GLOBAL_FLAGS,
  inputProperties,
  jsonTypes,
  toFlag,
  variants,
  type JsonSchema,
} from './input';

export function printJson(value: unknown): void {
  console.log(
    JSON.stringify(value, (_, item) => (typeof item === 'bigint' ? item.toString() : item), 2)
  );
}

export function printText(value: Record<string, unknown>): void {
  console.log(formatFields(value, '').join('\n'));
}

function formatFields(value: object, indent: string): string[] {
  const entries = Object.entries(value).filter(([, item]) => item !== undefined);
  const width = Math.max(
    ...entries.filter(([, item]) => isScalar(item)).map(([key]) => key.length)
  );
  return entries.flatMap(([key, item]) => {
    if (isScalar(item)) {
      return `${indent}${styleText('dim', key.padEnd(width))}  ${item}`;
    }
    const items = Array.isArray(item) ? item : [item];
    if (items.length === 0) {
      return `${indent}${styleText('dim', key.padEnd(width))}  none`;
    }
    if (items.every(isScalar)) {
      return `${indent}${styleText('dim', key.padEnd(width))}  ${items.join(', ')}`;
    }
    const blocks = items.map((entry) => formatFields(entry as object, `${indent}  `));
    return [
      `${indent}${styleText('bold', key)}`,
      ...blocks.flatMap((block, i) => (i ? ['', ...block] : block)),
    ];
  });
}

const isScalar = (value: unknown) =>
  typeof value !== 'object' || value === null || Decimal.isDecimal(value);

export function printCommands(commands: Command[]): void {
  const width = Math.max(...commands.map(({ name }) => name.length));
  const products = [...new Set(commands.map(({ product }) => product))];
  const sections = products.map((product) => {
    const rows = commands
      .filter((command) => command.product === product)
      .map(({ name, summary }) => `  ${name.padEnd(width)}  ${summary}`);
    return [styleText('bold', PRODUCT_NAMES[product]), ...rows].join('\n');
  });
  console.log(sections.join('\n\n'));
}

const PRODUCT_NAMES: Record<Product, string> = {
  wallet: 'Wallet and tokens',
  'dlmm-pro': 'DLMM Pro',
  dlmm: 'DLMM',
  'damm-v2': 'DAMM v2',
  dbc: 'Dynamic Bonding Curve',
  lock: 'Meteora Lock',
  zap: 'Zap',
};

export function printHelp(command: Command): void {
  const options = inputProperties(command).map(([name, schema]) => {
    const description =
      schema.description ?? variants(schema).find((v) => v.description)?.description;
    return [
      `--${toFlag(name)}${placeholder(schema)}`,
      `${description}${note(command, name, schema)}`,
    ] as const;
  });
  const globals = Object.entries(GLOBAL_FLAGS)
    .filter(([name]) => command.access === 'write' || !WRITE_FLAGS.has(name))
    .map(
      ([name, { type, description }]) =>
        [`--${name}${type === 'string' ? ' <value>' : ''}`, description] as const
    );
  const width = Math.max(...[...options, ...globals].map(([option]) => option.length));
  const rows = (entries: (readonly [string, string])[]) =>
    entries.map(([option, text]) => `  ${option.padEnd(width)}  ${text}`).join('\n');

  console.log(
    [
      `${styleText('bold', command.name)}: ${command.summary}`,
      ...(options.length ? [`${styleText('bold', 'Input')}\n${rows(options)}`] : []),
      `${styleText('bold', 'Options')}\n${rows(globals)}`,
    ].join('\n\n')
  );
}

function placeholder(schema: JsonSchema): string {
  if (jsonTypes(schema)[0] === 'boolean') {
    return '';
  }
  const values = variants(schema).flatMap((variant) => {
    const literal = variant.const === undefined ? undefined : [variant.const];
    return variant.enum ?? literal ?? variant.format ?? variant.type ?? 'json';
  });
  const names = values.map((value) => (value === 'object' || value === 'array' ? 'json' : value));
  return ` <${[...new Set(names)].join('|')}>`;
}

function note(command: Command, name: string, schema: JsonSchema): string {
  if (!command.input.shape[name]!.safeParse(undefined).success) {
    return ' (required)';
  }
  const { default: value } = schema;
  // An object only holds the defaults of its fields, which `schema` prints.
  const hidden = value === undefined || value === false || typeof value === 'object';
  return hidden ? '' : ` (default ${value})`;
}

const WRITE_FLAGS = new Set(['send', 'priority-fee', 'jito-tip']);
