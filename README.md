# Meteora Invent

Tools to build on [Meteora](https://meteora.ag), the liquidity layer of Solana.

- [`studio`](studio): a command line for user actions on DLMM Pro, DLMM, DAMM v2, the Dynamic
  Bonding Curve, Meteora Lock and Zap.
- [`scaffolds/fun-launch`](scaffolds/fun-launch): a token launchpad site to start from.
- [`skills/meteora`](skills/meteora): an [Agent Skill](https://agentskills.io) that teaches coding
  agents to use both, and to write code with the Meteora SDKs.

Everything is built on [`@solana/kit`](https://github.com/anza-xyz/kit) and sends version 1
transactions, or version 0 where version 1 is not supported.

## Quick start

You need [Node.js](https://nodejs.org) 22.12 or later and [pnpm](https://pnpm.io) 10 or later.

```bash
git clone https://github.com/MeteoraAg/meteora-invent.git
cd meteora-invent
pnpm install
cp studio/.env.example studio/.env
```

Create a wallet, get devnet SOL, and look around:

```bash
pnpm studio generate-keypair
pnpm studio airdrop-sol
pnpm studio list
```

A command that changes state only simulates its transactions until you add `--send`:

```bash
pnpm studio create-token --name "My Token" --symbol MINE --uri https://example.com/token.json
pnpm studio create-token --name "My Token" --symbol MINE --uri https://example.com/token.json --send
```

The [Studio README](studio/README.md) explains the settings, the config files and Jito bundles, and
the [scaffold README](scaffolds/fun-launch/README.md) how to run and deploy the site.

## Use it with an agent

Agents that work in this repository start from [AGENTS.md](AGENTS.md). To use the skill in other
projects, copy it into the skills folder of your agent:

```bash
mkdir -p ~/.claude/skills && cp -R skills/meteora ~/.claude/skills   # Claude Code
mkdir -p ~/.agents/skills && cp -R skills/meteora ~/.agents/skills   # Other agents with skills
```

Then ask for what you want, such as "launch a token on Meteora that graduates at 85 SOL". The skill
has the agent simulate first and ask you before it sends anything.

## Documentation

The products and the programs are documented at [docs.meteora.ag](https://docs.meteora.ag). To
change something here, read [CONTRIBUTING.md](CONTRIBUTING.md).
