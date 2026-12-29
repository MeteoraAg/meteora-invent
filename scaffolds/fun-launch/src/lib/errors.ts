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
  // An RPC rejects and cancels too, so only the errors of the wallet count.
  if (
    causes.some((cause) => !isSolanaError(cause) && /reject|declin|cancel/i.test(cause.message))
  ) {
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

/** What an RPC answers to a wrong URL, to a key that does not allow this site, or to any browser. */
const REFUSED_STATUSES = [401, 403, 404, 405];

/** The reason a read failed. */
export function describeLoadError(error: Error): string {
  if (
    isSolanaError(error, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR) &&
    REFUSED_STATUSES.includes(error.context.statusCode)
  ) {
    return `The RPC endpoint refused the request with HTTP ${error.context.statusCode}. Check the URL and the key in NEXT_PUBLIC_RPC_URL, and that the key allows requests from this site.`;
  }
  return error.message;
}
