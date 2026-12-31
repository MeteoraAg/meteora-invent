# Studio

A command line for user actions on DLMM Pro, DLMM, DAMM v2, the Dynamic Bonding Curve, Meteora Lock
and Zap.

## Set up

From the root of the repository:

```bash
pnpm install
cp studio/.env.example studio/.env
pnpm studio generate-keypair
pnpm studio airdrop-sol
```

`generate-keypair` creates a wallet and saves its key as `PRIVATE_KEY` in `studio/.env`. To use a
wallet you already have, paste its secret key there instead. Devnet is the default network.

| Setting      | In `.env`               | Flag for one command | Default          |
| ------------ | ----------------------- | -------------------- | ---------------- |
| Wallet       | `PRIVATE_KEY`           | `--keypair <file>`   |                  |
| RPC          | `RPC_URL`               | `--rpc`              | `devnet`         |
| Priority fee | `PRIORITY_FEE_LAMPORTS` | `--priority-fee`     | `20000` lamports |

`--rpc` takes `mainnet`, `devnet`, `localnet` or a URL. Use an RPC of your own on mainnet, because
the public one is rate limited.

`--keypair` runs one command with another wallet, such as the creator of a pool. Create its file
with `pnpm studio generate-keypair --keypair <file>`.

## Find a command

```bash
pnpm studio list                      # all commands
pnpm studio list damm-v2              # the commands of one product
pnpm studio damm-v2-swap --help       # the options of a command
pnpm studio schema damm-v2-swap       # its input as JSON Schema
```

## Run it

Pass the input as flags, or as a JSONC file with the name of the command as the key. Flags override
the file.

```bash
pnpm studio damm-v2-swap --pool <pool> --input-mint <mint> --amount-in 0.1
pnpm studio damm-v2-create-pool --config my-pool.jsonc
```

[`config`](config) has a commented example for every command. Amounts are in token units, and prices
are in quote token per base token.

A command that changes state simulates its transactions and shows what the wallet would pay and
receive. Add `--send` to send them. The new addresses in a simulation are placeholders, so use the
ones from the run with `--send`.

`--wallet <address>` reads or simulates for a wallet without its key.

## In scripts

`--json` prints the result to stdout as JSON, with the progress on stderr:

```bash
pnpm studio dlmm-get-pool --pool <pool> --json | jq .result.price
```

An error has a `code` and a `message`. The exit code is 2 for invalid input and 1 for every other
error. If an error lists `transactions`, those with the status `confirmed` have landed.
`UNCONFIRMED` means that a transaction may have been sent and can still land: look up its signature
before you send it again.

## Transactions

Studio sends version 1 transactions and packs the steps of a command into as few as they fit in.
Swap routes that need lookup tables use version 0.

`--jito-tip <lamports>` sends the transactions of a command as one Jito bundle on mainnet. They land
together and in order, or not at all.

## Keep the proofs of a root escrow

`lock-create-root-escrow` writes a file with the recipients and their proofs. The chain only stores
a hash of it, and without the file nobody can open the locks. Back it up before you fund the root
escrow.

## Test on a fork

[Surfpool](https://github.com/solana-foundation/surfpool) runs a local copy of mainnet with its
programs and pools:

```bash
pnpm --filter @meteora-invent/studio localnet --rpc-url <mainnet RPC>   # keep it running
pnpm studio airdrop-sol --rpc localnet --amount 100
```

Without `--rpc-url` it copies from the public RPC. That is enough for a few commands or the tests of
one product, but too slow for all of them.

With the fork running, the localnet tests go through every product with new wallets:

```bash
pnpm --filter @meteora-invent/studio test:localnet
```
