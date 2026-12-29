import type { Instruction } from '@solana/kit';
import { sendingClient } from './client';

/** Asks the wallet to sign, sends the transaction and waits until it is confirmed. */
export async function send(instructions: Instruction[]): Promise<string> {
  const { context } = await sendingClient().sendTransaction(instructions);
  return context.signature;
}
