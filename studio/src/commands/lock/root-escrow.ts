import {
  createRootEscrowTree,
  deriveBase,
  deriveEscrow,
  deriveRootEscrow,
} from '@meteora-ag/met-lock-sdk';
import { fetchEncodedAccount, generateKeyPairSigner } from '@solana/kit';
import { rmSync } from 'node:fs';
import { z } from 'zod';
import { toBaseUnits, toUiAmount } from '../../core/amount';
import { defineCommand } from '../../core/command';
import { invalidInput, notFound, StudioError } from '../../core/errors';
import { address, amount } from '../../core/schema';
import { fetchDecimals } from '../../core/token';
import { readProofs, readRecipients, writeProofs } from './files';
import { buildSchedule, createClient, describeSchedule, readNow, scheduleFields } from './shared';

const rootEscrow = () => address('Root escrow address');

const createRootEscrow = defineCommand({
  name: 'lock-create-root-escrow',
  product: 'lock',
  access: 'write',
  summary: 'Set up locks for a list of recipients that are all funded from one deposit',
  input: z.strictObject({
    mint: address('Mint of the token to lock'),
    recipients: z.string().meta({
      description:
        'JSON or CSV file with a recipient, an amount and optionally a cliffAmount per lock',
    }),
    output: z.string().optional().meta({
      description:
        'File to write the proofs to, with --send. Defaults to root-escrow-<address>.json',
    }),
    ...scheduleFields,
  }),
  async run(context, input) {
    const { mint } = input;
    const rows = readRecipients(input.recipients);
    const [payer, base, [decimals], now] = await Promise.all([
      context.wallet(),
      generateKeyPairSigner(),
      fetchDecimals(context, [mint]),
      readNow(context),
    ]);
    const locks = rows.map(({ recipient, amount, cliffAmount }) => ({
      recipient,
      ...buildSchedule(input, {
        recipient,
        total: toBaseUnits(amount, decimals),
        cliff: toBaseUnits(cliffAmount, decimals),
        now,
      }),
    }));
    const tree = await createRootEscrowTree(locks);
    const root = await deriveRootEscrow(base.address, mint);
    const { instructions } = await createClient(context).createRootEscrow({
      base,
      payer,
      tokenMint: mint,
      ...tree,
    });
    // Written before sending: the locks cannot be opened without the proofs.
    let output: string | undefined;
    if (context.settings.send) {
      output = input.output ?? `root-escrow-${root}.json`;
      writeProofs(output, root, locks, tree);
    }
    try {
      await context.send({ label: 'Create root escrow', instructions });
    } catch (error) {
      // A failed simulation sent nothing, so the file would only block the next attempt.
      if (output && error instanceof StudioError && error.code === 'SIMULATION_FAILED') {
        rmSync(output);
      }
      throw error;
    }
    return {
      rootEscrow: root,
      mint,
      total: toUiAmount(tree.maxClaimAmount, decimals),
      recipients: locks.length,
      proofs: output,
    };
  },
});

const fundRootEscrow = defineCommand({
  name: 'lock-fund-root-escrow',
  product: 'lock',
  access: 'write',
  summary: 'Deposit tokens of the wallet into a root escrow for its recipients',
  input: z.strictObject({
    rootEscrow: rootEscrow(),
    amount: amount('Most to deposit. Defaults to everything that is not funded yet').optional(),
  }),
  async run(context, input) {
    const client = createClient(context);
    const [payer, state] = await Promise.all([
      context.wallet(),
      client.getRootEscrow(input.rootEscrow),
    ]);
    const [decimals] = await fetchDecimals(context, [state.tokenMint]);
    const unfunded = state.maxClaimAmount - state.totalFundedAmount;
    if (unfunded === 0n) {
      throw invalidInput(`${input.rootEscrow} is fully funded`);
    }
    const requested = input.amount ? toBaseUnits(input.amount, decimals) : unfunded;
    const funded = requested < unfunded ? requested : unfunded;
    const { instructions } = await client.fundRootEscrow({
      rootEscrow: input.rootEscrow,
      payer,
      maxAmount: funded,
    });
    await context.send({ label: 'Fund root escrow', instructions });
    return {
      rootEscrow: input.rootEscrow,
      mint: state.tokenMint,
      deposited: toUiAmount(funded, decimals),
      totalFunded: toUiAmount(state.totalFundedAmount + funded, decimals),
      total: toUiAmount(state.maxClaimAmount, decimals),
    };
  },
});

const createEscrowFromRoot = defineCommand({
  name: 'lock-create-escrow-from-root',
  product: 'lock',
  access: 'write',
  summary: 'Open the lock of one recipient of a funded root escrow, paid for by the wallet',
  input: z.strictObject({
    proofs: z.string().meta({ description: 'Proofs file written by lock-create-root-escrow' }),
    recipient: address('Recipient of the lock. Defaults to the wallet').optional(),
  }),
  async run(context, input) {
    const { rootEscrow, locks } = readProofs(input.proofs);
    const payer = await context.wallet();
    const recipient = input.recipient ?? payer.address;
    const lock = locks.find((candidate) => candidate.recipient === recipient);
    if (!lock) {
      throw notFound(`${input.proofs} has no lock for ${recipient}. Pass --recipient with one`);
    }
    const client = createClient(context);
    const [state, escrow] = await Promise.all([
      client.getRootEscrow(rootEscrow),
      deriveBase(rootEscrow, recipient).then(deriveEscrow),
    ]);
    if ((await fetchEncodedAccount(context.rpc, escrow)).exists) {
      throw invalidInput(`The lock of ${recipient} is already open at ${escrow}`);
    }
    const [decimals] = await fetchDecimals(context, [state.tokenMint]);
    const { instructions } = await client.createVestingEscrowFromRoot({
      ...lock,
      rootEscrow,
      payer,
    });
    await context.send({ label: 'Create escrow from root', instructions });
    return {
      escrow,
      rootEscrow,
      mint: state.tokenMint,
      recipient,
      ...describeSchedule(lock, decimals),
    };
  },
});

const getRootEscrow = defineCommand({
  name: 'lock-get-root-escrow',
  product: 'lock',
  access: 'read',
  summary: 'Show how much of a root escrow is funded and how many of its locks are open',
  input: z.strictObject({ rootEscrow: rootEscrow() }),
  async run(context, { rootEscrow }) {
    const state = await createClient(context).getRootEscrow(rootEscrow);
    const [decimals] = await fetchDecimals(context, [state.tokenMint]);
    return {
      rootEscrow,
      mint: state.tokenMint,
      creator: state.creator,
      total: toUiAmount(state.maxClaimAmount, decimals),
      funded: toUiAmount(state.totalFundedAmount, decimals),
      distributed: toUiAmount(state.totalDistributeAmount, decimals),
      recipients: Number(state.maxEscrow),
      openedLocks: Number(state.totalEscrowCreated),
    };
  },
});

export const rootEscrowCommands = [
  createRootEscrow,
  fundRootEscrow,
  createEscrowFromRoot,
  getRootEscrow,
];
