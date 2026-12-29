import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { generateKeyPairSigner, getBase58Decoder, writeKeyPairSigner } from '@solana/kit';
import { walletCommands } from '../../src/commands/wallet';
import type { Context } from '../../src/core/context';
import { loadKeypair } from '../../src/core/keypair';

const generate = walletCommands.find(({ name }) => name === 'generate-keypair')!;
const run = (keypairPath: string) =>
  generate.run({ settings: { keypairPath } } as Context, {}) as Promise<{ address: string }>;
const newPath = () => join(mkdtempSync(join(tmpdir(), 'studio-')), 'keys', 'keypair.json');

describe('generate-keypair', () => {
  beforeEach(() => delete process.env.PRIVATE_KEY);

  it('writes a new keypair that only the owner can read', async () => {
    const path = newPath();
    const { address } = await run(path);
    assert.equal((await loadKeypair(path)).address, address);
    assert.equal(statSync(path).mode & 0o777, 0o600);
  });

  it('keeps a file that exists', async () => {
    const path = newPath();
    await run(path);
    const written = readFileSync(path, 'utf8');
    await assert.rejects(run(path), /already exists/);
    assert.equal(readFileSync(path, 'utf8'), written);
  });

  it('imports PRIVATE_KEY, and writes nothing when it is not a key', async () => {
    const made = newPath();
    await writeKeyPairSigner(await generateKeyPairSigner(true), made);
    const bytes = Uint8Array.from(JSON.parse(readFileSync(made, 'utf8')));
    for (const secret of [getBase58Decoder().decode(bytes), readFileSync(made, 'utf8')]) {
      process.env.PRIVATE_KEY = secret;
      const path = newPath();
      await run(path);
      assert.equal(readFileSync(path, 'utf8'), readFileSync(made, 'utf8'));
    }

    // The public key half does not belong to the private key half.
    for (const secret of [
      '[1,2,3]',
      'not a key',
      JSON.stringify([...bytes.with(63, bytes[63]! ^ 1)]),
    ]) {
      process.env.PRIVATE_KEY = secret;
      const path = newPath();
      await assert.rejects(run(path), /PRIVATE_KEY is not/);
      assert.equal(existsSync(path), false);
    }
  });
});
