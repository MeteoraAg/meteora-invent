import { createToken, createWallet } from '../harness';

/** A wallet with two tokens and a launch pool of them at a price of 1. */
export async function createPool(overrides: object = {}) {
  const wallet = await createWallet();
  const baseMint = await createToken(wallet, 'BASE');
  const quoteMint = await createToken(wallet, 'QUOTE');
  const { result } = await wallet.run('dlmm-create-pool', {
    baseMint,
    quoteMint,
    initialPrice: '1',
    type: 'launch',
    binStep: 25,
    baseFeeBps: 100,
    ...overrides,
  });
  const pool: string = result.pool;
  return { wallet, baseMint, quoteMint, pool };
}

export type Setup = Awaited<ReturnType<typeof createPool>>;

export const deposit = {
  amountX: '1000',
  amountY: '1000',
  minPrice: '0.9',
  maxPrice: '1.1',
};

export const inOneDay = () => Math.floor(Date.now() / 1000) + 86_400;
