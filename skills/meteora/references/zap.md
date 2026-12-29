# Zap

A zap moves between one token and a liquidity position. A zap in swaps part of a single token and
deposits both sides into a DAMM v2, DLMM or DLMM Pro position. A zap out withdraws and swaps what
comes back into one token. Zap holds nothing itself: the positions are ordinary ones, read and
managed with the commands of their product. A swap goes through the pool or through Jupiter, which
routes mainnet liquidity only.

## Choose

| The user wants to                         | Command                         | Decide with the user                         |
| ----------------------------------------- | ------------------------------- | -------------------------------------------- |
| Add to a DAMM v2 pool from one token      | `zap-in-damm-v2`                | amount; new position or an existing one      |
| Open a DLMM position from one token       | `zap-in-dlmm`                   | amount, price range, strategy                |
| Open a DLMM Pro position from one token   | `zap-in-dlmm-pro`               | amount, price range, strategy                |
| Leave a DAMM v2 position in one token     | `zap-out-damm-v2`               | output token, `bps`, `close`                 |
| Leave a DLMM position in one token        | `zap-out-dlmm`                  | output token, `bps`, `close`                 |
| Leave a DLMM Pro position in one token    | `zap-out-dlmm-pro`              | output token, `bps`, `close`                 |
| Put a DLMM position back around the price | `zap-rebalance-dlmm-position`   | strategy                                     |
| Buy or sell up to a price on DLMM Pro     | `zap-place-crossed-limit-order` | side, price, amount, whether to fill in part |

Which swap runs:

- Zap in with a token of the pool: the pool or Jupiter, whichever pays more. Off mainnet always the
  pool. With any other token, only Jupiter swaps it, so mainnet only.
- Zap out into a token of the pool: the pool or Jupiter. Into any other token, both sides go through
  Jupiter, so mainnet only.
- Rebalance: the pool or Jupiter. Crossed limit order: the pool only.

What `slippageBps` covers:

- Zap in: the swap, plus how far the pool price may move and how much smaller than quoted the
  deposit may be.
- Zap out: the minimum output of each swap, reported as `minimumAmountOut`. On DAMM v2 and DLMM Pro
  it also bounds the withdrawal.
- Crossed limit order: it has none. `price` is the limit of the swap and the price of the order.

On a zap out, `bps` is the share of the liquidity to withdraw (10000, the default, is all of it) and
only what is withdrawn is swapped. `close` needs all of it: it also claims the fees and rewards,
which stay in their own tokens, and closes the position.

A DLMM or DLMM Pro zap in always opens a new position. A DLMM range can span at most 70 bins.

## Flows

Enter: run the zap in and keep `position`. `route` says where the swap went (`pool`, `jupiter` or
`none`, for a range that takes the input token alone). Check with `damm-v2-get-positions`,
`dlmm-get-positions` or `dlmm-pro-get-positions`.

Leave: read the position with the same commands, then run the zap out. `quotedAmountOut` is what the
quotes add up to.

Rebalance: `zap-rebalance-dlmm-position` keeps the position address and width, centers the range on
the current price and returns the new `minPrice` and `maxPrice`.

Crossed limit order: `zap-place-crossed-limit-order` swaps up to `price` and rests the remainder.
After sending, `limitOrder` is null when the swap took the whole amount. Otherwise follow the order
with `dlmm-pro-get-limit-orders` and cancel it with `dlmm-pro-cancel-limit-order`.

## SDK

`@meteora-ag/zap-sdk@3.0.0`. `owner` is a `TransactionSigner` and amounts are `bigint` base units.
Every builder returns `instructions` and `addressesByLookupTableAddress`. Send them as described in
[sdk.md](sdk.md), in one version 1 transaction, or in version 0 with those lookup tables when a
Jupiter route does not fit.

Zap a token of a DLMM Pro pool into a new position. An estimate picks the swap, then the parameters
and the instructions are built from it:

```ts
import { buildLiquidityShape, LiquidityLayout, StrategyType } from '@meteora-ag/dlmm-pro-sdk';
import { estimateDlmmProDirectSwap, Zap } from '@meteora-ag/zap-sdk';
import { generateKeyPairSigner } from '@solana/kit';

const zap = new Zap(rpc, { jupiterApiKey });
const { ranges } = buildLiquidityShape({
  strategy: StrategyType.Spot,
  layout: LiquidityLayout.Horizontal,
  maxRanges: 10,
  minTickId,
  maxTickId,
  tickSpacing,
  currentTickId,
});
const { result, context } = await estimateDlmmProDirectSwap({
  user: owner.address,
  rpc,
  pool,
  inputTokenMint,
  amountIn,
  swapSlippageBps: 100,
  ranges,
  config: { jupiterApiKey },
});
const params = await zap.getZapInDlmmProDirectParams({
  ...context,
  user: owner,
  directSwapEstimate: result,
  maxTickSlippage: 100,
  minMultiplier: (result.multiplier * 99n) / 100n,
  maxTransferAmountExtendPercentage: 0,
});
const { instructions } = await zap.buildZapInDlmmProTransaction({
  ...params,
  nftMint: await generateKeyPairSigner(),
});
```

Swap one side of a withdrawal through the pool. `withdrawal` holds the instructions that remove the
liquidity, and `amountIn` the amount of `inputMint` they return:

```ts
import { DlmmProClient } from '@meteora-ag/dlmm-pro-sdk';
import { filterOutCloseSplTokenAccountInstructions } from '@meteora-ag/zap-sdk';

const { quote } = await new DlmmProClient(rpc).pool.quoteExactIn({
  pool,
  inputAmount: amountIn,
  swapForY,
  swapper: owner.address,
});
const swap = await zap.zapOutThroughDlmmPro({
  user: owner,
  poolAddress: pool,
  inputMint,
  outputMint,
  inputTokenProgram,
  outputTokenProgram,
  amountIn,
  minimumSwapAmountOut: (quote.transferFeeExcludedOutAmount * 99n) / 100n,
  maxSwapAmount: (amountIn * 101n) / 100n,
  percentageToZapOut: 100,
});
const zapOut = filterOutCloseSplTokenAccountInstructions(withdrawal).concat(swap.instructions);
```

The other entry points follow the same shape: `getZapInDammV2DirectPoolParams` and
`buildZapInDammV2Transaction`; `estimateDlmmDirectSwap`, `getZapInDlmmDirectParams` and
`buildZapInDlmmTransaction`; `zapOutThroughDammV2`, `zapOutThroughDlmm` and `zapOutThroughJupiter`;
`estimateDlmmRebalanceSwap` and `rebalanceDlmmPosition`; `openDlmmProCrossedLimitOrder`.

What the types do not show:

- A zap out swaps what the wallet gained since the swap was built, up to `maxSwapAmount`. Build it
  before the withdrawal is sent, and send the withdrawal first.
- A swap of SOL takes it from the wrapped SOL account, so the withdrawal must not close that
  account. That is what the filter above is for. Keep it only when SOL is the input of the swap.
- A DLMM zap in expects the bin array of the lower bin and the next one to exist. Put
  `initializeBinArrays` of `@meteora-ag/dlmm` for both in front of the zap.
- The estimates call Jupiter. Pass `jupiterApiUrl` and `jupiterApiKey` in both the `Zap` client and
  the `config` of an estimate, and `maxAccounts` in `jupiterQuoteOptions` so that the route leaves
  room for the accounts of the zap.
- Instructions can be split over several transactions, but then they no longer succeed or fail
  together.

Read the other signatures in `node_modules/@meteora-ag/zap-sdk/dist`.

## Errors

| Message                                                        | Cause and what to do                                                                                                                                                                                                               |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ExceededSlippage` on a zap                                    | The price moved, or the pool is thin for this amount. Raise `slippageBps` or send less. `zap-out-dlmm-pro` quotes the pool before the withdrawal, so for a position that holds much of its liquidity, withdraw first and then swap |
| `BitmapExtensionAccountIsNotProvided` on a rebalance           | The pool has no liquidity besides that of the position. Its swap needs some.                                                                                                                                                       |
| `No Jupiter or DAMM v2 quote` or `Failed to get Jupiter quote` | The DAMM v2 pool cannot swap that way at its price. Try its other token or another pool.                                                                                                                                           |
| `AccountOwnedByWrongProgram` on `bin_array`, in your own code  | Initialize the bin arrays as described above.                                                                                                                                                                                      |
