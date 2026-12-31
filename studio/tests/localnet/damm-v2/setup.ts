import { createToken, createWallet, type Wallet } from '../harness';

export const SOL = 'So11111111111111111111111111111111111111112';

export const parameters = {
  baseFee: { mode: 'fixed', feeBps: 100 },
  dynamicFee: true,
};

/** A wallet with a token and a pool of it against SOL at a price of 0.001. */
export async function createPool(overrides: object = {}) {
  const wallet = await createWallet();
  const baseMint = await createToken(wallet, 'BASE');
  const { result } = await wallet.run('damm-v2-create-pool', {
    baseMint,
    baseAmount: '10000',
    quoteAmount: '10',
    initialPrice: '0.001',
    parameters,
    ...overrides,
  });
  const pool: string = result.pool;
  return { wallet, baseMint, pool };
}

export type Setup = Awaited<ReturnType<typeof createPool>>;

export async function getPositions(wallet: Wallet, pool: string) {
  const { result } = await wallet.run('damm-v2-get-positions', { pool });
  return result.positions;
}
