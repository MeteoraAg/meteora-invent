import {
  CpAmm,
  getCurrentPoint as getDammPoint,
  SwapMode as DammSwapMode,
  type PoolState as DammPool,
} from '@meteora-ag/cp-amm-sdk';
import {
  DAMM_V2_MIGRATION_FEE_ADDRESS,
  deriveDammV2PoolAddress,
  deriveDbcPoolAddress,
  DynamicBondingCurveClient,
  getCurrentPoint,
  getSwapQuoteTransferFees,
  NATIVE_MINT,
  SwapMode,
  type PoolConfig,
  type VirtualPool,
} from '@meteora-ag/dynamic-bonding-curve-sdk';
import type { Account, Address, Instruction, TransactionSigner } from '@solana/kit';
import {
  fetchAllMint,
  fetchMaybeToken,
  fetchMint,
  findAssociatedTokenPda,
  type Mint,
} from '@solana-program/token-2022';
import { client } from './client';

export { NATIVE_MINT };

export const dbc = new DynamicBondingCurveClient(client.rpc);
const damm = new CpAmm(client.rpc);

const QUOTE_SYMBOLS: Record<string, string> = {
  [NATIVE_MINT]: 'SOL',
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC',
};

export interface LaunchConfig {
  address: Address;
  config: PoolConfig;
  quoteDecimals: number;
  quoteSymbol: string;
}

interface Tokens {
  launch: LaunchConfig;
  base: Account<Mint>;
  quote: Account<Mint>;
  epoch: bigint;
}

/** Where a token trades: on its bonding curve, or in the DAMM v2 pool it graduated to. */
export type Market =
  | (Tokens & {
      venue: 'curve';
      pool: Address;
      state: VirtualPool;
      point: bigint;
      transferFees: Awaited<ReturnType<typeof getSwapQuoteTransferFees>>;
    })
  | (Tokens & { venue: 'damm'; pool: Address; state: DammPool; point: bigint });

export type Side = 'buy' | 'sell';

export interface Quote {
  amountIn: bigint;
  amountOut: bigint;
  minimumAmountOut: bigint;
}

export async function fetchLaunchConfig(address: Address): Promise<LaunchConfig> {
  const config = await dbc.state.getPoolConfig(address);
  if (!config) {
    throw new Error(`${address} is not a DBC config`);
  }
  const quote = await fetchMint(client.rpc, config.quoteMint);
  return {
    address,
    config,
    quoteDecimals: quote.data.decimals,
    quoteSymbol: QUOTE_SYMBOLS[config.quoteMint] ?? config.quoteMint.slice(0, 4),
  };
}

export async function fetchMarket(mint: Address, launch: LaunchConfig): Promise<Market> {
  const { config } = launch;
  const pool = await deriveDbcPoolAddress(config.quoteMint, mint, launch.address);
  const [state, [base, quote], { epoch }] = await Promise.all([
    dbc.state.getPool(pool),
    fetchAllMint(client.rpc, [mint, config.quoteMint]),
    client.rpc.getEpochInfo().send(),
  ]);
  if (!state) {
    throw new Error('This token was not launched with the config of this site');
  }
  const tokens = { launch, base: base!, quote: quote!, epoch };
  if (state.poolState.isMigrated) {
    const dammPool = await deriveDammV2PoolAddress(
      DAMM_V2_MIGRATION_FEE_ADDRESS[config.migrationFeeOption]!,
      mint,
      config.quoteMint
    );
    const dammState = await damm.fetchPoolState(dammPool);
    const point = await getDammPoint(client.rpc, dammState.activationType);
    return { ...tokens, venue: 'damm', pool: dammPool, state: dammState, point };
  }
  const [point, transferFees] = await Promise.all([
    getCurrentPoint(client.rpc, config.activationType),
    getSwapQuoteTransferFees(client.rpc, config, { baseMint: mint }),
  ]);
  return { ...tokens, venue: 'curve', pool, state, point, transferFees };
}

export function quoteSwap(
  market: Market,
  side: Side,
  amountIn: bigint,
  slippageBps: number
): Quote {
  const isBuy = side === 'buy';
  if (market.venue === 'curve') {
    // The buy that completes the curve only takes what is left of it.
    const quote = dbc.pool.swapQuote2({
      virtualPool: market.state,
      config: market.launch.config,
      swapBaseForQuote: !isBuy,
      currentPoint: market.point,
      slippageBps,
      swapMode: SwapMode.PartialFill,
      amountIn,
      ...market.transferFees,
    });
    return {
      amountIn: quote.includedTransferFeeAmountIn,
      amountOut: quote.excludedTransferFeeAmountOut,
      minimumAmountOut: quote.minimumAmountOut,
    };
  }
  const [input, output] = isBuy ? [market.quote, market.base] : [market.base, market.quote];
  const quote = damm.getQuote2({
    inputTokenMint: input.address,
    slippage: slippageBps,
    currentPoint: market.point,
    poolState: market.state,
    inputTokenInfo: { mint: input, currentEpoch: market.epoch },
    outputTokenInfo: { mint: output, currentEpoch: market.epoch },
    tokenADecimal: market.base.data.decimals,
    tokenBDecimal: market.quote.data.decimals,
    hasReferral: false,
    swapMode: DammSwapMode.ExactIn,
    amountIn,
  });
  return {
    amountIn,
    amountOut: quote.outputAmount,
    minimumAmountOut: quote.minimumAmountOut!,
  };
}

export async function buildSwap(
  market: Market,
  side: Side,
  { amountIn, minimumAmountOut }: Pick<Quote, 'amountIn' | 'minimumAmountOut'>,
  owner: TransactionSigner
): Promise<Instruction[]> {
  const isBuy = side === 'buy';
  if (market.venue === 'curve') {
    const { instructions } = await dbc.pool.swap2({
      owner,
      pool: market.pool,
      swapBaseForQuote: !isBuy,
      referralTokenAccount: null,
      swapMode: SwapMode.PartialFill,
      amountIn,
      minimumAmountOut,
    });
    return instructions;
  }
  const { state, base, quote } = market;
  const [input, output] = isBuy ? [quote, base] : [base, quote];
  const { instructions } = await damm.swap2({
    payer: owner,
    pool: market.pool,
    inputTokenMint: input.address,
    outputTokenMint: output.address,
    tokenAMint: state.tokenAMint,
    tokenBMint: state.tokenBMint,
    tokenAVault: state.tokenAVault,
    tokenBVault: state.tokenBVault,
    tokenAProgram: base.programAddress,
    tokenBProgram: quote.programAddress,
    referralTokenAccount: null,
    swapMode: DammSwapMode.ExactIn,
    amountIn,
    minimumAmountOut,
  });
  return instructions;
}

/** What a swap can spend: SOL, or the balance of the associated token account. */
export async function fetchBalance(
  owner: Address,
  mint: Address,
  tokenProgram: Address
): Promise<bigint> {
  if (mint === NATIVE_MINT) {
    const { value } = await client.rpc.getBalance(owner).send();
    return value;
  }
  const [tokenAccount] = await findAssociatedTokenPda({ owner, mint, tokenProgram });
  const account = await fetchMaybeToken(client.rpc, tokenAccount);
  return account.exists ? account.data.amount : 0n;
}
