import {
  appendTransactionMessageInstructions,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  getSolanaErrorFromTransactionError,
  isTransactionMessageWithinSizeLimit,
  pipe,
  setTransactionMessageComputeUnitLimit,
  setTransactionMessageComputeUnitPrice,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  setTransactionMessageLoadedAccountsDataSizeLimit,
  setTransactionMessagePriorityFeeLamports,
  signTransactionMessageWithSigners,
  type Address,
  type AddressesByLookupTableAddress,
  type Base64EncodedWireTransaction,
  type Blockhash,
  type Instruction,
  type Signature,
  type TokenBalance,
  type TransactionError,
  type TransactionSigner,
} from '@solana/kit';
import { toUiAmount } from './amount';
import type { Context } from './context';
import { StudioError } from './errors';
import { addTip, checkBundleSize, sendBundle } from './jito';
import { SOL_DECIMALS } from './token';

export interface Step {
  label: string;
  instructions: Instruction[];
  /** The step uses accounts that an earlier step creates, so it cannot be simulated before that. */
  dependsOnPrevious?: boolean;
  lookupTables?: AddressesByLookupTableAddress;
}

export interface TransactionReport {
  label: string;
  status: 'simulated' | 'not simulated' | 'confirmed';
  computeUnits?: number;
  /** What the wallet received, or paid when negative, by mint and in token units. */
  balanceChanges?: Record<string, string>;
  signature?: Signature;
  explorer?: string;
}

export interface Lifetime {
  blockhash: Blockhash;
  lastValidBlockHeight: bigint;
}

interface Budget {
  computeUnits: number;
  loadedAccountsBytes: number;
}

interface Balances {
  preBalances: readonly bigint[] | null;
  postBalances: readonly bigint[] | null;
  preTokenBalances?: readonly TokenBalance[] | null;
  postTokenBalances?: readonly TokenBalance[] | null;
}

export interface SignedStep {
  step: Step;
  signature: Signature;
  wire: Base64EncodedWireTransaction;
}

const MAX_BUDGET: Budget = { computeUnits: 1_400_000, loadedAccountsBytes: 64 * 1024 * 1024 };
const LOADED_ACCOUNTS_PAGE = 32 * 1024;
const MAX_V1_ACCOUNTS = 64;
const MAX_INSTRUCTIONS = 64;
const POLL_INTERVAL_MS = 500;
const POLLS_PER_ATTEMPT = 4;

export async function sendSteps(context: Context, requested: Step[]): Promise<void> {
  if (requested.length === 0) {
    return;
  }
  const wallet = await context.wallet();
  const { settings } = context;
  const { jitoTipLamports } = settings;
  const steps = await packSteps(
    context,
    wallet,
    jitoTipLamports === undefined
      ? requested
      : await addTip(context, wallet, requested, jitoTipLamports)
  );
  if (jitoTipLamports !== undefined) {
    checkBundleSize(steps);
  }

  if (!settings.send) {
    for (const step of steps) {
      if (step.dependsOnPrevious) {
        context.transactions.push({ label: step.label, status: 'not simulated' });
        continue;
      }
      context.log(`Simulating: ${step.label}`);
      const { computeUnits, balanceChanges } = await simulate(context, wallet, step);
      context.transactions.push({
        label: step.label,
        status: 'simulated',
        computeUnits,
        balanceChanges,
      });
    }
    return;
  }

  if (jitoTipLamports !== undefined) {
    await sendBundle(context, wallet, steps);
    return;
  }

  for (const step of steps) {
    context.log(`Sending: ${step.label}`);
    const lifetime = await fetchLifetime(context);
    const signed = await signStep(
      context,
      wallet,
      step,
      lifetime,
      await estimate(context, wallet, step)
    );
    await confirm(context, signed, lifetime);
    context.transactions.push(await confirmedReport(context, wallet.address, signed));
  }
}

/**
 * Packs the steps into as few transactions as they fit in. Each lands as a whole, and a dry run can
 * simulate the steps in it that depend on each other.
 */
export async function packSteps(
  context: Context,
  wallet: TransactionSigner,
  steps: Step[]
): Promise<Step[]> {
  const groups: Step[][] = [];
  for (const step of steps) {
    const group = groups.at(-1);
    // Only a transaction that needs no earlier one can be simulated, which is what tells whether
    // the pack stays within the compute limit.
    const canJoin =
      group &&
      !group[0]!.dependsOnPrevious &&
      (groups.length === 1 || !step.dependsOnPrevious) &&
      fitsInV1(wallet, merge([...group, step]).instructions);
    if (canJoin) {
      group.push(step);
    } else {
      groups.push([step]);
    }
  }
  const packed = await Promise.all(
    groups.map(async (group) => {
      if (group.length === 1) {
        return group;
      }
      const merged = merge(group);
      return (await fitsInLimits(context, wallet, merged)) ? [merged] : group;
    })
  );
  return packed.flat();
}

const merge = (steps: Step[]): Step => ({
  label: steps.map(({ label }) => label).join(', '),
  instructions: steps.flatMap(({ instructions }) => instructions),
  lookupTables: Object.assign({}, ...steps.map(({ lookupTables }) => lookupTables)),
});

async function fitsInLimits(
  context: Context,
  wallet: TransactionSigner,
  step: Step
): Promise<boolean> {
  try {
    await simulate(context, wallet, step);
    return true;
  } catch (error) {
    if (error instanceof StudioError && error.details?.exceedsLimits) {
      return false;
    }
    throw error;
  }
}

export async function fetchLifetime({ rpc }: Context): Promise<Lifetime> {
  const { value } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
  return value;
}

export async function signStep(
  context: Context,
  wallet: TransactionSigner,
  step: Step,
  lifetime: Lifetime,
  budget: Budget = MAX_BUDGET
): Promise<SignedStep> {
  const message = buildMessage(
    wallet,
    step,
    lifetime,
    budget,
    context.settings.priorityFeeLamports
  );
  const transaction = await signTransactionMessageWithSigners(message);
  return {
    step,
    signature: getSignatureFromTransaction(transaction),
    wire: getBase64EncodedWireTransaction(transaction),
  };
}

/** The limits a simulation measures, with 20% more compute units for state that moves before landing. */
export async function estimate(
  context: Context,
  wallet: TransactionSigner,
  step: Step
): Promise<Budget> {
  const { computeUnits, loadedAccountsBytes } = await simulate(context, wallet, step);
  return {
    computeUnits: Math.min(Math.ceil(computeUnits * 1.2), MAX_BUDGET.computeUnits),
    loadedAccountsBytes:
      Math.ceil(loadedAccountsBytes / LOADED_ACCOUNTS_PAGE) * LOADED_ACCOUNTS_PAGE ||
      MAX_BUDGET.loadedAccountsBytes,
  };
}

async function simulate(context: Context, wallet: TransactionSigner, step: Step) {
  const { rpc, settings } = context;
  const message = buildMessage(
    wallet,
    step,
    await fetchLifetime(context),
    MAX_BUDGET,
    settings.priorityFeeLamports
  );
  const { value } = await rpc
    .simulateTransaction(getBase64EncodedWireTransaction(compileTransaction(message)), {
      encoding: 'base64',
      commitment: 'confirmed',
      replaceRecentBlockhash: true,
      sigVerify: false,
    })
    .send();
  if (value.err) {
    throw new StudioError(
      'SIMULATION_FAILED',
      `${step.label} fails in simulation: ${explainFailure(value.err, value.logs)}`,
      {
        logs: value.logs,
        ...(exceedsLimits(value.err, value.unitsConsumed) ? { exceedsLimits: true } : {}),
      }
    );
  }
  return {
    computeUnits: Number(value.unitsConsumed ?? 0n),
    loadedAccountsBytes: value.loadedAccountsDataSize ?? 0,
    balanceChanges: toBalanceChanges(wallet.address, value),
  };
}

/** The wallet pays for every transaction, so its SOL comes first. It includes the fees and the rent. */
function toBalanceChanges(
  wallet: Address,
  { preBalances, postBalances, preTokenBalances, postTokenBalances }: Balances
): Record<string, string> | undefined {
  if (!preBalances || !postBalances) {
    return undefined;
  }
  const changes: Record<string, { amount: bigint; decimals: number }> = {
    SOL: { amount: postBalances[0]! - preBalances[0]!, decimals: SOL_DECIMALS },
  };
  const add = (balances: readonly TokenBalance[] | null | undefined, sign: bigint) => {
    for (const { mint, owner, uiTokenAmount } of balances ?? []) {
      if (owner === wallet) {
        const change = (changes[mint] ??= { amount: 0n, decimals: uiTokenAmount.decimals });
        change.amount += sign * BigInt(uiTokenAmount.amount);
      }
    }
  };
  add(preTokenBalances, -1n);
  add(postTokenBalances, 1n);
  return Object.fromEntries(
    Object.entries(changes)
      .filter(([, { amount }]) => amount !== 0n)
      .map(([mint, { amount, decimals }]) => [mint, toUiAmount(amount, decimals)])
  );
}

/** Builds a v1 message, or a v0 message with lookup tables when a swap route does not fit in v1. */
function buildMessage(
  wallet: TransactionSigner,
  { instructions, lookupTables }: Step,
  lifetime: Lifetime,
  { computeUnits, loadedAccountsBytes }: Budget,
  priorityFeeLamports: bigint
) {
  const needsLookupTables =
    Object.keys(lookupTables ?? {}).length > 0 && !fitsInV1(wallet, instructions);
  if (!needsLookupTables) {
    return pipe(
      createTransactionMessage({ version: 1 }),
      (m) => setTransactionMessageFeePayerSigner(wallet, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
      (m) => appendTransactionMessageInstructions(instructions, m),
      (m) => setTransactionMessageComputeUnitLimit(computeUnits, m),
      (m) => setTransactionMessageLoadedAccountsDataSizeLimit(loadedAccountsBytes, m),
      (m) => setTransactionMessagePriorityFeeLamports(priorityFeeLamports, m)
    );
  }
  return pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(wallet, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
    (m) => setTransactionMessageComputeUnitLimit(computeUnits, m),
    (m) => setTransactionMessageLoadedAccountsDataSizeLimit(loadedAccountsBytes, m),
    (m) =>
      setTransactionMessageComputeUnitPrice(
        (priorityFeeLamports * 1_000_000n) / BigInt(computeUnits),
        m
      ),
    (m) => compressTransactionMessageUsingAddressLookupTables(m, lookupTables!)
  );
}

function fitsInV1(wallet: TransactionSigner, instructions: Instruction[]): boolean {
  if (instructions.length > MAX_INSTRUCTIONS) {
    return false;
  }
  const accounts = instructions.flatMap(({ programAddress, accounts = [] }) => [
    programAddress,
    ...accounts.map((account) => account.address),
  ]);
  if (new Set([wallet.address, ...accounts]).size > MAX_V1_ACCOUNTS) {
    return false;
  }
  return isTransactionMessageWithinSizeLimit(
    pipe(
      createTransactionMessage({ version: 1 }),
      (m) => setTransactionMessageFeePayerSigner(wallet, m),
      (m) => appendTransactionMessageInstructions(instructions, m)
    )
  );
}

/** Rebroadcasts the transaction until it is confirmed, fails, or its blockhash expires. */
async function confirm(
  context: Context,
  { step, signature, wire }: SignedStep,
  lifetime: Lifetime
) {
  await pollUntilExpired(context, step.label, signature, lifetime, () =>
    context.rpc
      .sendTransaction(wire, { encoding: 'base64', skipPreflight: true, maxRetries: 0n })
      .send()
  );
}

/**
 * Returns once the signature is confirmed. An error leaves the outcome open even when it comes from
 * the first `attempt`, because the request can have arrived without its answer coming back.
 */
export async function pollUntilExpired(
  context: Context,
  label: string,
  signature: Signature,
  { lastValidBlockHeight }: Lifetime,
  attempt: () => Promise<unknown>
) {
  try {
    await attempt();
    for (;;) {
      for (let poll = 0; poll < POLLS_PER_ATTEMPT; poll++) {
        await sleep(POLL_INTERVAL_MS);
        if (await isConfirmed(context, label, signature)) {
          return;
        }
      }
      const height = await context.rpc.getBlockHeight({ commitment: 'confirmed' }).send();
      if (height > lastValidBlockHeight) {
        break;
      }
      // The first attempt can still land when a repeat is refused, for example by a rate limit.
      await attempt().catch(() => undefined);
    }
    // It may have landed in the last valid block, after the check above.
    if (await isConfirmed(context, label, signature)) {
      return;
    }
  } catch (error) {
    if (error instanceof StudioError && error.code === 'TRANSACTION_FAILED') {
      throw error;
    }
    throw new StudioError(
      'UNCONFIRMED',
      `${label} may have been sent, its status is unknown: ${(error as Error).message}. Look up the signature before you send it again`,
      { signature }
    );
  }
  throw new StudioError(
    'TRANSACTION_FAILED',
    `${label} did not land before its blockhash expired. Raise the fee or the tip and try again`,
    { signature }
  );
}

async function isConfirmed(
  { rpc }: Context,
  label: string,
  signature: Signature
): Promise<boolean> {
  const { value } = await rpc.getSignatureStatuses([signature]).send();
  const status = value[0];
  if (status?.err) {
    throw new StudioError(
      'TRANSACTION_FAILED',
      `${label} failed on-chain: ${explainFailure(status.err)}`,
      { signature }
    );
  }
  return status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized';
}

export async function confirmedReport(
  { rpc, network }: Context,
  wallet: Address,
  { step, signature }: SignedStep
): Promise<TransactionReport> {
  // The transaction has landed: failing to read it back must not turn it into an error.
  const transaction = await rpc
    .getTransaction(signature, {
      commitment: 'confirmed',
      encoding: 'json',
      maxSupportedTransactionVersion: 1,
    })
    .send()
    .catch(() => null);
  const meta = transaction?.meta;
  const cluster = network === 'mainnet' ? '' : `?cluster=${network}`;
  return {
    label: step.label,
    status: 'confirmed',
    computeUnits: meta ? Number(meta.computeUnitsConsumed ?? 0n) : undefined,
    balanceChanges: meta ? toBalanceChanges(wallet, meta) : undefined,
    signature,
    explorer:
      network === 'localnet' ? undefined : `https://explorer.solana.com/tx/${signature}${cluster}`,
  };
}

/** Whether the transaction needs more compute units or inner instructions than one may use. */
const exceedsLimits = (error: TransactionError, unitsConsumed: bigint | undefined) =>
  Number(unitsConsumed) >= MAX_BUDGET.computeUnits ||
  (typeof error === 'object' &&
    'InstructionError' in error &&
    error.InstructionError[1] === 'MaxInstructionTraceLengthExceeded');

/** Prefers the message a program logged over the bare error code of the transaction. */
function explainFailure(error: TransactionError, logs?: readonly string[] | null): string {
  if (error === 'AccountNotFound') {
    return 'the wallet has no SOL. A simulation needs a funded wallet too';
  }
  const programMessage = logs
    ?.map((line) => /Error Code: (\w+)\..*Error Message: (.+?)\.?$/.exec(line))
    .findLast((match) => match);
  if (programMessage) {
    return `${programMessage[2]} (${programMessage[1]})`;
  }
  const log = logs?.findLast((line) => /^Program log: (Error|.*insufficient)/i.test(line));
  const { message } = getSolanaErrorFromTransactionError(error);
  return log ? `${log.replace('Program log: ', '')} (${message})` : message;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
