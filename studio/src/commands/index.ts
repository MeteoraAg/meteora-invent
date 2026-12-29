import type { Command } from '../core/command';
import { dammV2Commands } from './damm-v2';
import { dbcCommands } from './dbc';
import { dlmmCommands } from './dlmm';
import { dlmmProCommands } from './dlmm-pro';
import { lockCommands } from './lock';
import { walletCommands } from './wallet';
import { zapCommands } from './zap';

export const commands: Command[] = [
  ...walletCommands,
  ...dlmmProCommands,
  ...dlmmCommands,
  ...dammV2Commands,
  ...dbcCommands,
  ...lockCommands,
  ...zapCommands,
];
