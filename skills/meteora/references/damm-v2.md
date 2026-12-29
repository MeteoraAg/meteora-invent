# DAMM v2

A DAMM v2 pool is a constant product AMM. Token A is the base and token B the quote, and every price
is quote tokens per base token. A pool covers either a fixed price range or, when fees compound,
every price. Liquidity is held in positions, each owned through a Token 2022 NFT, and a position's
liquidity is unlocked, vesting or permanently locked. There is one custom pool per token pair, and
one pool per static config and pair. Commands identify a position by its NFT mint. SDK:
`@meteora-ag/cp-amm-sdk@2.0.1`.

## Choose

| The user wants to                 | Command                                                          | Decide with the user                                      |
| --------------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------- |
| Launch a token or open a market   | `damm-v2-create-pool`                                            | amounts, initial price, fee, range, opening time, locking |
| Trade                             | `damm-v2-get-quote`, then `damm-v2-swap`                         | exact input or exact output, slippage                     |
| Provide liquidity                 | `damm-v2-open-position`, `damm-v2-add-liquidity`                 | amount of one token; the pool price sets the other        |
| Take liquidity out                | `damm-v2-remove-liquidity`, `damm-v2-close-position` (emptied)   | share, and whether to close the position                  |
| Collect fees and rewards          | `damm-v2-claim-fees`                                             | one position or all                                       |
| Reorganize or hand over positions | `damm-v2-merge-positions`, `damm-v2-split-position`              | which position is closed, or who receives the new one     |
| Lock or vest liquidity            | `damm-v2-lock-position`                                          | permanent or schedule                                     |
| Let another wallet manage         | `damm-v2-set-position-delegate`                                  | permissions; an empty list revokes them                   |
| Reward liquidity providers        | `damm-v2-initialize-reward`                                      | reward mint and duration (pool creator only)              |
| Run the reward                    | `damm-v2-fund-reward`                                            | amount (reward funder only)                               |
| Change the reward setup (creator) | `damm-v2-update-reward-duration`, `damm-v2-update-reward-funder` | the duration changes only between emissions               |
| Recover rewards nobody could earn | `damm-v2-withdraw-ineligible-rewards`                            | only after the emission has ended                         |

Get an explicit yes before these, which cannot be undone: the settings of a new pool (price range,
fees, the one custom pool of the pair), `lockLiquidity` and `permanent` (never withdrawable, still
earns fees), a vesting schedule, a reward mint and its funding, and a delegate permission without
`-to-owner` (the delegate can send funds to any wallet; no Studio command acts as a delegate).

A `custom` pool takes your parameters; a `config` pool takes static config `configIndex` (0 and 1:
25 bps, full range, fee in the output or the quote token). Without `quoteAmount` a `custom` pool
holds only base tokens and sells them upward from the initial price, the usual token launch. A fee
schedule starts high and falls, by time or rising price, which makes early sniping expensive.

## Flows

Launch: `damm-v2-create-pool` returns `pool`, `position`, `initialPrice` and the amounts it will
deposit. Check with `damm-v2-get-pool`: `price`, `currentFeeBps`, `activationPoint`, `baseReserve`,
`quoteReserve`.

Trade: `damm-v2-get-quote` returns `amountIn` and `amountOut`. Pass the same input to
`damm-v2-swap`, which returns the bound it enforces as `minimumAmountOut` or `maximumAmountIn`.

Provide and exit: `damm-v2-open-position`, then `damm-v2-get-positions` for `position`, amounts,
`feeBase`, `feeQuote` and `rewards`. Pass `position` to later commands; it is required once the
wallet has several on the pool. `damm-v2-remove-liquidity` with `close` withdraws, claims and
closes.

Vest: `damm-v2-lock-position`, later `damm-v2-refresh-vesting` (returns `releasedBase`,
`releasedQuote`). Reward: the creator runs `damm-v2-initialize-reward`, then the funder
`damm-v2-fund-reward`; check `rewards` (`funder`, `duration`, `endTime`) in `damm-v2-get-pool`.
Without `--send`, the address of a new position is a placeholder: take it from the run that sends.

## SDK

`@meteora-ag/cp-amm-sdk@2.0.1`. `owner` is a `TransactionSigner` and amounts are `bigint` base
units. Send the `instructions` as described in [sdk.md](sdk.md).

Read a pool:

```ts
import { CpAmm } from '@meteora-ag/cp-amm-sdk';
import { fetchAllMint } from '@solana-program/token-2022';

const cpAmm = new CpAmm(rpc);
const poolState = await cpAmm.fetchPoolState(pool);
const { tokenAMint, tokenBMint, tokenAVault, tokenBVault } = poolState;
const [mintA, mintB] = await fetchAllMint(rpc, [tokenAMint, tokenBMint]);
const tokens = {
  tokenAMint,
  tokenBMint,
  tokenAVault,
  tokenBVault,
  tokenAProgram: mintA.programAddress,
  tokenBProgram: mintB.programAddress,
};
```

Swap token B for token A:

```ts
import { getCurrentPoint, SwapMode } from '@meteora-ag/cp-amm-sdk';

const { epoch } = await rpc.getEpochInfo().send();
const quote = cpAmm.getQuote2({
  poolState,
  currentPoint: await getCurrentPoint(rpc, poolState.activationType),
  inputTokenMint: tokenBMint,
  inputTokenInfo: { mint: mintB, currentEpoch: epoch },
  outputTokenInfo: { mint: mintA, currentEpoch: epoch },
  tokenADecimal: mintA.data.decimals,
  tokenBDecimal: mintB.data.decimals,
  slippage: 100, // basis points
  hasReferral: false,
  swapMode: SwapMode.ExactIn,
  amountIn,
});
const { instructions } = await cpAmm.swap2({
  ...tokens,
  payer: owner,
  pool,
  inputTokenMint: tokenBMint,
  outputTokenMint: tokenAMint,
  referralTokenAccount: null,
  swapMode: SwapMode.ExactIn,
  amountIn,
  minimumAmountOut: quote.minimumAmountOut!,
});
```

Open a position with `amountB` of token B, and the token A that the price asks for:

```ts
import { generateKeyPairSigner } from '@solana/kit';

const { liquidityDelta, outputAmount: amountA } = cpAmm.getDepositQuote({
  inAmount: amountB,
  isTokenA: false,
  collectFeeMode: poolState.collectFeeMode,
  sqrtPrice: poolState.sqrtPrice,
  minSqrtPrice: poolState.sqrtMinPrice,
  maxSqrtPrice: poolState.sqrtMaxPrice,
  liquidity: poolState.liquidity,
  tokenAAmount: poolState.tokenAAmount,
  tokenBAmount: poolState.tokenBAmount,
});
const maxAmountTokenA = (amountA * 101n) / 100n;
const maxAmountTokenB = (amountB * 101n) / 100n;
const { instructions } = await cpAmm.createPositionAndAddLiquidity({
  ...tokens,
  owner,
  pool,
  positionNft: await generateKeyPairSigner(),
  liquidityDelta,
  maxAmountTokenA,
  maxAmountTokenB,
  tokenAAmountThreshold: maxAmountTokenA,
  tokenBAmountThreshold: maxAmountTokenB,
});
```

Claim the fees of every position of the owner on the pool:

```ts
const positions = await cpAmm.getUserPositionByPool(pool, owner.address);
const claims = await Promise.all(
  positions.map(({ position, positionNftAccount }) =>
    cpAmm.claimPositionFee({ ...tokens, owner, pool, position, positionNftAccount })
  )
);
```

What the types do not show:

- `claimPositionFee` leaves rewards. Claim those with `claimReward`, once per reward index.
- For Token 2022 mints, pass `inputTokenInfo` and `outputTokenInfo` to `getDepositQuote` too, so
  that transfer fees are counted.
- The amount thresholds are the most a deposit may take and the least `removeLiquidity` may pay.
- `createPool` and `createCustomPool` leave a wrapped SOL account open. Append
  `await unwrapSOLInstruction(owner)` when one of the tokens is SOL.
- `getAllVestingsByPosition` scans program accounts, and it does not list a vesting schedule that is
  stored in the position itself.

## Errors

| Message                                                               | Cause and what to do                                                            |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `Custom program error: #0` on a create or `damm-v2-initialize-reward` | It already exists. Use it (or, for a pool, another config).                     |
| `Custom program error: #1` on a swap                                  | The wallet cannot cover the amount.                                             |
| `MissingOperatorAccount` on `damm-v2-initialize-reward`               | The wallet is not the pool creator.                                             |
| `Swap is disabled`                                                    | The pool has not opened. Read `activationPoint` from `damm-v2-get-pool`.        |
| `Price range is violated`                                             | The swap would leave the pool's range. Lower the amount or check the direction. |
| `Denominator is zero or negative` on a quote with `amountOut`         | The pool cannot pay out that much. Ask for less.                                |
