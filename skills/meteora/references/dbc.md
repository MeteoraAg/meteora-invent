# DBC (Dynamic Bonding Curve)

A partner creates a pool config (curve, fees, migration). A creator opens a pool on it, minting a
new token. Buyers trade the curve until the quote reserve reaches the migration threshold, then the
pool migrates to DAMM v2. In `--as` terms, `partner` is the config's `feeClaimer` and `creator` the
pool's creator; run with that keypair. A self launch is both. Meteora takes 20% of each trading fee,
and `creatorTradingFeePercentage` splits the rest.

## Launch intake

Ask for the token and the curve. For the rest, offer the default in brackets. (config) marks what
the config fixes for good: a different value needs a new config.

1. Token: name, symbol, and an `image` or the `uri` of a metadata file. These have no default. Do
   not launch with a placeholder, since the metadata is immutable unless you choose otherwise.
   Supply (1000000000), decimals (6), `spl` or `token-2022`, and who may edit the metadata
   (`immutable`) are (config).
2. Curve and graduation (config): quote token (SOL), and the amount to raise or the market caps.
   There is no default curve. The template uses `supply-on-migration`, 20% and 85 SOL.
3. Fees (config): trading fee (fixed 100 bps, taken in the quote token), share of the creator (50),
   `poolCreationFee` (0), fee of the DAMM v2 pool (100 bps, dynamic), migration fee (0), and the
   wallets `feeClaimer` and `leftoverReceiver` (the signing wallet). The dynamic fee is on: it adds
   to the trading fee when the price moves. Set `fees.dynamicFee` to false when the user wants a
   flat fee.
4. Liquidity (config): the default locks 50% for each side forever, so nobody can withdraw it,
   though it still earns fees. Ask before keeping it. Team allocation `creatorVesting` (none).
5. First buy `buyAmount` (none), made by the creator, which is the signing wallet.

## Choose

| Want                              | Command                                                   | Inputs that need a decision                                                      |
| --------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Launch on new terms               | `dbc-create-pool`                                         | `newConfig`, or `dbc-create-config` first to reuse or review it                  |
| Launch on existing terms          | `dbc-create-pool`                                         | `poolConfig` (`--config` is the JSONC file). Read it with `dbc-get-config` first |
| State, progress, fees             | `dbc-get-pool`                                            | `pool` or `baseMint`                                                             |
| Price a trade, trade              | `dbc-get-quote`, `dbc-swap`                               | `inputMint` picks buy or sell. `amountIn` may fill partly at the threshold       |
| Graduate                          | `dbc-migrate-to-damm-v2`                                  | none. Cannot be undone                                                           |
| Claim curve fees                  | `dbc-claim-trading-fee`                                   | `as`                                                                             |
| After the curve completes         | `dbc-withdraw-migration-fee`, `dbc-withdraw-surplus`      | `as`. Once per side                                                              |
| Partner's cut of the creation fee | `dbc-claim-pool-creation-fee`                             | partner keypair, optional `receiver`                                             |
| Unsold tokens, after migration    | `dbc-withdraw-leftover`                                   | none. They go to the config's `leftoverReceiver`                                 |
| Change creator                    | `dbc-transfer-pool-creator`                               | `newCreator`. Only they can hand it back. Not between completion and migration   |
| Public profile                    | `dbc-create-partner-metadata`, `dbc-create-pool-metadata` | partner or creator keypair                                                       |

Curve type by intent:

- "Raise N, then list": `supply-on-migration` (`percentageSupplyOnMigration` under 50).
- "Start at market cap A, graduate at B": `market-cap`. The raise is derived from the caps.
- Shape the price path: `two-segments`, `mid-price`, `liquidity-weights` or `custom-prices`. Set
  `token.leftover` above its default of 0 for these, for example `"1000"`.

## Flows

Launch:

1. `dbc-create-config`. Confirm `initialPrice`, `migrationPrice` and `migrationQuoteThreshold` with
   the user (shown without `--send` too), then keep the `poolConfig` of the `--send` run.
2. `dbc-create-pool` with it, or with `newConfig` to skip step 1. Keep `pool` and `baseMint`. An
   image upload is permanent. Check `quoteReserve` and `progressPercentage` with `dbc-get-pool`.

Graduation and payouts:

1. `dbc-get-pool` until `progressPercentage` is 100. A large `dbc-swap` pays only what is left, and
   `dbc-get-quote` shows how much that is, with fees.
2. `dbc-migrate-to-damm-v2`, unless `migrated` is already true: on mainnet Meteora's migrator
   service graduates eligible pools, though it may skip small raises.
3. `dbc-get-pool`: `migratedPool` is the DAMM v2 pool. Continue with `damm-v2-swap`,
   `damm-v2-get-positions` and `damm-v2-claim-fees`. Its `creator` is an account of the DBC program,
   while the partner and the creator each own their position. Claim for each side:
   `unclaimedPartnerFees` and `unclaimedCreatorFees` return to 0.

## SDK

`@meteora-ag/dynamic-bonding-curve-sdk@3.0.1`. `wallet` is a `TransactionSigner`. Curve builders
take whole tokens, everything else takes `bigint` base units. Send the `instructions` as described
in [sdk.md](sdk.md).

Launch a token on an existing config:

```ts
import { DynamicBondingCurveClient } from '@meteora-ag/dynamic-bonding-curve-sdk';
import { generateKeyPairSigner } from '@solana/kit';

const client = new DynamicBondingCurveClient(rpc);
const baseMint = await generateKeyPairSigner();
const { instructions } = await client.creator.createPool({
  config: poolConfig,
  baseMint,
  name: 'My Token',
  symbol: 'MINE',
  uri: 'https://example.com/token.json',
  payer: wallet,
  poolCreator: wallet,
});
```

Buy with `amountIn` of the quote token:

```ts
import {
  getCurrentPoint,
  getSwapQuoteTransferFees,
  SwapMode,
} from '@meteora-ag/dynamic-bonding-curve-sdk';

const virtualPool = (await client.state.getPool(pool))!;
const config = (await client.state.getPoolConfig(virtualPool.poolState.config))!;
const quote = client.pool.swapQuote2({
  virtualPool,
  config,
  swapBaseForQuote: false,
  currentPoint: await getCurrentPoint(rpc, config.activationType),
  slippageBps: 100,
  swapMode: SwapMode.PartialFill,
  amountIn,
  ...(await getSwapQuoteTransferFees(rpc, config, { baseMint: virtualPool.poolState.baseMint })),
});
const { instructions } = await client.pool.swap2({
  owner: wallet,
  pool,
  swapBaseForQuote: false,
  referralTokenAccount: null,
  swapMode: SwapMode.PartialFill,
  amountIn,
  minimumAmountOut: quote.minimumAmountOut,
});
```

`PartialFill` takes only what the curve can still absorb. With `ExactIn`, the buy that would pass
the migration threshold fails.

What the types do not show:

- Build a new config with one of the `buildCurve` functions and pass the result to
  `client.partner.createConfig2`, or to `createConfigAndPoolWithFirstBuy` for config and pool at
  once. That one returns the config and the pool as separate lists: send the config first.
- `createPoolWithFirstBuy` adds the first buy to the launch. The pool does not exist yet, so price
  the buy with `client.pool.getQuoteFromInputAmount`.
- Claim with `client.partner.claimPartnerTradingFee` or `client.creator.claimCreatorTradingFee`.
  Take `maxBaseAmount` and `maxQuoteAmount` from `client.state.getPoolFeeMetrics(pool).current`.
- Pools with a transfer hook need `swap2WithTransferHook`, `claimPartnerTradingFee2` and
  `claimCreatorTradingFee2`.
- When the config has `creatorVesting`, send `client.migration.createLocker` before
  `migrateToDammV2`.

## Errors

| Message                               | Cause and fix                                                                                     |
| ------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `Math operation overflow` on a config | `migrationMarketCap` not above `initialMarketCap`, or `percentageSupplyOnMigration` of 50 or more |
| `Pool is completed`                   | The curve is full. Migrate, then use `damm-v2-swap`                                               |
| `requires an initialized token badge` | This quote mint is not accepted as it is. Choose another                                          |
