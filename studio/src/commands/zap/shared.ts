import { binIdToBinArrayIndex, type default as DLMM } from '@meteora-ag/dlmm';
import { Zap, type ZapInstructionsResponse } from '@meteora-ag/zap-sdk';
import type { Address, TransactionSigner } from '@solana/kit';
import { fetchMint } from '@solana-program/token-2022';
import Decimal from 'decimal.js';
import { toBaseUnits } from '../../core/amount';
import type { Context } from '../../core/context';
import { invalidInput } from '../../core/errors';
import { address, amount, slippageBps } from '../../core/schema';
import type { Step } from '../../core/transaction';

/** Keeps a swap route small enough to share a transaction with the accounts of the zap. */
export const jupiterQuoteOptions = { maxAccounts: 40 };
/** Two swaps have to fit in that transaction. */
export const splitQuoteOptions = { maxAccounts: 20 };

/** Jupiter only routes mainnet liquidity. Elsewhere its URL leads nowhere, so no quote comes back. */
export const jupiterConfig = ({ network }: Context) => ({
  jupiterApiUrl: network === 'mainnet' ? undefined : 'http://localhost:0',
  jupiterApiKey: process.env.JUPITER_API_KEY,
});

export const createZap = (context: Context) => new Zap(context.rpc, jupiterConfig(context));

export function requireMainnet({ network }: Context, [mintX, mintY]: readonly string[]) {
  if (network !== 'mainnet') {
    throw invalidInput(
      `Only Jupiter swaps other tokens, and it routes on mainnet. Use ${mintX} or ${mintY}`
    );
  }
}

export const toStep = (
  label: string,
  { instructions, addressesByLookupTableAddress }: ZapInstructionsResponse
): Step => ({ label, instructions, lookupTables: addressesByLookupTableAddress });

/** Where the swap of a zap goes. There is none when the range takes the input token alone. */
export function swapRoute(swapped: bigint, isPoolSwap: boolean) {
  if (swapped === 0n) {
    return 'none';
  }
  return isPoolSwap ? 'pool' : 'jupiter';
}

/** Bins a swap moves the price by before a zap deposits, which its bin tolerance has to cover. */
export async function binsMoved(dlmm: DLMM, endPrice: Decimal): Promise<number> {
  const { price } = await dlmm.getActiveBin();
  const bins = endPrice
    .div(new Decimal(price))
    .ln()
    .div(Math.log1p(dlmm.lbPair.binStep / 10_000));
  return Math.ceil(bins.abs().toNumber());
}

/**
 * A DLMM zap takes the bin array of the lower bin and the one after it as they are. Returns the
 * instructions that create the ones of those that are missing.
 */
export function createZapBinArrays(dlmm: DLMM, minBinId: number, funder: TransactionSigner) {
  const lower = binIdToBinArrayIndex(minBinId);
  return dlmm.initializeBinArrays([lower, lower + 1n], funder);
}

export const zapInInput = {
  pool: address('Pool address'),
  inputMint: address(
    'Mint of the token to zap in: one of the two of the pool, or on mainnet any token Jupiter can swap'
  ),
  amountIn: amount('Amount to zap in'),
  slippageBps: slippageBps(),
};

export interface ZapIn {
  pool: Address;
  inputMint: Address;
  amountIn: string;
  slippageBps: number;
}

export async function readInput({ rpc }: Context, { inputMint, amountIn }: ZapIn) {
  const { data } = await fetchMint(rpc, inputMint);
  return { amountIn: toBaseUnits(amountIn, data.decimals), inputDecimals: data.decimals };
}
