import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import {
  createKeyPairSignerFromBytes,
  getBase58Decoder,
  getBase58Encoder,
  type KeyPairSigner,
} from '@solana/kit';
import { invalidInput, notFound } from './errors';
import type { Settings } from './settings';

const signers = new Map<string, KeyPairSigner>();

/** Returns the wallet that signs: the file of --keypair, or else PRIVATE_KEY. */
export async function loadWallet({
  keypairPath,
  privateKey,
}: Pick<Settings, 'keypairPath' | 'privateKey'>): Promise<KeyPairSigner> {
  if (keypairPath) {
    return loadKeypair(keypairPath);
  }
  if (!privateKey) {
    throw notFound(
      'No wallet. Set PRIVATE_KEY in studio/.env, or run "pnpm studio generate-keypair" to create one'
    );
  }
  return toSigner(privateKey, 'PRIVATE_KEY is not a base58 or JSON secret key');
}

export async function loadKeypair(path: string): Promise<KeyPairSigner> {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw notFound(`No keypair file at ${path}`);
  }
  return toSigner(text, `${path} is not a Solana keypair file`);
}

/** Returns one signer per address: Kit refuses a transaction with two signers for the same address. */
async function toSigner(secret: string, invalidMessage: string): Promise<KeyPairSigner> {
  let signer: KeyPairSigner;
  try {
    const text = secret.trim();
    signer = await createKeyPairSignerFromBytes(
      text.startsWith('[') ? Uint8Array.from(JSON.parse(text)) : getBase58Encoder().encode(text)
    );
  } catch {
    throw invalidInput(invalidMessage);
  }
  const known = signers.get(signer.address);
  if (known) {
    return known;
  }
  signers.set(signer.address, signer);
  return signer;
}

/** Sets PRIVATE_KEY in an env file that has none. */
export async function savePrivateKey(envPath: string, { keyPair }: KeyPairSigner): Promise<void> {
  const text = existsSync(envPath) ? readFileSync(envPath, 'utf8') : '';
  // Reads the file, because PRIVATE_KEY in the environment hides the one in the file.
  if (parseEnv(text).PRIVATE_KEY) {
    throw invalidInput(
      `${envPath} already has a PRIVATE_KEY. Pass --keypair with a new path to create another wallet`
    );
  }

  const [{ d }, publicKey] = await Promise.all([
    crypto.subtle.exportKey('jwk', keyPair.privateKey),
    crypto.subtle.exportKey('raw', keyPair.publicKey),
  ]);
  const bytes = Buffer.concat([Buffer.from(d!, 'base64url'), Buffer.from(publicKey)]);
  const line = `PRIVATE_KEY=${getBase58Decoder().decode(bytes)}`;
  const empty = /^PRIVATE_KEY=[ \t]*(""|'')?[ \t]*$/m;
  const separator = text && !text.endsWith('\n') ? '\n' : '';
  writeFileSync(
    envPath,
    empty.test(text) ? text.replace(empty, line) : `${text}${separator}${line}\n`
  );
  chmodSync(envPath, 0o600);
}
