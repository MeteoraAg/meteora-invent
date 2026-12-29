import DLMM, { StrategyType, type LbPosition } from '@meteora-ag/dlmm';
import type { Address } from '@solana/kit';
import Decimal from 'decimal.js';
import { z } from 'zod';
import type { Context } from '../../core/context';
import { invalidInput, notFound } from '../../core/errors';
import { address, price } from '../../core/schema';
import type { Step } from '../../core/transaction';

export const pool = () => address('Pool address');

export const position = () =>
  address('Position address. Defaults to the only position of the wallet on the pool').optional();

export const rangePrice = (edge: 'Lower' | 'Upper') =>
  price(
    `${edge} price of the range, token Y per token X. Rounds ${edge === 'Lower' ? 'down' : 'up'} to a bin`
  );

const STRATEGIES = {
  spot: StrategyType.Spot,
  curve: StrategyType.Curve,
  'bid-ask': StrategyType.BidAsk,
};

export const strategy = () =>
  z
    .enum(['spot', 'curve', 'bid-ask'])
    .prefault('spot')
    .meta({ description: 'spot is even, curve peaks at the current price, bid-ask at the edges' })
    .transform((name) => STRATEGIES[name]);

export const loadPool = ({ rpc }: Context, poolAddress: Address) => DLMM.create(rpc, poolAddress);

/** Converts between prices in token units and bin ids. */
export interface PriceGrid {
  decimalsX: number;
  decimalsY: number;
  binStep: number;
}

export const priceGrid = ({ tokenX, tokenY, lbPair }: DLMM): PriceGrid => ({
  decimalsX: tokenX.mint.data.decimals,
  decimalsY: tokenY.mint.data.decimals,
  binStep: lbPair.binStep,
});

const PreciseDecimal = Decimal.clone({ precision: 64 });
const PRICE_DIGITS = 10;
/** Printed prices are rounded, so a price this close to a bin counts as on it. */
const BIN_TOLERANCE = '0.0001';

const binRatio = ({ binStep }: PriceGrid) => new PreciseDecimal(binStep).div(10_000).plus(1);

function fractionalBin(grid: PriceGrid, price: string): Decimal {
  if (new PreciseDecimal(price).isZero()) {
    throw invalidInput('A price must be above 0');
  }
  const atomPrice = new PreciseDecimal(price).mul(
    new PreciseDecimal(10).pow(grid.decimalsY - grid.decimalsX)
  );
  return atomPrice.ln().div(binRatio(grid).ln());
}

export const binAtOrBelow = (grid: PriceGrid, price: string): number =>
  fractionalBin(grid, price).plus(BIN_TOLERANCE).floor().toNumber();

export const binAtOrAbove = (grid: PriceGrid, price: string): number =>
  fractionalBin(grid, price).minus(BIN_TOLERANCE).ceil().toNumber();

const exactPriceOfBin = (grid: PriceGrid, binId: number) =>
  binRatio(grid)
    .pow(binId)
    .mul(new PreciseDecimal(10).pow(grid.decimalsX - grid.decimalsY));

export const priceOfBin = (grid: PriceGrid, binId: number): string =>
  exactPriceOfBin(grid, binId).toSignificantDigits(PRICE_DIGITS).toFixed();

/** For the SDK methods that take a price and find its bin again. */
export const sdkPriceOfBin = (grid: PriceGrid, binId: number): number =>
  exactPriceOfBin(grid, binId).toNumber();

/** The position amounts of the SDK are base units with a fraction. */
export const wholeUnits = (amount: string): bigint =>
  BigInt(new PreciseDecimal(amount).floor().toFixed());

export async function findPositions(dlmm: DLMM, owner: Address): Promise<LbPosition[]> {
  const { userPositions } = await dlmm.getPositionsByUserAndLbPair(owner);
  return userPositions;
}

/** The position with this address, or the only position of the wallet on the pool. */
export async function findPosition(
  dlmm: DLMM,
  owner: Address,
  positionAddress: Address | undefined
): Promise<LbPosition> {
  const positions = await findPositions(dlmm, owner);
  if (positionAddress) {
    const position = positions.find(({ publicKey }) => publicKey === positionAddress);
    if (!position) {
      throw notFound(`${owner} has no position ${positionAddress} on pool ${dlmm.pubkey}`);
    }
    return position;
  }
  const [position, ...others] = positions;
  if (!position) {
    throw notFound(`${owner} has no position on pool ${dlmm.pubkey}`);
  }
  if (others.length > 0) {
    throw invalidInput(
      `${owner} has ${positions.length} positions on this pool. Pass --position with one of ${positions.map(({ publicKey }) => publicKey).join(', ')}`
    );
  }
  return position;
}

/** One step per chunk of an SDK builder that splits its work over several transactions. */
export const toSteps = (label: string, chunks: { instructions: Step['instructions'] }[]): Step[] =>
  chunks.map(({ instructions }, index) => ({
    label: chunks.length > 1 ? `${label}, part ${index + 1} of ${chunks.length}` : label,
    instructions,
  }));
