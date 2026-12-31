import { POOL_CONFIG } from './site';
import { trustedUrl } from './trusted-url';

const API_URL = 'https://datapi.jup.ag';

export const BOARDS = ['recent', 'aboutToGraduate', 'graduated'] as const;
export type Board = (typeof BOARDS)[number];

export const CHART_INTERVALS = [
  '1_MINUTE',
  '5_MINUTE',
  '15_MINUTE',
  '1_HOUR',
  '4_HOUR',
  '1_DAY',
] as const;
export type ChartInterval = (typeof CHART_INTERVALS)[number];

export interface TokenStats {
  priceChange?: number;
  buyVolume?: number;
  sellVolume?: number;
}

export interface TokenListing {
  /** Share of the bonding curve that is sold, in percent. */
  bondingCurve?: number;
  createdAt: string;
  baseAsset: {
    id: string;
    name: string;
    symbol: string;
    icon?: string;
    website?: string;
    twitter?: string;
    telegram?: string;
    dev?: string;
    /** The DBC config the token launched with. */
    partnerConfig?: string;
    graduatedAt?: string;
    holderCount?: number;
    mcap?: number;
    liquidity?: number;
    usdPrice?: number;
    createdAt?: string;
    stats24h?: TokenStats;
  };
}

export interface Trade {
  timestamp: string;
  type: 'buy' | 'sell';
  usdPrice: number;
  usdVolume: number;
  amount: number;
  traderAddress: string;
  txHash: string;
}

export interface Holder {
  address: string;
  amount: number;
  tags?: { id: string; name: string }[];
}

export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

async function request<Body>(path: string, init?: RequestInit): Promise<Body> {
  const response = await fetch(`${API_URL}${path}`, init);
  if (!response.ok) {
    throw new Error(`Market data request failed with status ${response.status}`);
  }
  return response.json();
}

const withTrustedIcon = (listing: TokenListing): TokenListing => ({
  ...listing,
  baseAsset: { ...listing.baseAsset, icon: trustedUrl(listing.baseAsset.icon) },
});

/** Tokens of the configured pool config, or of every DBC launchpad while none is set. */
export async function fetchBoard(board: Board, signal?: AbortSignal): Promise<TokenListing[]> {
  const filter = POOL_CONFIG ? { partnerConfigs: [POOL_CONFIG] } : { launchpads: ['met-dbc'] };
  const boards = await request<Partial<Record<Board, { pools: TokenListing[] }>>>(
    '/v1/pools/gems',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ [board]: { timeframe: '24h', ...filter } }),
      signal,
    }
  );
  return (boards[board]?.pools ?? []).map(withTrustedIcon);
}

/** Returns null for a token that is not indexed, which is the case for a few seconds after a launch. */
export async function fetchListing(
  mint: string,
  signal?: AbortSignal
): Promise<TokenListing | null> {
  const { pools } = await request<{ pools: TokenListing[] }>(`/v1/pools?assetIds=${mint}`, {
    signal,
  });
  return pools[0] ? withTrustedIcon(pools[0]) : null;
}

export async function fetchDescription(mint: string, signal?: AbortSignal): Promise<string | null> {
  const { description } = await request<{ description?: string }>(
    `/v1/assets/${mint}/description`,
    { signal }
  );
  return description ?? null;
}

export async function fetchTrades(mint: string, signal?: AbortSignal): Promise<Trade[]> {
  const { txs } = await request<{ txs: Trade[] }>(`/v1/txs/${mint}`, { signal });
  return txs;
}

export async function fetchHolders(mint: string, signal?: AbortSignal): Promise<Holder[]> {
  const { holders } = await request<{ holders?: Holder[] }>(`/v1/holders/${mint}`, { signal });
  return holders ?? [];
}

export async function fetchCandles(
  mint: string,
  interval: ChartInterval,
  signal?: AbortSignal
): Promise<Candle[]> {
  const query = new URLSearchParams({
    interval,
    to: String(Date.now()),
    candles: '300',
    type: 'price',
  });
  const { candles } = await request<{ candles: Candle[] }>(`/v2/charts/${mint}?${query}`, {
    signal,
  });
  return candles;
}
