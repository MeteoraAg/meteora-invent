import {
  ACCESS_REGISTRY_PROGRAM_ADDRESS,
  buildLiquidityShape,
  decodeLimitOrderDataFromData,
  decodePositionsFromData,
  deriveLimitOrder,
  derivePosition,
  deriveTokenBadge,
  DLMM_PRO_PROGRAM_ADDRESS,
  DlmmProClient,
  findNftAccount,
  getLimitOrderDecoder,
  getPositionArrayDecoder,
  isSupportExtension,
  LiquidityLayout,
  PoolExtension,
  POSITION_MAX_RANGE,
  StrategyType,
  tickUiPrice,
  type DecodedLimitOrderData,
  type DecodedPoolExtensions,
  type DecodedPosition,
  type DecodedPositionWithReward,
  type Pool,
  type PositionVesting,
} from '@meteora-ag/dlmm-pro-sdk';
import type { Account, Address, MaybeEncodedAccount, TransactionSigner } from '@solana/kit';
import {
  fetchAllMint,
  getApproveInstruction,
  TOKEN_2022_PROGRAM_ADDRESS,
  type Mint,
} from '@solana-program/token-2022';
import Decimal from 'decimal.js';
import { z } from 'zod';
import type { Context } from '../../core/context';
import { invalidInput, notFound } from '../../core/errors';
import { fetchAccounts } from '../../core/rpc';
import { address, integer, price } from '../../core/schema';

export const pool = () => address('Pool address');

export const position = () =>
  address(
    'NFT mint of the position. Defaults to the only position of the wallet on the pool'
  ).optional();

const STRATEGIES = {
  spot: StrategyType.Spot,
  curve: StrategyType.Curve,
  'bid-ask': StrategyType.BidAsk,
  wave: StrategyType.Wave,
};

const LAYOUTS = {
  horizontal: LiquidityLayout.Horizontal,
  vertical: LiquidityLayout.Vertical,
};

export const shapeInput = {
  minPrice: price('Lower price of the range, token Y per token X. Rounds down to a usable tick'),
  maxPrice: price('Upper price of the range. Rounds up to a usable tick'),
  strategy: z.enum(['spot', 'curve', 'bid-ask', 'wave']).prefault('spot').meta({
    description:
      'spot is even, curve peaks at the current price, bid-ask at the edges, wave rises to the edges',
  }),
  layout: z
    .enum(['horizontal', 'vertical'])
    .prefault('horizontal')
    .meta({ description: 'Stack the ranges of the shape, or place them side by side' }),
  maxRanges: integer('Most ranges to build the shape from. Fewer cost less rent', {
    min: 1,
    max: POSITION_MAX_RANGE,
  }).prefault(10),
};

/** Converts between prices in token units and the ticks a pool accepts. */
export interface PriceGrid {
  decimalsX: number;
  decimalsY: number;
  tickSpacing: number;
}

export interface LoadedPool {
  address: Address;
  state: Pool;
  extensions: DecodedPoolExtensions;
  mintX: Account<Mint>;
  mintY: Account<Mint>;
  grid: PriceGrid;
}

export interface Position {
  nftMint: Address;
  address: Address;
  layoutVersion: number;
  vesting: PositionVesting;
  ranges: DecodedPosition[] | DecodedPositionWithReward[];
}

interface LimitOrder {
  nftMint: Address;
  address: Address;
  ticks: DecodedLimitOrderData[];
}

export const createClient = ({ rpc }: Context) => new DlmmProClient(rpc);

export async function loadPool(context: Context, poolAddress: Address): Promise<LoadedPool> {
  const { pool: state, extensions } =
    await createClient(context).state.fetchPoolWithExtensions(poolAddress);
  const [mintX, mintY] = await fetchAllMint(context.rpc, [state.tokenXMint, state.tokenYMint]);
  return {
    address: poolAddress,
    state,
    extensions,
    mintX: mintX!,
    mintY: mintY!,
    grid: {
      decimalsX: mintX!.data.decimals,
      decimalsY: mintY!.data.decimals,
      tickSpacing: state.tickSpacing,
    },
  };
}

/** A token badge lets a pool use a mint whose extensions it does not accept by default. */
export async function findTokenBadges(
  { rpc }: Context,
  mints: Address[]
): Promise<(Address | null)[]> {
  const badges = await fetchAccounts(
    rpc,
    await Promise.all(mints.map((mint) => deriveTokenBadge(mint)))
  );
  return badges.map((badge) =>
    badge.exists && badge.programAddress === ACCESS_REGISTRY_PROGRAM_ADDRESS ? badge.address : null
  );
}

const PreciseDecimal = Decimal.clone({ precision: 64 });
const LN_TICK_BASE = new PreciseDecimal('1.0001').ln();
const PRICE_DIGITS = 10;
/** Printed prices are rounded, so a price this close to a tick counts as on it. */
const TICK_TOLERANCE = '0.0001';

function fractionalTick({ decimalsX, decimalsY }: PriceGrid, price: string): Decimal {
  if (Number(price) === 0) {
    throw invalidInput('A price must be above 0');
  }
  const atomPrice = new PreciseDecimal(price).mul(
    new PreciseDecimal(10).pow(decimalsY - decimalsX)
  );
  return atomPrice.ln().div(LN_TICK_BASE);
}

export function tickAtOrBelow(grid: PriceGrid, price: string): number {
  const tick = fractionalTick(grid, price).plus(TICK_TOLERANCE);
  return tick.div(grid.tickSpacing).floor().toNumber() * grid.tickSpacing;
}

export function tickAtOrAbove(grid: PriceGrid, price: string): number {
  const tick = fractionalTick(grid, price).minus(TICK_TOLERANCE);
  return tick.div(grid.tickSpacing).ceil().toNumber() * grid.tickSpacing;
}

/** The ranges of a shape over the price range of the input. */
export function buildShape(
  { grid, state }: Pick<LoadedPool, 'grid' | 'state'>,
  input: z.output<z.ZodObject<typeof shapeInput>>
) {
  const lowerTickId = tickAtOrBelow(grid, input.minPrice);
  const upperTickId = tickAtOrAbove(grid, input.maxPrice);
  if (upperTickId <= lowerTickId) {
    throw invalidInput('--max-price must be above --min-price');
  }
  const { ranges } = buildLiquidityShape({
    strategy: STRATEGIES[input.strategy],
    layout: LAYOUTS[input.layout],
    maxRanges: input.maxRanges,
    minTickId: lowerTickId,
    maxTickId: upperTickId - state.tickSpacing,
    tickSpacing: state.tickSpacing,
    currentTickId: state.tickCurrentId,
  });
  return ranges;
}

export const priceOfTick = ({ decimalsX, decimalsY }: PriceGrid, tickId: number): string =>
  tickUiPrice(tickId, decimalsX, decimalsY).toSignificantDigits(PRICE_DIGITS).toFixed();

export function priceOfSqrtPrice({ decimalsX, decimalsY }: PriceGrid, sqrtPrice: bigint): string {
  return new PreciseDecimal(sqrtPrice.toString())
    .div(new PreciseDecimal(2).pow(64))
    .pow(2)
    .mul(new PreciseDecimal(10).pow(decimalsX - decimalsY))
    .toSignificantDigits(PRICE_DIGITS)
    .toFixed();
}

export async function findPositions(
  context: Context,
  { address: poolAddress, state }: LoadedPool,
  owner: Address
): Promise<Position[]> {
  const withReward = isSupportExtension(state.extensions, PoolExtension.LiquidityMining);
  const accounts = await fetchNftAccounts(context, owner, derivePosition);
  return accounts.flatMap(({ nftMint, account }) => {
    const header = getPositionArrayDecoder().decode(account.data);
    if (header.pool !== poolAddress) {
      return [];
    }
    return {
      nftMint,
      address: account.address,
      layoutVersion: header.layoutVersion,
      vesting: header.vesting,
      ranges: decodePositionsFromData(account.data, withReward),
    };
  });
}

/** The position with this NFT mint, or the only position of the wallet on the pool. */
export async function findPosition(
  context: Context,
  loadedPool: LoadedPool,
  owner: Address,
  nftMint: Address | undefined
): Promise<Position> {
  const positions = await findPositions(context, loadedPool, owner);
  if (nftMint) {
    const position = positions.find((candidate) => candidate.nftMint === nftMint);
    if (!position) {
      throw notFound(
        `${owner} has no position with NFT mint ${nftMint} on pool ${loadedPool.address}`
      );
    }
    return position;
  }
  const [position, ...others] = positions;
  if (!position) {
    throw notFound(`${owner} has no position on pool ${loadedPool.address}`);
  }
  if (others.length > 0) {
    throw invalidInput(
      `${owner} has ${positions.length} positions on this pool. Pass --position with one of ${positions.map((candidate) => candidate.nftMint).join(', ')}`
    );
  }
  return position;
}

export async function findLimitOrders(
  context: Context,
  poolAddress: Address,
  owner: Address
): Promise<LimitOrder[]> {
  const accounts = await fetchNftAccounts(context, owner, deriveLimitOrder);
  return accounts
    .filter(({ account }) => getLimitOrderDecoder().decode(account.data).pool === poolAddress)
    .map(({ nftMint, account }) => ({
      nftMint,
      address: account.address,
      ticks: decodeLimitOrderDataFromData(account.data),
    }));
}

/** Positions and limit orders belong to whoever holds their NFT, a Token 2022 mint with a supply of 1. */
async function fetchNftAccounts(
  { rpc }: Context,
  owner: Address,
  derive: (nftMint: Address) => Promise<Address>
) {
  const { value: tokenAccounts } = await rpc
    .getTokenAccountsByOwner(
      owner,
      { programId: TOKEN_2022_PROGRAM_ADDRESS },
      { encoding: 'jsonParsed' }
    )
    .send();
  const nftMints = tokenAccounts
    .map(({ account }) => account.data.parsed.info)
    .filter(({ tokenAmount }) => tokenAmount.decimals === 0 && tokenAmount.amount === '1')
    .map(({ mint }) => mint);
  const accounts = await fetchAccounts(
    rpc,
    await Promise.all(nftMints.map((mint) => derive(mint)))
  );
  return nftMints.flatMap((nftMint, index) => {
    const account = accounts[index]!;
    return isProgramAccount(account) ? [{ nftMint, account }] : [];
  });
}

const isProgramAccount = (
  account: MaybeEncodedAccount
): account is Extract<MaybeEncodedAccount, { exists: true }> =>
  account.exists && account.programAddress === DLMM_PRO_PROGRAM_ADDRESS;

/** Approves an amount of 0: the delegate can act on the position or order, but cannot move its NFT. */
export async function approveNftDelegate(
  nftMint: Address,
  owner: TransactionSigner,
  delegate: Address
) {
  return getApproveInstruction(
    { source: await findNftAccount(nftMint, owner.address), delegate, owner, amount: 0n },
    { programAddress: TOKEN_2022_PROGRAM_ADDRESS }
  );
}
