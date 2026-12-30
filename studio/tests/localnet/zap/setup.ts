import { createToken, createWallet } from '../harness';

export async function createTokens() {
  const wallet = await createWallet();
  const baseMint = await createToken(wallet, 'BASE');
  const quoteMint = await createToken(wallet, 'QUOTE');
  return { wallet, baseMint, quoteMint };
}

export type Tokens = Awaited<ReturnType<typeof createTokens>>;

export const range = { minPrice: '0.92', maxPrice: '1.08' };
