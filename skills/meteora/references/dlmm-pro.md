# DLMM Pro

Tick-based concentrated liquidity, a separate program from DLMM. Token X is the base, token Y the
quote; a price is Y per X, on ticks spaced by the pool's tick spacing. Positions and limit orders
are Token 2022 NFTs, owned by the holder: a position has up to 45 ranges (so it can hold a shape),
an order up to 25 prices on one side. Pool settings are fixed at creation.

| Pool type (`--type`) | Settings come from                                   | Who can create                       | Pools per pair |
| -------------------- | ---------------------------------------------------- | ------------------------------------ | -------------- |
| `static`             | a published config (`--config-index`)                | anyone                               | one per config |
| `launch`             | your `parameters`                                    | a wallet holding some of both tokens | one            |
| `dynamic`            | your `parameters`, under a config issued to a wallet | that wallet only                     | one per config |

A static config fixes tick spacing, fees and fee schedule, fee token, extensions and time unit; you
choose only mints and initial price, with no activation rules. A `launch` pool takes your own
settings, but the protocol keeps a larger share of the LP fee (`MM_LAUNCH_POOL_PROTOCOL_FEE_BPS`,
otherwise `MM_PROTOCOL_FEE_BPS`). Public static config
`index = 924 * extension + 132 * schedule + 4 * tier + variant`; the values of each are in
https://docs.meteora.ag/developer-guides/dlmm-pro/pool-fee-configs.md.

## Choose

| The user wants               | Command                                                                                | Decide with the user                                                                                                   |
| ---------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| A pool                       | `dlmm-pro-create-pool`                                                                 | type, which mint is base, initial price; every setting is permanent                                                    |
| Liquidity over a price range | `dlmm-pro-open-position`                                                               | amounts, range, `strategy` (spot even, curve at the price, bid-ask at the edges, wave rising outward)                  |
| To add or remove liquidity   | `dlmm-pro-add-liquidity`, `dlmm-pro-remove-liquidity`                                  | amounts, or `--bps`; `--close` claims and closes, with 10000 bps only                                                  |
| Fees and rewards             | `dlmm-pro-claim-fees`, `dlmm-pro-compound-fees`                                        | compounding goes into one range (`--range`)                                                                            |
| Locked liquidity             | `dlmm-pro-lock-position`                                                               | share, and `--permanent` or a vesting schedule; neither can be undone                                                  |
| A delegate                   | `dlmm-pro-set-position-delegate`, `dlmm-pro-set-limit-order-delegate`                  | permissions or cancel right; replaces the current delegate                                                             |
| To buy or sell at set prices | `dlmm-pro-place-limit-order`                                                           | `side`: `bid` below the pool price pays Y, `ask` above it sells X                                                      |
| A trade                      | `dlmm-pro-get-quote`, `dlmm-pro-swap`                                                  | amount in, slippage                                                                                                    |
| Liquidity mining on own pool | `dlmm-pro-initialize-reward`, `dlmm-pro-set-reward-emission`                           | pool needs liquidity mining; reward mint (fixed once set), amount, 1 to 365 days; a running emission cannot be changed |
| Pool upkeep                  | `dlmm-pro-claim-partner-fee`, `dlmm-pro-increase-oracle-length`, `dlmm-pro-sync-price` | partner only; observations to add; price of a range without liquidity                                                  |
| Reward administration        | `dlmm-pro-update-reward-authority`, `dlmm-pro-withdraw-ineligible-rewards`             | new authority (pool creator); unearned rewards, after the emission ends                                                |

## Flows

Every write command only simulates until `--send`. Keep the position or order address from the
`--send` run; a simulation's is a throwaway.

Launch a token:

1. `dlmm-pro-create-pool` with the new token as `--base-mint`. Keep `pool` and `initialPrice`
   (rounded down to a tick).
2. `dlmm-pro-get-pool`. Compare `price` with the price you want to open at before you deposit.
3. `dlmm-pro-open-position` with `--min-price` equal to `initialPrice` and `--amount-y 0` to fund it
   with the base token only.
4. `dlmm-pro-get-positions`: check `ranges[].amountX`, and after `dlmm-pro-lock-position` check
   `permanentLockedLiquidity` or `vestingLiquidity`.

Exit: `dlmm-pro-remove-liquidity --close`. A position with locked liquidity cannot close: omit
`--close` and use `dlmm-pro-claim-fees`.

Limit orders: `dlmm-pro-get-limit-orders` shows each price as `open`, `filling` or `filled`. Filled
orders pay out only on `dlmm-pro-cancel-limit-order`, which also returns the unfilled rest.

Rewards: initialize, then set the emission; before funding again, run
`dlmm-pro-withdraw-ineligible-rewards`. The CLI finds positions and orders by the NFT in the wallet,
so a delegate acts through the SDK.

## SDK

`@meteora-ag/dlmm-pro-sdk@0.3.1`. `wallet` is a `TransactionSigner` and amounts are `bigint` base
units. Send the `instructions` as described in [sdk.md](sdk.md). The client has the builders in
`pool`, `position`, `limitOrder` and `reward`, and the reads in `state`.

Sell `inputAmount` of token X:

```ts
import { DlmmProClient } from '@meteora-ag/dlmm-pro-sdk';

const client = new DlmmProClient(rpc);
const { tokenXMint, tokenYMint } = await client.state.fetchPool(pool);
const swapForY = true; // false buys token X with token Y
const { quote, tickArrays, tickArrayBitmapExtension } = await client.pool.quoteExactIn({
  pool,
  inputAmount,
  swapForY,
  swapper: wallet.address,
});
if (quote.amountLeft > 0n) {
  throw new Error('The pool has not enough liquidity for this amount');
}
const { instructions } = await client.pool.swap({
  pool,
  tokenXMint,
  tokenYMint,
  user: wallet,
  swapForY,
  tickArrays,
  tickArrayBitmapExtension,
  parameters: {
    inputAmount,
    minimumOutputAmount: (quote.transferFeeExcludedOutAmount * 99n) / 100n,
  },
});
```

Open a position in the shape of a curve and fund it:

```ts
import {
  buildLiquidityShape,
  encodeAddLiquidityByWeight,
  LiquidityLayout,
  multiplierFromAmounts,
  StrategyType,
} from '@meteora-ag/dlmm-pro-sdk';
import { generateKeyPairSigner } from '@solana/kit';

const { tokenXMint, tokenYMint, tickSpacing, tickCurrentId, sqrtPrice } =
  await client.state.fetchPool(pool);
const center = Math.floor(tickCurrentId / tickSpacing) * tickSpacing;
const { ranges } = buildLiquidityShape({
  strategy: StrategyType.Curve,
  layout: LiquidityLayout.Horizontal,
  maxRanges: 10,
  minTickId: center - 20 * tickSpacing,
  maxTickId: center + 20 * tickSpacing,
  tickSpacing,
  currentTickId: tickCurrentId,
});
const multiplier = multiplierFromAmounts({
  ranges,
  tickSpacing,
  currentTickId: tickCurrentId,
  currentSqrtPrice: sqrtPrice,
  amountX: maxAmountX,
  amountY: maxAmountY,
  mintX: null,
  mintY: null,
  epoch: 0n,
});

const nftMint = await generateKeyPairSigner();
const opening = await client.position.openPosition({
  pool,
  nftMint,
  owner: wallet.address,
  payer: wallet,
  tickRanges: ranges,
});
const deposit = await client.position.addLiquidityByWeight({
  pool,
  nftMint: nftMint.address,
  owner: wallet.address,
  signer: wallet,
  tokenXMint,
  tokenYMint,
  tickRanges: ranges,
  parameters: encodeAddLiquidityByWeight({ ranges, maxAmountX, maxAmountY, multiplier }),
});
const instructions = [...opening.instructions, ...deposit.instructions];
```

What the types do not show:

- A range is `[tickLowerId, tickUpperId)`. `buildLiquidityShape` takes the lower tick of the last
  column as `maxTickId`, and its `layout` defaults to `Vertical`, while Studio uses `Horizontal`.
- For a mint with a transfer fee, give `multiplierFromAmounts` the fetched mint and the current
  epoch.
- To claim, pass the `bitmap` and `tickRanges` of `position.getClaimableFees` to
  `position.claimFee`, and to `reward.claimReward` for each initialized reward. `closePosition`
  needs all of it claimed.
- A position with many ranges, or with ticks far apart, can pass the size of one transaction. Send
  the opening first, then the deposit.
- No read lists the positions of an owner. Take the Token 2022 NFTs of the wallet and look up
  `derivePosition` or `deriveLimitOrder` for each.
- A delegate needs a Token 2022 approval of amount 0 on the NFT account, plus its permissions from
  `updatePositionDelegatePermission` or `updateLimitOrderDelegatePermission`.

The package ships a function reference in `docs.md`.

## Errors

- `InvalidParameters` on a limit order: a bid is above the pool tick, or an ask is at or below it.
  Check the price with `dlmm-pro-get-pool`.
- `ExceededSlippage` on `dlmm-pro-compound-fees`: the range needs both tokens and the fees are in
  one. Use `dlmm-pro-claim-fees`, then `dlmm-pro-add-liquidity`.
- `PositionIsNotEmpty` on close: the position still holds liquidity, for example locked liquidity,
  or unclaimed fees or rewards.
- `InvalidRewardState`: the emission is still running, or unearned rewards of the last one are not
  withdrawn.
- `InvalidTokenOwnerProof` on a launch pool: the wallet holds none of one of the two tokens.
- `InvalidTokenBadge` or `UnsupportedMint`: the mint needs a token badge (quote-token fees with a
  quote other than SOL or USDC, or Token 2022 extensions beyond the supported ones).
