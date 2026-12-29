import { address, type TransactionSigner } from '@solana/kit';
import { getTransferSolInstruction } from '@solana-program/system';
import type { Context } from './context';
import { invalidInput, StudioError } from './errors';
import {
  confirmedReport,
  estimate,
  fetchLifetime,
  pollUntilExpired,
  signStep,
  type Step,
} from './transaction';

const BLOCK_ENGINE_URL = 'https://mainnet.block-engine.jito.wtf/api/v1';
const MAX_BUNDLE_SIZE = 5;
const MIN_TIP_LAMPORTS = 1_000n;

/** Adds the tip to the last step, so that it lands with what it pays for. */
export async function addTip(
  { network }: Context,
  wallet: TransactionSigner,
  steps: Step[],
  tipLamports: bigint
): Promise<Step[]> {
  if (network !== 'mainnet') {
    throw invalidInput(`Jito bundles only land on mainnet, the RPC is on ${network}`);
  }
  if (tipLamports < MIN_TIP_LAMPORTS) {
    throw invalidInput(`The minimum Jito tip is ${MIN_TIP_LAMPORTS} lamports`);
  }
  const tipAccounts = await request<string[]>('getTipAccounts', []);
  const tip = getTransferSolInstruction({
    source: wallet,
    destination: address(tipAccounts[Math.floor(Math.random() * tipAccounts.length)]!),
    amount: tipLamports,
  });
  const last = steps.at(-1)!;
  return steps.with(-1, { ...last, instructions: [...last.instructions, tip] });
}

export function checkBundleSize(steps: Step[]) {
  if (steps.length > MAX_BUNDLE_SIZE) {
    throw invalidInput(
      `This takes ${steps.length} transactions and a Jito bundle holds ${MAX_BUNDLE_SIZE}. Run it without --jito-tip`
    );
  }
}

/** Sends the steps as one bundle: they land in the same slot and in order, or not at all. */
export async function sendBundle(
  context: Context,
  wallet: TransactionSigner,
  steps: Step[]
): Promise<void> {
  const budgets = await Promise.all(
    steps.map((step) => (step.dependsOnPrevious ? undefined : estimate(context, wallet, step)))
  );
  const lifetime = await fetchLifetime(context);
  const signed = await Promise.all(
    steps.map((step, index) => signStep(context, wallet, step, lifetime, budgets[index]))
  );

  context.log(`Sending a bundle: ${steps.map(({ label }) => label).join(', ')}`);
  const wires = signed.map(({ wire }) => wire);
  const last = signed.at(-1)!;
  await pollUntilExpired(context, 'The bundle', last.signature, lifetime, () =>
    request('sendBundle', [wires, { encoding: 'base64' }])
  );
  context.transactions.push(
    ...(await Promise.all(signed.map((step) => confirmedReport(context, wallet.address, step))))
  );
}

async function request<Result>(method: string, params: unknown[]): Promise<Result> {
  const path = method === 'sendBundle' ? 'bundles' : method;
  const response = await fetch(`${BLOCK_ENGINE_URL}/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const body = (await response.json().catch(() => ({}))) as {
    result?: Result;
    error?: { message: string };
  };
  if (body.result === undefined) {
    throw new StudioError(
      'RPC',
      `Jito ${method} failed: ${body.error?.message ?? response.statusText}`
    );
  }
  return body.result;
}
