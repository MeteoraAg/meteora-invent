import { CP_AMM_ERROR__EXCEEDED_SLIPPAGE } from '@meteora-ag/cp-amm-sdk';
import { DYNAMIC_BONDING_CURVE_ERROR__EXCEEDED_SLIPPAGE } from '@meteora-ag/dynamic-bonding-curve-sdk';
import {
  isSolanaError,
  SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM,
  SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR,
} from '@solana/kit';

const SLIPPAGE_ERRORS: number[] = [
  CP_AMM_ERROR__EXCEEDED_SLIPPAGE,
  DYNAMIC_BONDING_CURVE_ERROR__EXCEEDED_SLIPPAGE,
];

function causesOf(error: unknown): Error[] {
  const causes: Error[] = [];
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    causes.push(cause);
  }
  return causes;
}

/** The reason a transaction failed, in words for the person who sent it. */
export function describeSendError(error: unknown): string {
  const causes = causesOf(error);
  if (causes.some(({ message }) => /reject|declin|cancel/i.test(message))) {
    return 'You declined the transaction in your wallet';
  }
  const programError = causes.find((cause) =>
    isSolanaError(cause, SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM)
  );
  if (programError && SLIPPAGE_ERRORS.includes(programError.context.code)) {
    return 'The price moved more than your slippage allows. Try again, or raise the slippage';
  }
  return causes.at(-1)?.message ?? 'The transaction failed';
}

/** The reason a read failed. Public RPC endpoints refuse requests from browsers with a 403. */
export function describeLoadError(error: Error): string {
  if (
    isSolanaError(error, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR) &&
    error.context.statusCode === 403
  ) {
    return 'The RPC endpoint refused the request. Set NEXT_PUBLIC_RPC_URL to an endpoint of your own.';
  }
  return error.message;
}
