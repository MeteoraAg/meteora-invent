import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  generateKeyPair,
  generateKeyPairSigner,
  getBase58Encoder,
  lamports,
  type Rpc,
  type RequestAirdropApi,
} from '@solana/kit';
import { TOKEN_2022_PROGRAM_ADDRESS } from '@solana-program/token-2022';
import { z } from 'zod';
import { toBaseUnits, toUiAmount } from '../core/amount';
import { defineCommand } from '../core/command';
import { invalidInput, StudioError } from '../core/errors';
import { loadKeypair } from '../core/keypair';
import { metadataFields, resolveMetadataUri } from '../core/metadata';
import { address, amount, integer } from '../core/schema';
import { getCreateTokenInstructions, SOL_DECIMALS, TOKEN_PROGRAM } from '../core/token';

const generateKeypair = defineCommand({
  name: 'generate-keypair',
  product: 'wallet',
  access: 'read',
  summary: 'Create the keypair file of the wallet, or import PRIVATE_KEY from studio/.env into it',
  input: z.strictObject({}),
  async run({ settings }) {
    const secret = process.env.PRIVATE_KEY;
    const bytes = secret ? decodeSecret(secret) : await generateSecret();
    try {
      writeFileSync(settings.keypairPath, JSON.stringify([...bytes]), { flag: 'wx', mode: 0o600 });
    } catch {
      throw invalidInput(
        `${settings.keypairPath} already exists. Move it away, or pass --keypair with a new path`
      );
    }
    const { address } = await loadKeypair(settings.keypairPath);
    return { address, keypair: settings.keypairPath };
  },
});

function decodeSecret(secret: string): Uint8Array {
  try {
    return secret.trim().startsWith('[')
      ? Uint8Array.from(JSON.parse(secret))
      : new Uint8Array(getBase58Encoder().encode(secret.trim()));
  } catch {
    throw invalidInput('PRIVATE_KEY is not a base58 or JSON secret key');
  }
}

async function generateSecret(): Promise<Uint8Array> {
  const { privateKey, publicKey } = await generateKeyPair(true);
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', privateKey));
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', publicKey));
  return Uint8Array.of(...pkcs8.slice(-32), ...raw);
}

const airdropSol = defineCommand({
  name: 'airdrop-sol',
  product: 'wallet',
  access: 'read',
  summary: 'Request SOL for the wallet from the faucet of devnet or a local validator',
  input: z.strictObject({ amount: amount('SOL to request').prefault('1') }),
  async run({ rpc, network, wallet }, input) {
    if (network === 'mainnet') {
      throw invalidInput('Mainnet has no faucet. Use --rpc devnet or --rpc localnet');
    }
    const { address } = await wallet();
    const faucet = rpc as unknown as Rpc<RequestAirdropApi>;
    const signature = await faucet
      .requestAirdrop(address, lamports(toBaseUnits(input.amount, SOL_DECIMALS)))
      .send()
      .catch((error: Error) => {
        throw new StudioError(
          'COMMAND_FAILED',
          `The faucet refused the airdrop: ${error.message}. Devnet limits requests, https://faucet.solana.com also gives SOL`
        );
      });
    return { address, amount: input.amount, signature };
  },
});

const getBalances = defineCommand({
  name: 'get-balances',
  product: 'wallet',
  access: 'read',
  summary: 'Show the SOL and token balances of the wallet',
  input: z.strictObject({}),
  async run({ rpc, wallet }) {
    const { address: owner } = await wallet();
    const [{ value: sol }, ...tokenAccounts] = await Promise.all([
      rpc.getBalance(owner).send(),
      ...[TOKEN_PROGRAM, TOKEN_2022_PROGRAM_ADDRESS].map((programId) =>
        rpc.getTokenAccountsByOwner(owner, { programId }, { encoding: 'jsonParsed' }).send()
      ),
    ]);
    const tokens = tokenAccounts
      .flatMap(({ value }) => value)
      .map(({ pubkey, account }) => {
        const { mint, tokenAmount } = account.data.parsed.info;
        return { mint, amount: tokenAmount.uiAmountString, tokenAccount: pubkey };
      })
      .filter(({ amount }) => amount !== '0');
    return { address: owner, sol: toUiAmount(sol, SOL_DECIMALS), tokens };
  },
});

const createToken = defineCommand({
  name: 'create-token',
  product: 'wallet',
  access: 'write',
  summary: 'Create an SPL token with metadata and mint its supply to the wallet',
  input: z.strictObject({
    ...metadataFields,
    supply: amount('Tokens to mint').prefault('1000000000'),
    decimals: integer('Decimals of the token', { max: 9 }).prefault(6),
    mintAuthority: address('Address that can mint more. The authority is revoked when null')
      .nullable()
      .prefault(null),
    freezeAuthority: address('Address that can freeze token accounts. Revoked when null')
      .nullable()
      .prefault(null),
    updateAuthority: address('Address that can edit the metadata. It is immutable when null')
      .nullable()
      .prefault(null),
    mintKeypair: z
      .string()
      .optional()
      .meta({ description: 'Keypair file of the mint, for a vanity address' }),
  }),
  async run(context, { mintKeypair, supply, decimals, ...input }) {
    const [owner, mint, uri] = await Promise.all([
      context.wallet(),
      mintKeypair ? loadKeypair(resolve(mintKeypair)) : generateKeyPairSigner(),
      resolveMetadataUri(context, input),
    ]);
    await context.send({
      label: `Create ${input.symbol}`,
      instructions: await getCreateTokenInstructions(context, {
        ...input,
        owner,
        mint,
        uri,
        decimals,
        supply: toBaseUnits(supply, decimals),
      }),
    });
    return { mint: mint.address, name: input.name, symbol: input.symbol, uri, supply, decimals };
  },
});

export const walletCommands = [generateKeypair, airdropSol, getBalances, createToken];
