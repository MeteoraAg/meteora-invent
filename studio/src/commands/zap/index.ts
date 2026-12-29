import { limitOrderCommands } from './limit-order';
import { rebalanceCommands } from './rebalance';
import { zapInDammV2 } from './zap-in-damm-v2';
import { zapInDlmm } from './zap-in-dlmm';
import { zapInDlmmPro } from './zap-in-dlmm-pro';
import { zapOutCommands } from './zap-out';

export const zapCommands = [
  zapInDammV2,
  zapInDlmm,
  zapInDlmmPro,
  ...zapOutCommands,
  ...rebalanceCommands,
  ...limitOrderCommands,
];
