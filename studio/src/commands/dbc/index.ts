import { configCommands } from './config';
import { feeCommands } from './fees';
import { migrationCommands } from './migration';
import { poolCommands } from './pool';

export const dbcCommands = [
  ...configCommands,
  ...poolCommands,
  ...migrationCommands,
  ...feeCommands,
];
