import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { invalidInput } from './errors';
import type { GlobalFlags } from './input';

const STUDIO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

const CLUSTER_URLS: Record<string, string> = {
  mainnet: 'https://api.mainnet-beta.solana.com',
  devnet: 'https://api.devnet.solana.com',
  localnet: 'http://127.0.0.1:8899',
};

export interface Settings {
  rpcUrl: string;
  envPath: string;
  privateKey?: string;
  keypairPath?: string;
  walletAddress?: string;
  priorityFeeLamports: bigint;
  jitoTipLamports?: bigint;
  send: boolean;
}

/** Flags take precedence over the environment, which takes precedence over studio/.env. */
export function loadSettings(flags: GlobalFlags): Settings {
  const envPath = resolve(STUDIO_ROOT, '.env');
  if (existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }
  const { RPC_URL, PRIVATE_KEY, PRIORITY_FEE_LAMPORTS } = process.env;

  const rpc = flags.rpc || RPC_URL || 'devnet';
  const rpcUrl = CLUSTER_URLS[rpc] ?? rpc;
  if (!/^https?:\/\//.test(rpcUrl)) {
    throw invalidInput(`--rpc expects a URL, mainnet, devnet or localnet, received "${rpc}"`);
  }
  if (flags.wallet && flags.send) {
    throw invalidInput('--wallet is only an address and cannot sign. Leave it out to send');
  }

  return {
    rpcUrl,
    envPath,
    privateKey: PRIVATE_KEY,
    keypairPath: flags.keypair ? resolve(flags.keypair) : undefined,
    walletAddress: flags.wallet,
    priorityFeeLamports: lamports(
      '--priority-fee',
      flags['priority-fee'] || PRIORITY_FEE_LAMPORTS || '20000'
    ),
    jitoTipLamports: flags['jito-tip'] ? lamports('--jito-tip', flags['jito-tip']) : undefined,
    send: flags.send ?? false,
  };
}

function lamports(name: string, value: string): bigint {
  if (!/^\d+$/.test(value)) {
    throw invalidInput(`${name} expects a whole number of lamports, received "${value}"`);
  }
  return BigInt(value);
}
