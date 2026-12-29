'use client';

import { createClient, lamports, type MicroLamports } from '@solana/kit';
import { solanaRpc } from '@solana/kit-plugin-rpc';
import { walletSigner } from '@solana/kit-plugin-wallet';
import { RPC_URL } from './site';

const PRIORITY_FEE_LAMPORTS = 50_000n;
const PRIORITY_FEE_MICRO_LAMPORTS = 100_000n as MicroLamports;

const walletClient = createClient().use(walletSigner({ chain: 'solana:mainnet' }));

export const client = walletClient.use(
  solanaRpc({
    rpcUrl: RPC_URL,
    transactionConfig: { version: 1, priorityFeeLamports: lamports(PRIORITY_FEE_LAMPORTS) },
  })
);

const v0Client = walletClient.use(
  solanaRpc({
    rpcUrl: RPC_URL,
    transactionConfig: { version: 0, microLamportsPerComputeUnit: PRIORITY_FEE_MICRO_LAMPORTS },
  })
);

export type AppClient = typeof client;

/** The client for the transactions of the connected wallet: v1, or v0 if it cannot sign v1 yet. */
export function sendingClient(): AppClient {
  const { connected } = client.wallet.getState();
  return connected?.supportedTransactionVersions.has(1) ? client : v0Client;
}
