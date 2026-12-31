import { lockCommands } from './lock';
import { poolCommands } from './pool';
import { positionCommands } from './position';
import { rewardCommands } from './reward';
import { swapCommands } from './swap';

export const dammV2Commands = [
  ...poolCommands,
  ...swapCommands,
  ...positionCommands,
  ...lockCommands,
  ...rewardCommands,
];
