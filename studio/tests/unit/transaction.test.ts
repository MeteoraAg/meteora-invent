import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AccountRole,
  createNoopSigner,
  getAddressDecoder,
  type Address,
  type Blockhash,
  type Instruction,
  type Signature,
} from '@solana/kit';
import type { Context } from '../../src/core/context';
import { StudioError } from '../../src/core/errors';
import { packSteps, pollUntilExpired, type Step } from '../../src/core/transaction';

const SIGNATURE = 'signature' as Signature;
const LIFETIME = {
  blockhash: '11111111111111111111111111111111' as Blockhash,
  lastValidBlockHeight: 100n,
};

const testAddress = (index: number): Address =>
  getAddressDecoder().decode(Uint8Array.from({ length: 32 }, (_, i) => (i < 2 ? index + 1 : 7)));

const wallet = createNoopSigner(testAddress(200));

/** A context whose RPC answers each method with what its function returns. */
const stubContext = (methods: Record<string, () => unknown>) =>
  ({
    settings: { priorityFeeLamports: 0n },
    rpc: Object.fromEntries(
      Object.entries(methods).map(([name, answer]) => [
        name,
        () => ({ send: async () => answer() }),
      ])
    ),
  }) as unknown as Context;

const status = (value: object | null) => () => ({ value: [value] });

const hasCode = (code: string) => (error: unknown) =>
  error instanceof StudioError && error.code === code && error.details?.signature === SIGNATURE;

describe('pollUntilExpired', { concurrency: true }, () => {
  it('keeps waiting when a repeated attempt is refused', async () => {
    let attempts = 0;
    const context = stubContext({
      getSignatureStatuses: () =>
        status(attempts > 1 ? { err: null, confirmationStatus: 'confirmed' } : null)(),
      getBlockHeight: () => 50n,
    });
    await pollUntilExpired(context, 'Swap', SIGNATURE, LIFETIME, async () => {
      attempts += 1;
      if (attempts > 1) {
        throw new StudioError('RPC', 'rate limited');
      }
    });
    assert.equal(attempts, 2);
  });

  it('reports the signature when the answer to the first attempt is lost', async () => {
    const attempt = () => Promise.reject(new TypeError('fetch failed'));
    await assert.rejects(
      pollUntilExpired(stubContext({}), 'Swap', SIGNATURE, LIFETIME, attempt),
      hasCode('UNCONFIRMED')
    );
  });

  it('reports a transaction that fails on-chain', async () => {
    const context = stubContext({ getSignatureStatuses: status({ err: 'AccountInUse' }) });
    await assert.rejects(
      pollUntilExpired(context, 'Swap', SIGNATURE, LIFETIME, async () => undefined),
      hasCode('TRANSACTION_FAILED')
    );
  });

  it('stops when the blockhash expires', async () => {
    const context = stubContext({
      getSignatureStatuses: status(null),
      getBlockHeight: () => 101n,
    });
    await assert.rejects(
      pollUntilExpired(context, 'Swap', SIGNATURE, LIFETIME, async () => undefined),
      hasCode('TRANSACTION_FAILED')
    );
  });
});

describe('packSteps', () => {
  let nextAccount = 0;
  const step = (label: string, accounts: number, dependsOnPrevious = false): Step => {
    const instruction: Instruction = {
      programAddress: testAddress(201),
      accounts: Array.from({ length: accounts }, () => ({
        address: testAddress(nextAccount++),
        role: AccountRole.WRITABLE,
      })),
    };
    return { label, instructions: [instruction], dependsOnPrevious };
  };
  const simulating = (err: string | null, unitsConsumed = 100_000n) =>
    stubContext({
      getLatestBlockhash: () => ({ value: LIFETIME }),
      simulateTransaction: () => ({ value: { err, logs: [], unitsConsumed } }),
    });
  const labels = async (context: Context, steps: Step[]) =>
    (await packSteps(context, wallet, steps)).map(({ label }) => label);

  it('fills a transaction before it starts the next one', async () => {
    const steps = [step('A', 20), step('B', 20), step('C', 30), step('D', 20)];
    assert.deepEqual(await labels(simulating(null), steps), ['A, B', 'C, D']);
  });

  it('packs dependent steps into the first transaction only', async () => {
    const steps = [step('A', 20), step('B', 20, true), step('C', 30, true), step('D', 5, true)];
    assert.deepEqual(await labels(simulating(null), steps), ['A, B', 'C', 'D']);
  });

  it('keeps steps apart that exceed the compute limit together', async () => {
    const context = simulating('ProgramFailedToComplete', 1_400_000n);
    assert.deepEqual(await labels(context, [step('A', 5), step('B', 5)]), ['A', 'B']);
  });
});
