import {
  getMigrationQuoteAmountFromThreshold,
  getSurplusBreakdown,
} from '@meteora-ag/dynamic-bonding-curve-sdk';
import { z } from 'zod';
import { toUiAmount } from '../../core/amount';
import { defineCommand } from '../../core/command';
import { address } from '../../core/schema';
import { SOL_DECIMALS } from '../../core/token';
import { createClient, loadPool, pool, role, walletAs, type LoadedPool } from './shared';

/** The migration fee and how the program splits it between partner and creator. */
function migrationFee({ config }: LoadedPool) {
  const { migrationQuoteThreshold, migrationFeePercentage } = config;
  const total =
    migrationQuoteThreshold -
    getMigrationQuoteAmountFromThreshold(migrationQuoteThreshold, migrationFeePercentage);
  const creator = (total * BigInt(config.creatorMigrationFeePercentage)) / 100n;
  return { partner: total - creator, creator };
}

const claimTradingFee = defineCommand({
  name: 'dbc-claim-trading-fee',
  product: 'dbc',
  access: 'write',
  summary: 'Claim the bonding curve trading fees of the partner or the creator',
  input: z.strictObject({ pool: pool(), as: role() }),
  async run(context, input) {
    const loaded = await loadPool(context, input.pool);
    const { state, baseMint, quoteMint } = loaded;
    const signer = await walletAs(context, loaded, input.as);
    const client = createClient(context);
    const [maxBaseAmount, maxQuoteAmount] =
      input.as === 'partner'
        ? [state.partnerBaseFee, state.partnerQuoteFee]
        : [state.creatorBaseFee, state.creatorQuoteFee];
    const claim = { pool: input.pool, payer: signer, maxBaseAmount, maxQuoteAmount };
    const { instructions } =
      input.as === 'partner'
        ? await client.partner.claimPartnerTradingFee({ ...claim, feeClaimer: signer })
        : await client.creator.claimCreatorTradingFee({ ...claim, creator: signer });
    await context.send({ label: 'Claim trading fee', instructions });
    return {
      pool: input.pool,
      as: input.as,
      base: toUiAmount(maxBaseAmount, baseMint.data.decimals),
      quote: toUiAmount(maxQuoteAmount, quoteMint.data.decimals),
    };
  },
});

const withdrawSurplus = defineCommand({
  name: 'dbc-withdraw-surplus',
  product: 'dbc',
  access: 'write',
  summary: 'Withdraw the share of the quote tokens raised above the migration threshold',
  input: z.strictObject({ pool: pool(), as: role() }),
  async run(context, input) {
    const loaded = await loadPool(context, input.pool);
    const { state, config, quoteMint } = loaded;
    const signer = await walletAs(context, loaded, input.as);
    const client = createClient(context);
    const { instructions } =
      input.as === 'partner'
        ? await client.partner.partnerWithdrawSurplus({ pool: input.pool, feeClaimer: signer })
        : await client.creator.creatorWithdrawSurplus({ pool: input.pool, creator: signer });
    await context.send({ label: 'Withdraw surplus', instructions });
    const surplus = getSurplusBreakdown(
      state.quoteReserve,
      config.migrationQuoteThreshold,
      config.creatorTradingFeePercentage
    );
    return {
      pool: input.pool,
      as: input.as,
      quote: toUiAmount(surplus[input.as], quoteMint.data.decimals),
    };
  },
});

const withdrawMigrationFee = defineCommand({
  name: 'dbc-withdraw-migration-fee',
  product: 'dbc',
  access: 'write',
  summary: 'Withdraw the migration fee of the partner or the creator from a completed curve',
  input: z.strictObject({ pool: pool(), as: role() }),
  async run(context, input) {
    const loaded = await loadPool(context, input.pool);
    const signer = await walletAs(context, loaded, input.as);
    const client = createClient(context);
    const params = { pool: input.pool, sender: signer };
    const { instructions } =
      input.as === 'partner'
        ? await client.partner.partnerWithdrawMigrationFee(params)
        : await client.creator.creatorWithdrawMigrationFee(params);
    await context.send({ label: 'Withdraw migration fee', instructions });
    return {
      pool: input.pool,
      as: input.as,
      quote: toUiAmount(migrationFee(loaded)[input.as], loaded.quoteMint.data.decimals),
    };
  },
});

const claimPoolCreationFee = defineCommand({
  name: 'dbc-claim-pool-creation-fee',
  product: 'dbc',
  access: 'write',
  summary: 'Claim the partner share of the SOL a creator paid to open a pool',
  input: z.strictObject({
    pool: pool(),
    receiver: address('Wallet that receives the SOL. Defaults to the wallet').optional(),
  }),
  async run(context, input) {
    const loaded = await loadPool(context, input.pool);
    const feeClaimer = await walletAs(context, loaded, 'partner');
    const receiver = input.receiver ?? feeClaimer.address;
    const { instructions } = await createClient(context).partner.claimPartnerPoolCreationFee({
      pool: input.pool,
      feeClaimer,
      feeReceiver: receiver,
    });
    await context.send({ label: 'Claim pool creation fee', instructions });
    const fee = loaded.config.poolCreationFee;
    return { pool: input.pool, receiver, sol: toUiAmount(fee - fee / 10n, SOL_DECIMALS) };
  },
});

export const feeCommands = [
  claimTradingFee,
  withdrawSurplus,
  withdrawMigrationFee,
  claimPoolCreationFee,
];
