# Contributing

## Set up

You need Node.js 22.12 or later and pnpm 10 or later.

```bash
git clone https://github.com/MeteoraAg/meteora-invent.git
cd meteora-invent
pnpm install
```

## Make a change

[AGENTS.md](AGENTS.md) has the layout of the repository, how to add a command, the code style and
the checks to run. It applies to people and agents alike.

Test a change to Studio on a local fork of mainnet, as described in the
[Studio README](studio/README.md#test-on-a-fork). CI does not run those tests, so say in the pull
request which ones you ran. Never test with a wallet that holds funds you need.

New versions of dependencies have to be a week old before pnpm installs them. If you need one
sooner, explain why in the pull request.

## Open a pull request

- Branch from `main`, and keep one topic per pull request.
- Name commits and the pull request after
  [Conventional Commits](https://www.conventionalcommits.org), such as `feat: add dlmm-swap` or
  `fix: count transfer fees in the quote`.
- Describe what changes for the user, and add a screenshot for a change to the scaffold.

Report a security issue in a Meteora program through the
[security page](https://docs.meteora.ag/resources/security/overview), not in a public issue.
