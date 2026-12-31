import type { Instruction } from '@solana/kit';
import { sendingClient } from './client';

export async function send(instructions: Instruction[]): Promise<string> {
  const { context } = await sendingClient().sendTransaction(instructions);
  return context.signature;
}
