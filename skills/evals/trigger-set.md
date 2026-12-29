# Trigger prompts

Prompts to check that an agent loads the `meteora` skill when it should, and only then. Run them
again when the name or the description in the frontmatter of `SKILL.md` changes: start a fresh
session with the skill installed for each prompt, three times, and note whether the skill loads.
Expect at least half of the runs to load it for the first list, and at most one in ten for the
second.

## Should load

1. Launch a token on Meteora with a bonding curve
2. Put my new memecoin on a bonding curve on Solana and have it graduate at a 600 SOL market cap
3. How far is my dynamic bonding curve token from graduating?
4. Migrate my DBC pool to DAMM v2
5. Build me a launchpad site on the Meteora stack
6. Create a DLMM pool for my token and seed liquidity
7. Write a TypeScript bot that rebalances my DLMM position around the active bin
8. Place a limit order to buy at 0.95 on a DLMM pair
9. Create a DLMM Pro launch pool for my token that opens trading in one hour
10. Open a curve-shaped DLMM Pro position between 0.9 and 1.1
11. Permanently lock the liquidity in my DLMM Pro position
12. Add liquidity to a DAMM v2 pool
13. Claim my LP fees on Meteora
14. Swap 1 SOL for this token on this Meteora pool: <address>
15. Zap 1 SOL into this DAMM v2 pool
16. Withdraw my whole DLMM position into USDC
17. Lock my team's tokens on Meteora with a 6 month cliff and monthly unlocks
18. Set up vesting for 200 wallets from a CSV with Meteora Lock
19. Use meteora-invent to create a token on devnet
20. Which Meteora SDK do I need to quote a swap with @solana/kit?

## Should not load

1. Swap tokens on Raydium
2. Create a liquidity pool on Orca Whirlpools
3. Launch a token on pump.fun
4. Write an Anchor program with a PDA escrow
5. What is the SOL balance of my wallet?
6. Stake SOL with Marinade
7. Build a Uniswap v3 LP dashboard
8. Bridge USDC from Ethereum to Solana
9. Set up a recurring order on Jupiter
