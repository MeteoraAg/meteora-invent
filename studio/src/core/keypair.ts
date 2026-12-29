import { readFileSync } from 'node:fs';
import { createKeyPairSignerFromBytes, type KeyPairSigner } from '@solana/kit';
import { invalidInput, notFound } from './errors';

const signers = new Map<string, KeyPairSigner>();

/** Returns one signer per address: Kit refuses a transaction with two signers for the same address. */
export async function loadKeypair(path: string): Promise<KeyPairSigner> {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw notFound(
      `No keypair at ${path}. Run "pnpm studio generate-keypair" or pass --keypair <path>`
    );
  }

  let signer: KeyPairSigner;
  try {
    signer = await createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(text)));
  } catch {
    throw invalidInput(`${path} is not a Solana keypair file`);
  }
  const known = signers.get(signer.address);
  if (known) {
    return known;
  }
  signers.set(signer.address, signer);
  return signer;
}
