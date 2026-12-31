import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { commands } from '../../src/commands';
import { inputProperties, parseInput, readConfig, variants } from '../../src/core/input';
import { printHelp } from '../../src/core/output';
import { NATIVE_MINT } from '../../src/core/token';

const products = [...new Set(commands.map(({ product }) => product))];

describe('commands', () => {
  it('have unique names that start with their product', () => {
    const names = commands.map(({ name }) => name);
    assert.equal(new Set(names).size, names.length);
    for (const { name, product } of commands) {
      assert.ok(product === 'wallet' || name.startsWith(`${product}-`), name);
    }
  });

  it('describe every input', () => {
    for (const command of commands) {
      for (const [field, schema] of inputProperties(command)) {
        assert.ok(
          [schema, ...variants(schema)].some(({ description }) => description),
          `${command.name} ${field}`
        );
      }
    }
  });

  it('print readable help', (t) => {
    const log = t.mock.method(console, 'log', () => {});
    commands.forEach(printHelp);
    for (const { arguments: args } of log.mock.calls) {
      assert.doesNotMatch(args[0], /\[object Object\]|undefined|json\|json/);
    }
  });
});

describe('config templates', () => {
  const directory = mkdtempSync(join(tmpdir(), 'studio-'));

  for (const product of products) {
    it(`${product}.jsonc has valid input for every command`, () => {
      const template = fileURLToPath(new URL(`../../config/${product}.jsonc`, import.meta.url));
      assert.ok(existsSync(template), `config/${product}.jsonc is missing`);
      const path = join(directory, `${product}.jsonc`);
      // Placeholders are not valid addresses, so that a template cannot run before it is filled in.
      writeFileSync(
        path,
        readFileSync(template, 'utf8').replace(/"<[^">]+>"/g, `"${NATIVE_MINT}"`)
      );
      for (const command of commands.filter((candidate) => candidate.product === product)) {
        if (inputProperties(command).length > 0) {
          parseInput(command, readConfig(path, command));
        }
      }
    });
  }
});
