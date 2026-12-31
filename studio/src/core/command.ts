import type { z } from 'zod';
import type { Context } from './context';

export type Product = 'wallet' | 'dlmm-pro' | 'dlmm' | 'damm-v2' | 'dbc' | 'lock' | 'zap';

export interface Command<Input extends z.ZodObject = z.ZodObject> {
  name: string;
  product: Product;
  summary: string;
  access: 'read' | 'write';
  input: Input;
  run(context: Context, input: z.output<Input>): Promise<unknown>;
}

export function defineCommand<Input extends z.ZodObject>(command: Command<Input>): Command {
  return command as unknown as Command;
}
