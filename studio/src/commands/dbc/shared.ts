import {
  DynamicBondingCurveClient,
  getPriceFromSqrtPrice,
  type PoolConfig,
  type VirtualPool,
} from '@meteora-ag/dynamic-bonding-curve-sdk';
import type { Account, Address, TransactionSigner } from '@solana/kit';
import { fetchAllMint, type Mint } from '@solana-program/token-2022';
import { z } from 'zod';
import type { Context } from '../../core/context';
import { invalidInput, notFound } from '../../core/errors';
import { address } from '../../core/schema';

export const pool = () => address('DBC pool address');

export const role = () =>
  z.enum(['partner', 'creator']).meta({
    description: 'partner is the fee claimer of the pool config, creator the creator of the pool',
  });

export type Role = 'partner' | 'creator';

export interface LoadedPool {
  address: Address;
  virtualPool: VirtualPool;
  state: VirtualPool['poolState'];
  config: PoolConfig;
  baseMint: Account<Mint>;
  quoteMint: Account<Mint>;
}

export const createClient = ({ rpc }: Context) => new DynamicBondingCurveClient(rpc);

export async function fetchConfig(context: Context, poolConfig: Address): Promise<PoolConfig> {
  const config = await createClient(context).state.getPoolConfig(poolConfig);
  if (!config) {
    throw notFound(`No DBC pool config at ${poolConfig}`);
  }
  return config;
}

export async function loadPool(context: Context, poolAddress: Address): Promise<LoadedPool> {
  const virtualPool = await createClient(context).state.getPool(poolAddress);
  if (!virtualPool) {
    throw notFound(`No DBC pool at ${poolAddress}`);
  }
  const state = virtualPool.poolState;
  const config = await fetchConfig(context, state.config);
  const [baseMint, quoteMint] = await fetchAllMint(context.rpc, [state.baseMint, config.quoteMint]);
  return {
    address: poolAddress,
    virtualPool,
    state,
    config,
    baseMint: baseMint!,
    quoteMint: quoteMint!,
  };
}

/** The wallet, checked to be the partner or the creator that the pool pays. */
export async function walletAs(
  context: Context,
  { state, config }: LoadedPool,
  as: Role
): Promise<TransactionSigner> {
  const wallet = await context.wallet();
  const expected = as === 'partner' ? config.feeClaimer : state.creator;
  if (wallet.address !== expected) {
    throw invalidInput(
      `The ${as} of this pool is ${expected}, not ${wallet.address}. Run with the keypair of the ${as}`
    );
  }
  return wallet;
}

export const priceOfSqrtPrice = (
  sqrtPrice: bigint,
  baseDecimals: number,
  quoteDecimals: number
): string =>
  getPriceFromSqrtPrice(sqrtPrice, baseDecimals, quoteDecimals).toSignificantDigits(10).toFixed();
