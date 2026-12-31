import { escrowCommands } from './escrow';
import { rootEscrowCommands } from './root-escrow';

export const lockCommands = [...escrowCommands, ...rootEscrowCommands];
