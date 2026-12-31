# Fun Launch

A token launchpad on Meteora's Dynamic Bonding Curve: a board of tokens, a page to launch one, and a
page per token with a chart, trades, holders and a trade panel. A token trades on its bonding curve,
and in its DAMM v2 pool once it has graduated.

It uses Next.js, Tailwind CSS and `@solana/kit`.

## Run it

```bash
pnpm install
cp scaffolds/fun-launch/.env.example scaffolds/fun-launch/.env
pnpm scaffold dev
```

The site is at <http://localhost:3000>. It works on mainnet, and shows every DBC token until you set
a config of your own.

## Settings

| Variable                                                                                | What it is                                                                                     |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_RPC_URL`                                                                   | An RPC that accepts requests from browsers. The public mainnet RPC does not                    |
| `NEXT_PUBLIC_POOL_CONFIG_KEY`                                                           | The DBC config that new tokens launch with. The board then lists its tokens only               |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_PUBLIC_URL` | An S3-compatible bucket with public reads for token images and metadata, such as Cloudflare R2 |

Create the config with [Studio](../../studio/README.md). It sets the curve, the fees and who earns
them, and it cannot be changed later. Copy the `dbc-create-config` block of
`studio/config/dbc.jsonc` into a file, edit it, and run:

```bash
pnpm studio dbc-create-config --config my-config.jsonc --rpc <mainnet RPC> --send
```

## Where things are

| Path                            | What it does                                               |
| ------------------------------- | ---------------------------------------------------------- |
| `src/lib/site.ts`               | Name, description, RPC and config                          |
| `src/app/globals.css`           | Colors and type                                            |
| `src/lib/market.ts`             | Quotes and swaps, on the curve and on DAMM v2              |
| `src/lib/launch.ts`             | The fields of the launch form and their limits             |
| `src/lib/client.ts`             | The RPC client, the wallet, the priority fee               |
| `src/lib/market-data.ts`        | Prices, trades and holders, from the Jupiter data API      |
| `src/lib/storage.ts`            | Where images and metadata are stored                       |
| `src/lib/trusted-url.ts`        | The hosts that token images and metadata may load from     |
| `src/app/api/metadata/route.ts` | Receives the launch form and stores its image and metadata |

Token creators choose the URLs of their images and metadata, so the site loads them only from the
Jupiter image cache and your bucket. A token with an image elsewhere shows its first letter. To
trust another host, add it to `src/lib/trusted-url.ts`.

## Deploy it

On Vercel, set the root directory to `scaffolds/fun-launch` and add the variables above.
`S3_PUBLIC_URL` and variables that start with `NEXT_PUBLIC_` are built into the site, so redeploy
after you change one.

Before you open it to the public:

- Restrict the RPC key to your domain. Everyone can read it.
- Add rate limiting to `/api/metadata`. It writes to your bucket.
- Launch, buy and sell a token with a small amount.
