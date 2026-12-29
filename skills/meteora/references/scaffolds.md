# Launchpad site

`scaffolds/fun-launch` in [meteora-invent](https://github.com/MeteoraAg/meteora-invent) is a token
launchpad to build on: a board of tokens, a page to launch one, and a page per token with a chart,
trades, holders and a trade panel. It uses Next.js with the App Router, Tailwind CSS and
`@solana/kit`. Tokens trade on their bonding curve, and in their DAMM v2 pool after they graduate.

## Set up

1. Create the DBC config that every token of the site launches with. It sets the curve, the fees and
   who earns them, and it is permanent, so go through the intake in [dbc.md](dbc.md) with the user.
   Send it on mainnet with `dbc-create-config` and keep the `poolConfig` it prints.
2. Create an S3-compatible bucket with public reads, such as Cloudflare R2, for images and metadata.
3. Copy `.env.example` to `.env` in `scaffolds/fun-launch` and fill it in. `NEXT_PUBLIC_RPC_URL` has
   to be an endpoint that accepts requests from browsers.
4. Run `pnpm scaffold dev` from the root and open `http://localhost:3000`.

The board shows the tokens of the config. Without `NEXT_PUBLIC_POOL_CONFIG_KEY` it shows every DBC
token and launching is off, which is enough to look at the design.

## Where to change what

| To change                                  | Edit                                                  |
| ------------------------------------------ | ----------------------------------------------------- |
| Name, description, RPC and config          | `src/lib/site.ts`                                     |
| Colors, type and corner radius             | The theme in `src/app/globals.css`                    |
| The launch form and its limits             | `src/components/launch-form.tsx`, `src/lib/launch.ts` |
| Quotes and swaps                           | `src/lib/market.ts`, `src/components/trade-panel.tsx` |
| Priority fee and transaction version       | `src/lib/client.ts`                                   |
| Where prices, trades and holders come from | `src/lib/market-data.ts`                              |
| Where images and metadata are stored       | `src/lib/storage.ts`, `src/app/api/metadata/route.ts` |

Every read is a query, in `src/lib/queries.ts` or next to its component, and has a loading, an error
and an empty state. Keep that for new data.

Before the site goes live, add rate limiting to the metadata route, restrict the RPC key to the
domain, and test a launch, a buy and a sell with a small amount.
