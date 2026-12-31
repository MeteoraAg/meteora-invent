import {
  deriveEscrow,
  getClaimableAmount,
  getUnlockedAmount,
  type Escrow,
  type ProgramAccount,
} from '@meteora-ag/met-lock-sdk';
import { generateKeyPairSigner, type Address } from '@solana/kit';
import { decodeMint } from '@solana-program/token-2022';
import { z } from 'zod';
import { toBaseUnits, toUiAmount } from '../../core/amount';
import { defineCommand } from '../../core/command';
import type { Context } from '../../core/context';
import { invalidInput, StudioError } from '../../core/errors';
import { fetchAccounts } from '../../core/rpc';
import { address, amount } from '../../core/schema';
import { fetchDecimals } from '../../core/token';
import {
  buildSchedule,
  createClient,
  describeBalances,
  describeSchedule,
  escrow,
  readNow,
  scheduleFields,
  toIsoTime,
  totalOf,
} from './shared';

const getEscrow = defineCommand({
  name: 'lock-get-escrow',
  product: 'lock',
  access: 'read',
  summary: 'Show the schedule of a lock and what is locked, claimable and claimed',
  input: z.strictObject({ escrow: escrow() }),
  async run(context, { escrow }) {
    const client = createClient(context);
    const [state, metadata, now] = await Promise.all([
      client.getEscrow(escrow),
      client.getEscrowMetadata(escrow),
      readNow(context),
    ]);
    const [decimals] = await fetchDecimals(context, [state.tokenMint]);
    return {
      escrow,
      mint: state.tokenMint,
      recipient: state.recipient,
      creator: state.creator,
      ...describeBalances(state, decimals, now),
      ...describeSchedule(state, decimals),
      cancelledAt: state.cancelledAt ? toIsoTime(state.cancelledAt) : undefined,
      metadata: metadata
        ? {
            name: metadata.name,
            description: metadata.description,
            creatorEmail: metadata.creatorEmail,
            recipientEmail: metadata.recipientEmail,
          }
        : undefined,
    };
  },
});

const listEscrows = defineCommand({
  name: 'lock-list-escrows',
  product: 'lock',
  access: 'read',
  summary: 'List the locks that pay a wallet or that a wallet created',
  input: z.strictObject({
    role: z
      .enum(['recipient', 'creator'])
      .prefault('recipient')
      .meta({ description: 'Whether to list the locks by their recipient or their creator' }),
    owner: address('Wallet to list the locks of. Defaults to the wallet').optional(),
  }),
  async run(context, { role, owner }) {
    const wallet = owner ?? (await context.wallet()).address;
    const [escrows, now] = await Promise.all([
      findEscrows(context, { [role]: wallet }),
      readNow(context),
    ]);
    const decimals = await fetchMintDecimals(
      context,
      escrows.map(({ account }) => account.tokenMint)
    );
    return {
      [role]: wallet,
      escrows: escrows.map(({ publicKey, account }) => {
        const mintDecimals = decimals.get(account.tokenMint)!;
        const { total, endTime } = describeSchedule(account, mintDecimals);
        return {
          escrow: publicKey,
          mint: account.tokenMint,
          ...(role === 'recipient'
            ? { creator: account.creator }
            : { recipient: account.recipient }),
          total,
          ...describeBalances(account, mintDecimals, now),
          endTime,
        };
      }),
    };
  },
});

async function findEscrows(
  context: Context,
  filters: { recipient?: Address; creator?: Address }
): Promise<ProgramAccount<Escrow>[]> {
  try {
    return await createClient(context).getEscrows(filters);
  } catch (error) {
    throw new StudioError(
      'RPC',
      `Cannot list the locks: ${(error as Error).message}. Listing uses getProgramAccounts, which many public RPCs refuse. Pass --rpc with one that allows it, or read a known lock with lock-get-escrow`
    );
  }
}

async function fetchMintDecimals({ rpc }: Context, mints: Address[]) {
  const accounts = await fetchAccounts(rpc, [...new Set(mints)]);
  return new Map(
    accounts.flatMap((account) =>
      account.exists ? [[account.address, decodeMint(account).data.decimals] as const] : []
    )
  );
}

const createEscrow = defineCommand({
  name: 'lock-create-escrow',
  product: 'lock',
  access: 'write',
  summary: 'Lock tokens of the wallet for a recipient who claims them as they unlock',
  input: z.strictObject({
    mint: address('Mint of the token to lock'),
    recipient: address('Wallet that can claim the tokens'),
    amount: amount('Total amount to lock'),
    cliffAmount: amount(
      'Part of the amount that unlocks at the cliff. It also takes what the periods cannot split evenly'
    ).prefault('0'),
    ...scheduleFields,
  }),
  async run(context, input) {
    const { mint, recipient } = input;
    const [sender, base, [decimals], now] = await Promise.all([
      context.wallet(),
      generateKeyPairSigner(),
      fetchDecimals(context, [mint]),
      readNow(context),
    ]);
    const schedule = buildSchedule(input, {
      recipient,
      total: toBaseUnits(input.amount, decimals),
      cliff: toBaseUnits(input.cliffAmount, decimals),
      now,
    });
    const { instructions } = await createClient(context).createVestingEscrowV2({
      base,
      sender,
      recipient,
      tokenMint: mint,
      ...schedule,
    });
    await context.send({ label: 'Create escrow', instructions });
    return {
      escrow: await deriveEscrow(base.address),
      mint,
      recipient,
      ...describeSchedule(schedule, decimals),
    };
  },
});

const createEscrowMetadata = defineCommand({
  name: 'lock-create-escrow-metadata',
  product: 'lock',
  access: 'write',
  summary: 'Attach a public name, description and contact emails to a lock the wallet created',
  input: z.strictObject({
    escrow: escrow(),
    name: z.string().min(1).meta({ description: 'Name of the lock' }),
    description: z.string().prefault('').meta({ description: 'Description of the lock' }),
    creatorEmail: z.string().prefault('').meta({ description: 'Email of the creator, public' }),
    recipientEmail: z.string().prefault('').meta({ description: 'Email of the recipient, public' }),
  }),
  async run(context, input) {
    const client = createClient(context);
    const [creator, state, metadata] = await Promise.all([
      context.wallet(),
      client.getEscrow(input.escrow),
      client.getEscrowMetadata(input.escrow),
    ]);
    requireWallet(creator.address, state.creator, 'add metadata to this lock');
    if (metadata) {
      throw invalidInput(`${input.escrow} already has metadata, which is set once`);
    }
    const { instructions } = await client.createVestingEscrowMetadata({ ...input, creator });
    await context.send({ label: 'Create escrow metadata', instructions });
    return input;
  },
});

const claim = defineCommand({
  name: 'lock-claim',
  product: 'lock',
  access: 'write',
  summary: 'Claim the unlocked tokens of a lock that pays the wallet',
  input: z.strictObject({
    escrow: escrow(),
    amount: amount('Most to claim. Defaults to everything that is claimable').optional(),
  }),
  async run(context, input) {
    const client = createClient(context);
    const [recipient, state, now] = await Promise.all([
      context.wallet(),
      client.getEscrow(input.escrow),
      readNow(context),
    ]);
    requireWallet(recipient.address, state.recipient, 'claim from this lock');
    const [decimals] = await fetchDecimals(context, [state.tokenMint]);
    const claimable = getClaimableAmount(state, now);
    const requested = input.amount ? toBaseUnits(input.amount, decimals) : claimable;
    const claimed = requested < claimable ? requested : claimable;
    if (claimed === 0n) {
      throw invalidInput(
        'There is nothing to claim. lock-get-escrow shows the schedule and what was claimed'
      );
    }
    const { instructions } = await client.claimV2({
      escrow: input.escrow,
      recipient,
      maxAmount: claimed,
    });
    await context.send({ label: 'Claim', instructions });
    return {
      escrow: input.escrow,
      mint: state.tokenMint,
      claimed: toUiAmount(claimed, decimals),
    };
  },
});

const cancelEscrow = defineCommand({
  name: 'lock-cancel-escrow',
  product: 'lock',
  access: 'write',
  summary: 'End a lock, paying what has unlocked to the recipient and the rest to the creator',
  input: z.strictObject({ escrow: escrow() }),
  async run(context, { escrow }) {
    const client = createClient(context);
    const [signer, state, now] = await Promise.all([
      context.wallet(),
      client.getEscrow(escrow),
      readNow(context),
    ]);
    if (state.cancelledAt) {
      throw invalidInput(
        `${escrow} is already cancelled. Its creator can close it with lock-close-escrow`
      );
    }
    const [decimals] = await fetchDecimals(context, [state.tokenMint]);
    const { instructions } = await client.cancelVestingEscrow({ escrow, signer });
    await context.send({ label: 'Cancel escrow', instructions });

    // A dry run leaves the lock as it was, so its amounts are those of now.
    const { cancelledAt } = await client.getEscrow(escrow);
    const unlocked = getUnlockedAmount(state, cancelledAt || now);
    const paid = unlocked > state.totalClaimedAmount ? unlocked : state.totalClaimedAmount;
    return {
      escrow,
      mint: state.tokenMint,
      paidToRecipient: toUiAmount(paid - state.totalClaimedAmount, decimals),
      returnedToCreator: toUiAmount(totalOf(state) - paid, decimals),
    };
  },
});

const closeEscrow = defineCommand({
  name: 'lock-close-escrow',
  product: 'lock',
  access: 'write',
  summary: 'Close a cancelled or fully claimed lock and get its rent back as its creator',
  input: z.strictObject({ escrow: escrow() }),
  async run(context, { escrow }) {
    const client = createClient(context);
    const [creator, state] = await Promise.all([context.wallet(), client.getEscrow(escrow)]);
    requireWallet(creator.address, state.creator, 'close this lock');
    const { instructions } = await client.closeVestingEscrow({ escrow, creator });
    await context.send({ label: 'Close escrow', instructions });
    return { escrow };
  },
});

const updateRecipient = defineCommand({
  name: 'lock-update-recipient',
  product: 'lock',
  access: 'write',
  summary: 'Move a lock to another recipient, if the lock lets the wallet do that',
  input: z.strictObject({
    escrow: escrow(),
    recipient: address('New recipient'),
    recipientEmail: z.string().optional().meta({
      description: 'New email of the recipient, public. The lock needs metadata for it',
    }),
  }),
  async run(context, { escrow, recipient, recipientEmail }) {
    const client = createClient(context);
    if (recipientEmail !== undefined && !(await client.getEscrowMetadata(escrow))) {
      throw invalidInput(
        `${escrow} has no metadata to hold an email. Drop --recipient-email, or have the creator run lock-create-escrow-metadata`
      );
    }
    const { instructions } = await client.updateVestingEscrowRecipient({
      escrow,
      signer: await context.wallet(),
      newRecipient: recipient,
      newRecipientEmail: recipientEmail,
    });
    await context.send({ label: 'Update recipient', instructions });
    return { escrow, recipient, recipientEmail };
  },
});

function requireWallet(wallet: Address, required: Address, action: string) {
  if (wallet !== required) {
    throw invalidInput(`Only ${required} can ${action}. Run the command with its keypair`);
  }
}

export const escrowCommands = [
  getEscrow,
  listEscrows,
  createEscrow,
  createEscrowMetadata,
  claim,
  cancelEscrow,
  closeEscrow,
  updateRecipient,
];
