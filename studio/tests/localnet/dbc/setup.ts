import { createWallet, type Wallet } from '../harness';

export const SOL = 'So11111111111111111111111111111111111111112';
export const URI = 'https://example.com/token.json';

export const curve = {
  type: 'supply-on-migration',
  percentageSupplyOnMigration: 20,
  migrationQuoteThreshold: '5',
};

export async function createPool(input: object = {}) {
  const wallet = await createWallet();
  const { result } = await wallet.run('dbc-create-pool', {
    newConfig: { curve },
    name: 'Curve',
    symbol: 'CURVE',
    uri: URI,
    ...input,
  });
  const pool: string = result.pool;
  const baseMint: string = result.baseMint;
  return { wallet, pool, baseMint, created: result };
}

export async function getPool(wallet: Wallet, pool: string) {
  const { result } = await wallet.run('dbc-get-pool', { pool });
  return result;
}

export async function getBalances(wallet: Wallet) {
  const { result } = await wallet.run('get-balances');
  return result;
}

/** How much the SOL of a wallet rose, rounded to hide the transaction fee. */
export async function receivedSol(wallet: Wallet, action: () => Promise<unknown>) {
  const before = await getBalances(wallet);
  await action();
  const after = await getBalances(wallet);
  return Math.round((Number(after.sol) - Number(before.sol)) * 1000) / 1000;
}
