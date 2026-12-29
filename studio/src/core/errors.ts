export type ErrorCode =
  | 'COMMAND_FAILED'
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'RPC'
  | 'SIMULATION_FAILED'
  | 'TRANSACTION_FAILED'
  | 'UNCONFIRMED';

export class StudioError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'StudioError';
  }
}

export const invalidInput = (message: string, details?: Record<string, unknown>) =>
  new StudioError('INVALID_INPUT', message, details);

export const notFound = (message: string) => new StudioError('NOT_FOUND', message);
