import { createToken, createWallet } from '../harness';

/** A wallet with two tokens and a pool of them at a price of 1. */
export async function createPool() {
  const wallet = await createWallet();
  const baseMint = await createToken(wallet, 'BASE');
  const quoteMint = await createToken(wallet, 'QUOTE');
  const { result } = await wallet.run('dlmm-pro-create-pool', {
    baseMint,
    quoteMint,
    initialPrice: '1',
    type: 'launch',
    parameters: {
      tickSpacing: 10,
      baseFee: { mode: 'fixed', feeBps: 100 },
      dynamicFee: true,
      liquidityMining: true,
    },
  });
  const pool: string = result.pool;
  return { wallet, baseMint, quoteMint, pool };
}

export type Setup = Awaited<ReturnType<typeof createPool>>;

export const deposit = {
  amountX: '1000',
  amountY: '1000',
  minPrice: '0.8',
  maxPrice: '1.25',
};
