import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { parseEnv } from 'node:util';
import { getBase58Decoder } from '@solana/kit';
import { walletCommands } from '../../src/commands/wallet';
import type { Context } from '../../src/core/context';
import { loadWallet } from '../../src/core/keypair';

const generate = walletCommands.find(({ name }) => name === 'generate-keypair')!;
const run = (settings: { envPath?: string; keypairPath?: string }) =>
  generate.run({ settings } as Context, {}) as Promise<{ address: string }>;
const newPath = (name: string) => join(mkdtempSync(join(tmpdir(), 'studio-')), name);
const isPrivate = (path: string) => (statSync(path).mode & 0o777) === 0o600;

describe('generate-keypair', () => {
  it('fills in PRIVATE_KEY and keeps the rest of the env file', async () => {
    for (const [before, after] of [
      [undefined, /^PRIVATE_KEY=\w+\n$/],
      [
        '# The wallet\nPRIVATE_KEY=\nRPC_URL=devnet\n',
        /^# The wallet\nPRIVATE_KEY=\w+\nRPC_URL=devnet\n$/,
      ],
      ['PRIVATE_KEY=""\nRPC_URL=devnet', /^PRIVATE_KEY=\w+\nRPC_URL=devnet$/],
      ['RPC_URL=devnet', /^RPC_URL=devnet\nPRIVATE_KEY=\w+\n$/],
    ] as const) {
      const envPath = newPath('.env');
      if (before !== undefined) {
        writeFileSync(envPath, before);
      }
      const { address } = await run({ envPath });
      const text = readFileSync(envPath, 'utf8');
      assert.match(text, after);
      assert.equal((await loadWallet({ privateKey: parseEnv(text).PRIVATE_KEY })).address, address);
      assert.ok(isPrivate(envPath));
    }
  });

  it('never replaces a key', async () => {
    const envPath = newPath('.env');
    const keypairPath = newPath('keypair.json');
    await run({ envPath });
    await run({ keypairPath });
    for (const [path, settings] of [
      [envPath, { envPath }],
      [keypairPath, { keypairPath }],
    ] as const) {
      const written = readFileSync(path, 'utf8');
      await assert.rejects(run(settings), /already/);
      assert.equal(readFileSync(path, 'utf8'), written);
    }
  });

  it('writes the file of --keypair instead of the env file', async () => {
    const envPath = newPath('.env');
    const keypairPath = newPath('keys/keypair.json');
    const { address } = await run({ envPath, keypairPath });
    assert.equal((await loadWallet({ keypairPath })).address, address);
    assert.ok(isPrivate(keypairPath));
    assert.equal(existsSync(envPath), false);
  });
});

describe('wallet', () => {
  it('reads PRIVATE_KEY as base58 or JSON, and --keypair before it', async () => {
    const [first, second] = [newPath('first.json'), newPath('second.json')];
    const { address } = await run({ keypairPath: first });
    const other = await run({ keypairPath: second });
    const json = readFileSync(first, 'utf8');
    const base58 = getBase58Decoder().decode(Uint8Array.from(JSON.parse(json)));

    for (const privateKey of [json, base58, ` ${base58}\n`]) {
      assert.equal((await loadWallet({ privateKey })).address, address);
    }
    const { address: used } = await loadWallet({ privateKey: base58, keypairPath: second });
    assert.equal(used, other.address);
  });

  it('refuses a missing or broken key without repeating it', async () => {
    const path = newPath('keypair.json');
    await run({ keypairPath: path });
    const bytes = Uint8Array.from(JSON.parse(readFileSync(path, 'utf8')));
    // The public key half does not belong to the private key half.
    const mismatch = JSON.stringify([...bytes.with(63, bytes[63]! ^ 1)]);

    for (const privateKey of ['[1,2,3]', 'not a key', mismatch]) {
      await assert.rejects(loadWallet({ privateKey }), {
        message: 'PRIVATE_KEY is not a base58 or JSON secret key',
      });
    }
    for (const privateKey of [undefined, '']) {
      await assert.rejects(loadWallet({ privateKey }), /No wallet/);
    }
  });
});
