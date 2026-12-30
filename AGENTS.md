# Meteora Invent

A pnpm workspace:

- `studio`: the command line for Meteora's programs. `src/core` has what every command shares,
  `src/commands/<product>` the commands, `config` a commented example of every input.
- `scaffolds/fun-launch`: a launchpad site, Next.js with the App Router.
- `skills/meteora`: the agent skill. Its commands and SDK versions have to match `studio`.
- `packages/config`: shared ESLint, Prettier and TypeScript settings.

To act on Meteora or to write code against its SDKs, read `skills/meteora/SKILL.md` first.

## Never do this without being asked

- Run a command with `--send`, on any network but `localnet`.
- Read or print `.env` or a keypair file.
- Add a package to `minimumReleaseAgeExclude` in `pnpm-workspace.yaml`.

`studio/.env` can hold the key of a real wallet. When you try a command, pass a wallet and a network
of your own: `PRIVATE_KEY= pnpm studio <command> --rpc localnet --keypair <file>`. The empty
`PRIVATE_KEY` makes a command without `--keypair` fail instead of using that wallet.
`pnpm studio generate-keypair --keypair <file>` creates the file.

## Check your work

```bash
pnpm format && pnpm lint && pnpm type-check && pnpm test && pnpm skills:check
pnpm build                                          # after a change to the scaffold
pnpm --filter @meteora-invent/studio localnet       # a fork of mainnet, in the background
pnpm --filter @meteora-invent/studio test:localnet  # after a change to a command
```

By default the fork copies from the public RPC, which is too slow for the whole suite. Ask for an
RPC URL and pass it to `localnet` as `--rpc-url <url>`, or test one product at a time.

Pass a path to test one product: `node --import tsx --test tests/localnet/dlmm/pool.test.ts` in
`studio`.

## Add or change a command

1. Define it with `defineCommand` in `src/commands/<product>`. Its name starts with the product, and
   every input field has a description, because `--help` and `schema` are generated from them.
2. Take amounts and prices as decimal strings in token units with the helpers of `core/schema.ts`.
   Convert with `core/amount.ts`, never through a `number`.
3. Pass steps to `context.send`. It simulates or sends, packs steps, sets the budget and the fees,
   and handles Jito, so a command does none of that. Mark a step that needs accounts of an earlier
   one with `dependsOnPrevious`.
4. Return what the user needs next: addresses, and amounts in token units.
5. Throw `invalidInput` or `notFound` with a message that says what to do. Leave checks that the
   program makes to the simulation.
6. Add an example to `config/<product>.jsonc`, a test in `tests/localnet/<product>`, and the choice
   or the trap an agent has to know to `skills/meteora/references/<product>.md`.

Commands are for users of the programs. Do not add instructions of operators or admins.

## Style

- `@solana/kit` only. No `@solana/web3.js`, Anchor or `BN`, and no second helper for what an SDK or
  Kit exports.
- Comments say why, where the code cannot. No headers, no restating the code, no commented-out code.
- Every read in the scaffold has a loading, an error with a retry, and an empty state.
- Next.js ships its documentation in `scaffolds/fun-launch/node_modules/next/dist/docs`. Read the
  guide before you use an API, since it changes between versions.
- Texts are short and plain, in US English, without emoji and em-dashes. Product names: DLMM, DLMM
  Pro, DAMM v2, DBC, Meteora Lock, Zap.
