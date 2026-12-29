import {
  createDefaultRpcTransport,
  createSolanaRpcFromTransport,
  fetchEncodedAccounts,
  isSolanaError,
  SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR,
  type Address,
  type MaybeEncodedAccount,
  type Rpc,
  type RpcTransport,
  type SolanaRpcApi,
} from '@solana/kit';

const MAX_ATTEMPTS = 5;

/** Public RPCs rate limit, so a 429 or a 5xx is retried with a growing delay. */
export function createRpc(url: string): Rpc<SolanaRpcApi> {
  const transport = createDefaultRpcTransport({ url });
  const retrying = (async (config) => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await transport(config);
      } catch (error) {
        if (attempt === MAX_ATTEMPTS || !isRetryable(error)) {
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
      }
    }
  }) as RpcTransport;
  return createSolanaRpcFromTransport(retrying) as Rpc<SolanaRpcApi>;
}

function isRetryable(error: unknown): boolean {
  return (
    isSolanaError(error, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR) &&
    (error.context.statusCode === 429 || error.context.statusCode >= 500)
  );
}

const MAX_ACCOUNTS_PER_REQUEST = 100;

export async function fetchAccounts(
  rpc: Rpc<SolanaRpcApi>,
  addresses: Address[]
): Promise<MaybeEncodedAccount[]> {
  const accounts: MaybeEncodedAccount[] = [];
  for (let i = 0; i < addresses.length; i += MAX_ACCOUNTS_PER_REQUEST) {
    accounts.push(
      ...(await fetchEncodedAccounts(rpc, addresses.slice(i, i + MAX_ACCOUNTS_PER_REQUEST)))
    );
  }
  return accounts;
}
