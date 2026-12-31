# DLMM

A DLMM pool holds liquidity in price bins, `binStep` basis points apart, and swaps trade in the
active bin. Prices are token Y per token X, with the base token as X. The protocol keeps
`protocolFeePercentage` of each swap fee, and the liquidity providers earn the rest. Bins above the
price hold only token X, bins below it only token Y. A wider range stays in range longer and earns
less per token.

## Choose

| The user wants to                    | Command                                                                                        | Decide with the user                                                                                             |
| ------------------------------------ | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Inspect a pool, quote or swap        | `dlmm-get-pool`, `dlmm-get-quote`, `dlmm-swap`                                                 | `amountIn` or `amountOut`, `slippageBps`                                                                         |
| Open a market for a pair             | `dlmm-create-pool` with `type: preset`                                                         | `binStep` and `baseFeeBps` of an existing preset                                                                 |
| Launch a new token                   | `dlmm-create-pool` with `type: launch`                                                         | price, fee, `activationPoint`, `creatorCanDisable`                                                               |
| Provide liquidity                    | `dlmm-open-position`                                                                           | amounts, `minPrice`, `maxPrice`, `strategy` (`spot` is even, `curve` peaks at the price, `bid-ask` at the edges) |
| Add to, read or claim from positions | `dlmm-add-liquidity`, `dlmm-get-positions`, `dlmm-claim-fees`, `dlmm-set-permissionless-claim` | deposits spread over the whole range                                                                             |
| Withdraw and close                   | `dlmm-remove-liquidity`, `dlmm-close-position`                                                 | `bps` and price range, or `close` for everything                                                                 |
| Follow the price                     | `dlmm-rebalance-position`                                                                      | keeps the width; `amountX` and `amountY` add funds from the wallet                                               |
| Widen or narrow a range              | `dlmm-increase-position-length`, `dlmm-decrease-position-length`                               | only empty bins can be dropped                                                                                   |
| Trade at set prices                  | `dlmm-place-limit-order`, `dlmm-get-limit-orders`, `dlmm-cancel-limit-order`                   | `side`, prices, amounts                                                                                          |
| Seed a launch along a price curve    | `dlmm-seed-liquidity-lfg`                                                                      | `seedAmount`, price range, `curvature`, `lockReleasePoint`                                                       |
| Seed a launch at one price           | `dlmm-seed-liquidity-single-bin`                                                               | `seedAmount`, `price`, `lockReleasePoint`                                                                        |
| Maintain a pool                      | `dlmm-sync-price`, `dlmm-increase-oracle-length`, `dlmm-set-pool-status`                       | the market price; pausing needs `creatorCanDisable`                                                              |

Permanent choices, to confirm before sending:

- A pool keeps its token order, bin step, base fee, fee token, activation settings and
  `creatorCanDisable`. A pair has at most one launch pool.
- Seeded liquidity stays locked until its `lockReleasePoint`.
- Closing a position returns its rent. The rent of a new bin array is never refunded.

## Flows

Provide liquidity:

1. `dlmm-get-pool`. Compare `price` with the market before depositing.
2. `dlmm-open-position`. Keep `positions`: a wide range opens several, and later commands then need
   `position`.
3. `dlmm-get-positions` for `amountX`, `amountY`, `inRange`, `feeX` and `feeY`.
4. To exit, `dlmm-remove-liquidity` with `close: true`, which also claims.

Launch a token:

1. `dlmm-create-pool` with `type: launch`. `initialPrice` is a bin price at or below the one you
   asked for: show the user the one in the output. A `binStep` of 10 suits stable pairs, 25 pairs
   that move moderately, and 100 a volatile new token.
2. To open it right away, leave out `activationPoint` and fund it with `dlmm-open-position`. To open
   it later, set `activationPoint`, and before that seed the pool at or above its price with
   `dlmm-seed-liquidity-lfg` or `dlmm-seed-liquidity-single-bin`.
3. Check the amounts with `dlmm-get-positions`, and `activationPoint` with `dlmm-get-pool`.

Limit orders need `limitOrders: true` in `dlmm-get-pool`. A bid sits below the price and an ask
above it. `dlmm-get-limit-orders` shows `status` (`open`, `filling`, `filled`), and
`dlmm-cancel-limit-order` pays out filled and unfilled orders.

To list the presets, simulate `dlmm-create-pool` with `type: preset`: when none matches, the error
names every bin step and base fee pair for that `collectFeeIn`. `dlmm-remove-liquidity` sets no
minimum amounts, so the split between the tokens follows the price when it lands.

## SDK

`@meteora-ag/dlmm@2.0.2-rc.0` with `@solana/kit` 8. `signer` is a `TransactionSigner`, amounts are
`bigint` base units, and builders return instructions to send as in `sdk.md`.

Quote and swap token X for token Y:

```ts
import DLMM from '@meteora-ag/dlmm';
const dlmm = await DLMM.create(rpc, poolAddress);
const swapForY = true; // false buys token X with token Y: swap inToken and outToken below too
const binArrays = await dlmm.getBinArrayForSwap(swapForY);
const quote = dlmm.swapQuote(inAmount, swapForY, 100, binArrays); // 100 bps

const { instructions } = await dlmm.swap({
  lbPair: dlmm.pubkey,
  user: signer,
  inToken: dlmm.tokenX.publicKey,
  outToken: dlmm.tokenY.publicKey,
  inAmount,
  minOutAmount: quote.minOutAmount,
  binArraysPubkey: quote.binArraysPubkey,
});
```

The amounts of the quote are base units of the token they are paid in. The decimals are in
`dlmm.tokenX.mint.data.decimals` and `dlmm.tokenY.mint.data.decimals`.

Open a position of up to 70 bins around the price, and later claim from the pool:

```ts
import { StrategyType } from '@meteora-ag/dlmm';
import { generateKeyPairSigner } from '@solana/kit';
const { binId } = await dlmm.getActiveBin();
const position = await generateKeyPairSigner();
const { instructions } = await dlmm.initializePositionAndAddLiquidityByStrategy({
  positionPubKey: position,
  user: signer,
  totalXAmount,
  totalYAmount,
  strategy: { minBinId: binId - 34, maxBinId: binId + 34, strategyType: StrategyType.Spot },
  slippage: 1, // percent
});
const { userPositions } = await dlmm.getPositionsByUserAndLbPair(signer.address);
const chunks = await dlmm.claimAllRewards({ owner: signer, positions: userPositions });
```

Traps the types do not show:

- `swapQuote` and `swapQuoteExactOut` take slippage in basis points. Position builders take
  `slippage` in percent, and without it they allow the active bin to move by 3 bins.
- A `DLMM` instance keeps the state it read. Call `await dlmm.refetchStates()` before reusing it.
- `getActiveBin().price` and `DLMM.getBinIdFromPrice` work in base units. `pricePerToken`,
  `toPricePerLamport` and `fromPricePerLamport` convert.
- `removeLiquidity` and the claim builders return one instruction list per transaction: send each on
  its own.
- For wider ranges use `initializeMultiplePositionAndAddLiquidityByStrategy`, and send each
  position's setup before its deposits.
- `seedLiquidity` returns three groups. Send `sendPositionOwnerTokenProveIxs`, then
  `initializeBinArraysAndPositionIxs`, then `addLiquidityIxs`.
- Limit orders need `isSupportLimitOrder(dlmm.lbPair)` to be true, with at most
  `MAX_BIN_PER_LIMIT_ORDER` bins each. Claim methods do not pay limit order fees; `cancelLimitOrder`
  does.
- The builders create token accounts and handle SOL. See `node_modules/@meteora-ag/dlmm/dist`.

## Errors

- `Pool disabled (PoolDisabled)`: before activation, swaps fail, and so do deposits that include the
  active bin. Deposit entirely above or below the price, or wait. A creator may also have disabled
  the pool.
- `Insufficient liquidity in binArrays for swapQuote`: the pool cannot fill the size. Reduce it, or
  check that the pool has liquidity.
- `Unauthorized access (UnauthorizedAccess)` when seeding: the launch pool has already activated.
  Use `dlmm-open-position`.
- `Bin range is not empty (BinRangeIsNotEmpty)` from `dlmm-sync-price`: liquidity lies on the way.
  Move the price with swaps.
