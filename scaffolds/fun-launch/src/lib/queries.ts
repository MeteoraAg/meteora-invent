import type { Address } from '@solana/kit';
import { useQuery } from '@tanstack/react-query';
import { fetchDescription, fetchListing, type TokenListing } from './market-data';
import { fetchBalance, fetchLaunchConfig, fetchMarket, type LaunchConfig } from './market';
import { POOL_CONFIG } from './site';
import { fetchTokenInfo, type TokenInfo } from './token';

export interface Token {
  info: TokenInfo;
  /** Null until an indexer knows the token, which takes a few seconds after a launch. */
  listing: TokenListing | null;
}

export const useToken = (mint: Address) =>
  useQuery({
    queryKey: ['token', mint],
    queryFn: async ({ signal }): Promise<Token> => {
      const listing = await fetchListing(mint, signal);
      if (!listing) {
        return { info: await fetchTokenInfo(mint), listing };
      }
      const { name, symbol, icon, website, twitter, telegram } = listing.baseAsset;
      const info = { mint, name, symbol, image: icon, website, twitter, telegram };
      return { info, listing };
    },
    refetchInterval: 10_000,
  });

export const useDescription = (mint: string, enabled: boolean) =>
  useQuery({
    queryKey: ['description', mint],
    queryFn: ({ signal }) => fetchDescription(mint, signal),
    enabled,
    staleTime: Infinity,
  });

export const useLaunchConfig = (address: Address | null) =>
  useQuery({
    queryKey: ['config', address],
    queryFn: () => fetchLaunchConfig(address!),
    enabled: address !== null,
    staleTime: Infinity,
  });

/** The config a token launched with. A token that is not indexed yet came from this site. */
export const configOf = ({ listing }: Token) =>
  (listing?.baseAsset.partnerConfig as Address | undefined) ?? POOL_CONFIG;

export const useMarket = (mint: Address, launch: LaunchConfig | undefined) =>
  useQuery({
    queryKey: ['market', mint, launch?.address],
    queryFn: () => fetchMarket(mint, launch!),
    enabled: launch !== undefined,
    refetchInterval: 5_000,
  });

export const useBalance = (
  owner: Address | undefined,
  mint: Address,
  tokenProgram: Address | undefined
) =>
  useQuery({
    queryKey: ['balance', owner, mint],
    queryFn: () => fetchBalance(owner!, mint, tokenProgram!),
    enabled: owner !== undefined && tokenProgram !== undefined,
    refetchInterval: 15_000,
  });
