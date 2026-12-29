import {
  createNoopSigner,
  isAddress,
  type Rpc,
  type SolanaRpcApi,
  type TransactionSigner,
} from '@solana/kit';
import { invalidInput, StudioError } from './errors';
import { loadKeypair } from './keypair';
import { createRpc } from './rpc';
import type { Settings } from './settings';
import { sendSteps, type Step, type TransactionReport } from './transaction';

export type Network = 'mainnet' | 'devnet' | 'testnet' | 'localnet';

const GENESIS_HASHES: Record<string, Network> = {
  '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d': 'mainnet',
  EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG: 'devnet',
  '4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY': 'testnet',
};

export interface Context {
  rpc: Rpc<SolanaRpcApi>;
  network: Network;
  settings: Settings;
  /** The transactions of the command so far, reported even when a later one fails. */
  transactions: TransactionReport[];
  /** The wallet of the command. With --wallet it can only simulate. */
  wallet(): Promise<TransactionSigner>;
  /** Simulates the steps, or sends them in order with --send. */
  send(...steps: Step[]): Promise<void>;
  log(message: string): void;
}

export async function createContext(settings: Settings): Promise<Context> {
  const rpc = createRpc(settings.rpcUrl);
  const context: Context = {
    rpc,
    network: await detectNetwork(rpc, settings.rpcUrl),
    settings,
    transactions: [],
    wallet: () => loadWallet(settings),
    send: (...steps) => sendSteps(context, steps),
    log: (message) => console.error(message),
  };
  return context;
}

async function loadWallet({ walletAddress, keypairPath }: Settings): Promise<TransactionSigner> {
  if (!walletAddress) {
    return loadKeypair(keypairPath);
  }
  if (!isAddress(walletAddress)) {
    throw invalidInput(`--wallet expects a base58 Solana address, received "${walletAddress}"`);
  }
  return createNoopSigner(walletAddress);
}

async function detectNetwork(rpc: Rpc<SolanaRpcApi>, rpcUrl: string): Promise<Network> {
  const { hostname, host } = new URL(rpcUrl);
  try {
    const genesisHash = await rpc.getGenesisHash().send();
    // A local fork reports the genesis hash of the cluster it copies.
    const isLocal = hostname === 'localhost' || hostname === '127.0.0.1';
    return isLocal ? 'localnet' : (GENESIS_HASHES[genesisHash] ?? 'localnet');
  } catch (error) {
    throw new StudioError('RPC', `Cannot reach the RPC at ${host}: ${(error as Error).message}`);
  }
}
