# Studio CLI

## Set up

```bash
git clone https://github.com/MeteoraAg/meteora-invent
cd meteora-invent
pnpm install
cp studio/.env.example studio/.env
pnpm studio generate-keypair
pnpm studio airdrop-sol
```

Run every command from the root of the repository. `pnpm studio list wallet` has the commands for
balances and for creating an SPL token. `generate-keypair` creates a wallet, saves its key as
`PRIVATE_KEY` in `studio/.env` and prints only the address. It never replaces a key. To use an
existing wallet, the user pastes its secret key there themselves.

`--keypair <file>` runs one command with another wallet, such as the creator of a pool.
`generate-keypair --keypair <file>` creates that file.

Settings come from the flag first, then the environment, then `studio/.env`.

| Setting      | Flag               | Environment             | Default          |
| ------------ | ------------------ | ----------------------- | ---------------- |
| RPC          | `--rpc`            | `RPC_URL`               | `devnet`         |
| Wallet       | `--keypair <file>` | `PRIVATE_KEY`           |                  |
| Priority fee | `--priority-fee`   | `PRIORITY_FEE_LAMPORTS` | `20000` lamports |

`--rpc` takes `mainnet`, `devnet`, `localnet` or a URL. The public endpoints are rate limited, and
sending on mainnet through them is unreliable: ask the user for an RPC URL of their own. It often
contains a key, so do not repeat it.

## Input

Every field of a command is a flag in kebab case, `--input-mint` for `inputMint`. Use flags for a
few scalar fields. For nested input, write a JSONC file with the command name as the key and pass it
with `--config`; flags override it.

```jsonc
{
  "dlmm-swap": {
    "pool": "<pool>",
    "inputMint": "So11111111111111111111111111111111111111112",
    "amountIn": "0.1",
  },
}
```

`studio/config/<product>.jsonc` has a commented example of every command. Copy the block you need
into a file of your own, since the examples are tracked by git. Pass amounts and prices as strings.

`--wallet <address>` reads or simulates for an address without its key, for example to list the
positions of another wallet. It cannot be combined with `--send`.

## Output

With `--json` the result goes to stdout and progress to stderr:

```json
{
  "command": "dlmm-swap",
  "network": "devnet",
  "input": { "pool": "...", "inputMint": "...", "amountIn": "0.1", "slippageBps": 100 },
  "result": {},
  "transactions": [
    {
      "label": "Swap",
      "status": "confirmed",
      "balanceChanges": { "SOL": "-0.100025", "...": "99.4" },
      "signature": "..."
    }
  ]
}
```

`input` is the full input, with the defaults filled in. Read it before the first `--send` of a
command that sets something permanent. `balanceChanges` is what the wallet pays and receives, by
mint, and its `SOL` includes the fees and the rent. A simulation has it too, so it is what to show
the user, and after `--send` what to report.

`status` is `confirmed` after `--send`, and `simulated` or `not simulated` without it. A transaction
that needs accounts from an earlier one cannot be simulated on its own, so it is `not simulated`:
tell the user that this part was not checked.

A failure prints `{ "error": { "code", "message" } }` instead. The exit code is 2 for
`INVALID_INPUT` and 1 for the rest.

| Code                 | Meaning and next step                                                                                                                             |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INVALID_INPUT`      | Nothing was sent. `issues` lists the fields to fix                                                                                                |
| `NOT_FOUND`          | The pool, position or file does not exist. Check the network first                                                                                |
| `RPC`                | The RPC or the Jito block engine did not answer                                                                                                   |
| `SIMULATION_FAILED`  | This transaction was not sent. `logs` has the program output                                                                                      |
| `TRANSACTION_FAILED` | It failed on-chain or expired. Read the state again before you retry                                                                              |
| `UNCONFIRMED`        | It may have been sent and can still land. Look up `signature` until it is confirmed or about two minutes have passed, and only then send it again |
| `COMMAND_FAILED`     | Anything else, described in `message`                                                                                                             |

When a command sends several transactions and one fails, `transactions` in the error lists those
that landed. Continue from the current state, for example with `dlmm-add-liquidity` on the position
that now exists, instead of running the whole command again.

## Transactions

Studio builds version 1 transactions, which hold up to 4,096 bytes, and packs the steps of a command
into as few as they fit in. A swap route that needs lookup tables falls back to version 0. Compute
limits come from a simulation, and SOL is wrapped and unwrapped for you. Wrapped SOL the wallet
already holds can be unwrapped with it, which shows in `balanceChanges`.

`--jito-tip <lamports>` sends the transactions of the command as one Jito bundle: they land in order
in one slot, or not at all. It works on mainnet only, for up to five transactions. Use it when a
command needs several transactions and a partial result would hurt, such as a launch with its first
liquidity. With a single transaction it only adds a cost. The tip is on top of the priority fee, and
the user decides on it.

## Try it on a fork

```bash
pnpm --filter @meteora-invent/studio localnet   # needs Surfpool, in a terminal of its own
pnpm studio airdrop-sol --rpc localnet --amount 100
```

[Surfpool](https://github.com/solana-foundation/surfpool) runs a local copy of mainnet with its
programs, pools and configs, and nothing on it has value. It is the best rehearsal for a mainnet
action: run the full flow there with `--rpc localnet --send`, then ask before you repeat it on
mainnet. It copies from the public RPC, so add `--rpc-url <mainnet RPC>` to `localnet` if it is
slow.
