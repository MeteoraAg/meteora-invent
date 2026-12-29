import {
  calculateTransferFeeIncludedAmount,
  CollectFeeMode,
  CpAmm,
  getAvailableVestingLiquidity,
  getLiquidityHandler,
  getTokenProgram,
  Rounding,
  type PoolState,
  type VestingState,
} from '@meteora-ag/cp-amm-sdk';
import type { Account, Address, TransactionSigner } from '@solana/kit';
import { fetchAllMint, type Mint } from '@solana-program/token-2022';
import Decimal from 'decimal.js';
import { toUiAmount } from '../../core/amount';
import type { Context } from '../../core/context';
import { invalidInput, notFound } from '../../core/errors';
import { address } from '../../core/schema';
import type { Step } from '../../core/transaction';

export const pool = () => address('Pool address');

export const position = () =>
  address(
    'NFT mint of the position. Defaults to the only position of the wallet on the pool'
  ).optional();

export const COLLECT_FEE_MODES = {
  both: CollectFeeMode.BothToken,
  quote: CollectFeeMode.OnlyB,
  compounding: CollectFeeMode.Compounding,
};

/** A mint with the epoch its transfer fee is read at. */
export interface Token {
  mint: Account<Mint>;
  currentEpoch: bigint;
}

export interface LoadedPool {
  address: Address;
  state: PoolState;
  base: Token;
  quote: Token;
}

export type Position = Awaited<ReturnType<CpAmm['getUserPositionByPool']>>[number];

export const createClient = ({ rpc }: Context) => new CpAmm(rpc);

export async function fetchTokens(
  { rpc }: Context,
  baseMint: Address,
  quoteMint: Address
): Promise<[Token, Token]> {
  const [[base, quote], { epoch }] = await Promise.all([
    fetchAllMint(rpc, [baseMint, quoteMint]),
    rpc.getEpochInfo().send(),
  ]);
  return [
    { mint: base!, currentEpoch: epoch },
    { mint: quote!, currentEpoch: epoch },
  ];
}

export async function loadPool(context: Context, poolAddress: Address): Promise<LoadedPool> {
  const state = await createClient(context).fetchPoolState(poolAddress);
  const [base, quote] = await fetchTokens(context, state.tokenAMint, state.tokenBMint);
  return { address: poolAddress, state, base, quote };
}

export const toUi = ({ mint }: Token, amount: bigint) => toUiAmount(amount, mint.data.decimals);

/** What the wallet sends for the pool to receive the amount, with the transfer fee of the mint. */
export const paid = (amount: bigint, { mint, currentEpoch }: Token) =>
  calculateTransferFeeIncludedAmount(amount, mint, currentEpoch).amount;

const PreciseDecimal = Decimal.clone({ precision: 64 });
const Q64 = new PreciseDecimal(2).pow(64);
const PRICE_DIGITS = 10;

/** The price of one raw unit of the base token in raw units of the quote token. */
const rawUnitScale = (base: Token, quote: Token) =>
  new PreciseDecimal(10).pow(quote.mint.data.decimals - base.mint.data.decimals);

export function sqrtPriceOf(price: string, base: Token, quote: Token): bigint {
  const sqrtPrice = new PreciseDecimal(price).mul(rawUnitScale(base, quote)).sqrt().mul(Q64);
  return BigInt(sqrtPrice.floor().toFixed());
}

export const priceOf = (sqrtPrice: bigint, base: Token, quote: Token): string =>
  new PreciseDecimal(sqrtPrice.toString())
    .div(Q64)
    .pow(2)
    .div(rawUnitScale(base, quote))
    .toSignificantDigits(PRICE_DIGITS)
    .toFixed();

/** The tokens a share of the liquidity of a pool holds at its current price. */
export function liquidityAmounts(state: PoolState, liquidity: bigint, rounding = Rounding.Down) {
  const [base, quote] = getLiquidityHandler(state).getAmountsForModifyLiquidity(
    liquidity,
    rounding
  );
  return { base, quote };
}

/** The accounts the SDK asks for on top of the pool address. */
export const poolAccounts = ({ state }: LoadedPool) => ({
  tokenAMint: state.tokenAMint,
  tokenBMint: state.tokenBMint,
  tokenAVault: state.tokenAVault,
  tokenBVault: state.tokenBVault,
  tokenAProgram: getTokenProgram(state.tokenAFlag),
  tokenBProgram: getTokenProgram(state.tokenBFlag),
});

export const findPositions = (context: Context, poolAddress: Address, owner: Address) =>
  createClient(context).getUserPositionByPool(poolAddress, owner);

/** The position with this NFT mint, or the only position of the wallet on the pool. */
export async function findPosition(
  context: Context,
  poolAddress: Address,
  owner: Address,
  nftMint: Address | undefined
): Promise<Position> {
  const positions = await findPositions(context, poolAddress, owner);
  if (nftMint) {
    const found = positions.find(({ positionState }) => positionState.nftMint === nftMint);
    if (!found) {
      throw notFound(`${owner} has no position with NFT mint ${nftMint} on pool ${poolAddress}`);
    }
    return found;
  }
  const [only, ...others] = positions;
  if (!only) {
    throw notFound(`${owner} has no position on pool ${poolAddress}`);
  }
  if (others.length > 0) {
    throw invalidInput(
      `${owner} has ${positions.length} positions on this pool. Pass --position with one of ${positions.map(({ positionState }) => positionState.nftMint).join(', ')}`
    );
  }
  return only;
}

/**
 * A position vests on a schedule it holds itself and on schedules in accounts of their own. The
 * latter are only searched for when the position has some, as that search is a heavy RPC call.
 */
export async function loadVesting(
  context: Context,
  { positionState, position: positionAddress }: Position,
  now: bigint
) {
  const { innerVesting, vestedLiquidity } = positionState;
  const innerLocked =
    innerVesting.cliffUnlockLiquidity +
    innerVesting.liquidityPerPeriod * BigInt(innerVesting.numberOfPeriod) -
    innerVesting.totalReleasedLiquidity;
  const found =
    vestedLiquidity > innerLocked
      ? await createClient(context).getAllVestingsByPosition(positionAddress)
      : [];
  const vestings = found.map(({ publicKey, account }) => ({
    account: publicKey,
    vestingState: account,
  }));
  // The SDK reads nothing but the schedule, which the position holds in the same layout.
  const innerReleasable = getAvailableVestingLiquidity({ innerVesting } as VestingState, now);
  const releasable = vestings.reduce(
    (total, { vestingState }) => total + getAvailableVestingLiquidity(vestingState, now),
    innerReleasable
  );
  return {
    vestings,
    innerReleasable,
    releasable,
    innerSlotFree: innerReleasable === innerLocked,
  };
}

/** Claims the fees and every reward of the pool: what a reward accrued is only settled on-chain. */
export async function claimSteps(
  context: Context,
  loadedPool: LoadedPool,
  { position: positionAddress, positionNftAccount, positionState }: Position,
  owner: TransactionSigner
): Promise<Step[]> {
  const client = createClient(context);
  const fees = await client.claimPositionFee({
    owner,
    pool: loadedPool.address,
    position: positionAddress,
    positionNftAccount,
    ...poolAccounts(loadedPool),
  });
  const steps: Step[] = [{ label: 'Claim fees', instructions: fees.instructions }];
  for (const [rewardIndex, { initialized }] of loadedPool.state.rewardInfos.entries()) {
    if (initialized) {
      const { instructions } = await client.claimReward({
        user: owner,
        position: positionAddress,
        positionNftAccount,
        positionState,
        poolState: loadedPool.state,
        rewardIndex,
        isSkipReward: false,
      });
      steps.push({ label: `Claim reward ${rewardIndex}`, instructions });
    }
  }
  return steps;
}
