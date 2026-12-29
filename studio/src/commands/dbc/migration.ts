import {
  DAMM_V2_MIGRATION_FEE_ADDRESS,
  deriveDammV2PoolAddress,
  MigrationOption,
} from '@meteora-ag/dynamic-bonding-curve-sdk';
import { fetchToken } from '@solana-program/token-2022';
import { z } from 'zod';
import { toUiAmount } from '../../core/amount';
import { defineCommand } from '../../core/command';
import { invalidInput } from '../../core/errors';
import { createClient, loadPool, pool } from './shared';

// The migrationProgress of a completed curve whose creator vesting has no locker yet.
const NEEDS_LOCKER = 1;

const migrateToDammV2 = defineCommand({
  name: 'dbc-migrate-to-damm-v2',
  product: 'dbc',
  access: 'write',
  summary: 'Move a pool that reached its threshold to a DAMM v2 pool',
  input: z.strictObject({ pool: pool() }),
  async run(context, input) {
    const { state, config, quoteMint } = await loadPool(context, input.pool);
    if (config.migrationOption !== MigrationOption.MET_DAMM_V2) {
      throw invalidInput('This pool migrates to DAMM v1, which this command does not support');
    }
    if (state.isMigrated) {
      throw invalidInput('This pool has migrated already, see dbc-get-pool');
    }
    if (state.quoteReserve < config.migrationQuoteThreshold) {
      const { decimals } = quoteMint.data;
      throw invalidInput(
        `The curve has raised ${toUiAmount(state.quoteReserve, decimals)} of ${toUiAmount(config.migrationQuoteThreshold, decimals)}. Migrate after buys complete it`
      );
    }

    const client = createClient(context);
    const payer = await context.wallet();
    const needsLocker = state.migrationProgress === NEEDS_LOCKER;
    const dammConfig = DAMM_V2_MIGRATION_FEE_ADDRESS[config.migrationFeeOption]!;
    const [locker, migration] = await Promise.all([
      needsLocker ? client.migration.createLocker({ pool: input.pool, payer }) : undefined,
      client.migration.migrateToDammV2({ pool: input.pool, payer, dammConfig }),
    ]);
    await context.send(
      ...(locker ? [{ label: 'Create locker', instructions: locker.instructions }] : []),
      {
        label: 'Migrate to DAMM v2',
        instructions: migration.instructions,
        dependsOnPrevious: needsLocker,
      }
    );
    return {
      pool: input.pool,
      dammV2Pool: await deriveDammV2PoolAddress(dammConfig, state.baseMint, config.quoteMint),
      positionNftMints: [
        migration.firstPositionNftKeypair.address,
        migration.secondPositionNftKeypair.address,
      ],
    };
  },
});

const withdrawLeftover = defineCommand({
  name: 'dbc-withdraw-leftover',
  product: 'dbc',
  access: 'write',
  summary: 'Send the unsold tokens of a migrated pool to the leftover receiver of its config',
  input: z.strictObject({ pool: pool() }),
  async run(context, input) {
    const { state, config, baseMint } = await loadPool(context, input.pool);
    const [{ data: vault }, { instructions }] = await Promise.all([
      fetchToken(context.rpc, state.baseVault),
      createClient(context).migration.withdrawLeftover({
        pool: input.pool,
        payer: await context.wallet(),
      }),
    ]);
    await context.send({ label: 'Withdraw leftover', instructions });
    // The vault also holds the base fees that are still unclaimed.
    const reserved =
      state.partnerBaseFee +
      state.creatorBaseFee +
      state.protocolBaseFee +
      state.protocolMigrationBaseFeeAmount;
    return {
      pool: input.pool,
      leftoverReceiver: config.leftoverReceiver,
      amount: toUiAmount(vault.amount - reserved, baseMint.data.decimals),
    };
  },
});

export const migrationCommands = [migrateToDammV2, withdrawLeftover];
