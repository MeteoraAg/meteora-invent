import { createToken, createWallet, type Wallet } from '../harness';

export async function createTokenWallet() {
  const wallet = await createWallet();
  const mint = await createToken(wallet, 'LOCK');
  return { wallet, mint };
}

export const now = () => Math.floor(Date.now() / 1000);

/** A schedule with its cliff and 2 of its 4 periods in the past. */
export const startedSchedule = () => ({
  startTime: now() - 2 * 86_400 - 3_600,
  period: 86_400,
  numberOfPeriods: 4,
});

export async function balanceOf(wallet: Wallet, mint: string) {
  const { result } = await wallet.run('get-balances');
  const token = result.tokens.find((candidate: { mint: string }) => candidate.mint === mint);
  return (token?.amount ?? '0') as string;
}
