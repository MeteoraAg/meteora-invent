import {
  DAMM_V1_MIGRATION_FEE_ADDRESS,
  DAMM_V2_MIGRATION_FEE_ADDRESS,
  deriveDammV1PoolAddress,
  deriveDammV2PoolAddress,
  deriveDbcPoolAddress,
  deriveDbcPoolMetadata,
  getCurrentPoint,
  MigrationOption,
  SwapMode,
  TokenType,
  type ConfigParameters,
  type PoolConfig,
} from '@meteora-ag/dynamic-bonding-curve-sdk';
import { generateKeyPairSigner, type Account, type Address } from '@solana/kit';
import { fetchMint, TOKEN_2022_PROGRAM_ADDRESS, type Mint } from '@solana-program/token-2022';
import { resolve } from 'node:path';
import { z } from 'zod';
import { toBaseUnits, toUiAmount } from '../../core/amount';
import { defineCommand } from '../../core/command';
import type { Context } from '../../core/context';
import { invalidInput, notFound } from '../../core/errors';
import { loadKeypair } from '../../core/keypair';
import { metadataFields, resolveMetadataUri } from '../../core/metadata';
import { address, amount, slippageBps } from '../../core/schema';
import { describeCurve, prepareConfig } from './config';
import { configFields } from './curve';
import {
  createClient,
  fetchConfig,
  loadPool,
  pool,
  priceOfSqrtPrice,
  walletAs,
  type LoadedPool,
} from './shared';

async function migratedPool({ state, config }: LoadedPool): Promise<Address> {
  const isDammV2 = config.migrationOption === MigrationOption.MET_DAMM_V2;
  const configs = isDammV2 ? DAMM_V2_MIGRATION_FEE_ADDRESS : DAMM_V1_MIGRATION_FEE_ADDRESS;
  const derive = isDammV2 ? deriveDammV2PoolAddress : deriveDammV1PoolAddress;
  return derive(configs[config.migrationFeeOption]!, state.baseMint, config.quoteMint);
}

async function findByBaseMint(context: Context, baseMint: Address): Promise<Address> {
  const found = await createClient(context).state.getPoolByBaseMint(baseMint);
  if (!found) {
    throw notFound(`No DBC pool has the base mint ${baseMint}`);
  }
  return found.publicKey;
}

const getPool = defineCommand({
  name: 'dbc-get-pool',
  product: 'dbc',
  access: 'read',
  summary: 'Show the price, migration progress and unclaimed fees of a pool',
  input: z.strictObject({
    pool: pool().optional(),
    baseMint: address('Mint of the pool token, to find the pool without its address').optional(),
  }),
  async run(context, input) {
    if (!input.pool === !input.baseMint) {
      throw invalidInput('Pass one of --pool and --base-mint');
    }
    const loaded = await loadPool(
      context,
      input.pool ?? (await findByBaseMint(context, input.baseMint!))
    );
    const { state, config, baseMint, quoteMint } = loaded;
    const baseDecimals = baseMint.data.decimals;
    const quoteDecimals = quoteMint.data.decimals;
    const threshold = config.migrationQuoteThreshold;
    const raised = state.quoteReserve < threshold ? state.quoteReserve : threshold;
    const fees = (base: bigint, quote: bigint) => ({
      base: toUiAmount(base, baseDecimals),
      quote: toUiAmount(quote, quoteDecimals),
    });
    return {
      pool: loaded.address,
      poolConfig: state.config,
      baseMint: state.baseMint,
      quoteMint: config.quoteMint,
      creator: state.creator,
      partner: config.feeClaimer,
      price: priceOfSqrtPrice(state.sqrtPrice, baseDecimals, quoteDecimals),
      quoteReserve: toUiAmount(state.quoteReserve, quoteDecimals),
      migrationQuoteThreshold: toUiAmount(threshold, quoteDecimals),
      progressPercentage: Number((raised * 10_000n) / threshold) / 100,
      migrated: state.isMigrated === 1,
      migratedPool: state.isMigrated === 1 ? await migratedPool(loaded) : undefined,
      unclaimedPartnerFees: fees(state.partnerBaseFee, state.partnerQuoteFee),
      unclaimedCreatorFees: fees(state.creatorBaseFee, state.creatorQuoteFee),
    };
  },
});

/** Quotes the first buy on the curve of a config, before the pool exists. */
async function quoteFirstBuy(
  context: Context,
  config: PoolConfig | ConfigParameters,
  quoteMint: Account<Mint>,
  buyAmount: bigint,
  slippageBps: number
) {
  const [currentPoint, { epoch }] = await Promise.all([
    getCurrentPoint(context.rpc, config.activationType),
    context.rpc.getEpochInfo().send(),
  ]);
  const quote = createClient(context).pool.getQuoteFromInputAmount({
    config,
    swapMode: SwapMode.ExactIn,
    swapBaseForQuote: false,
    amountIn: buyAmount,
    slippageBps,
    currentPoint,
    currentEpoch: epoch,
    quoteMint,
    quoteTokenFlag:
      quoteMint.programAddress === TOKEN_2022_PROGRAM_ADDRESS
        ? TokenType.Token2022
        : TokenType.SPLToken,
    eligibleForFirstSwapWithMinFee: true,
  });
  return {
    buyAmount,
    minimumAmountOut: quote.minimumAmountOut!,
    quotedAmountOut: quote.excludedTransferFeeAmountOut,
  };
}

const newConfig = z
  .strictObject(configFields)
  .optional()
  .meta({ description: 'Settings of a config to create for this pool, as in dbc-create-config' });

const createPool = defineCommand({
  name: 'dbc-create-pool',
  product: 'dbc',
  access: 'write',
  summary: 'Launch a token on a bonding curve, with an optional first buy in the same transaction',
  input: z.strictObject({
    poolConfig: address('Config to open the pool on. Leave out to pass newConfig').optional(),
    newConfig,
    ...metadataFields,
    buyAmount: amount('Quote tokens to buy with as the pool opens').optional(),
    slippageBps: slippageBps(),
    mintKeypair: z
      .string()
      .optional()
      .meta({ description: 'Keypair file of the mint, for a vanity address' }),
  }),
  async run(context, input) {
    if (!input.poolConfig === !input.newConfig) {
      throw invalidInput('Pass one of --pool-config and newConfig');
    }
    const client = createClient(context);
    const [wallet, baseMint, created] = await Promise.all([
      context.wallet(),
      input.mintKeypair ? loadKeypair(resolve(input.mintKeypair)) : generateKeyPairSigner(),
      input.newConfig && prepareConfig(context, input.newConfig),
    ]);
    const poolConfig = created ? created.accounts.config.address : input.poolConfig!;
    const existing = created ? undefined : await fetchConfig(context, poolConfig);
    const config = created ? created.parameters : existing!;
    const quoteMintAddress = created ? created.accounts.quoteMint : existing!.quoteMint;
    const quoteMint = await fetchMint(context.rpc, quoteMintAddress);
    const quoteDecimals = quoteMint.data.decimals;

    const firstBuy =
      input.buyAmount === undefined
        ? undefined
        : await quoteFirstBuy(
            context,
            config,
            quoteMint,
            toBaseUnits(input.buyAmount, quoteDecimals),
            input.slippageBps
          );
    const firstBuyParam = firstBuy && {
      buyer: wallet,
      buyAmount: firstBuy.buyAmount,
      minimumAmountOut: firstBuy.minimumAmountOut,
      referralTokenAccount: null,
    };

    // Uploaded after the config and the first buy are checked, because an upload is permanent.
    const metadata = {
      name: input.name,
      symbol: input.symbol,
      uri: await resolveMetadataUri(context, input),
    };
    const createPoolParam = { ...metadata, baseMint, poolCreator: wallet };
    if (created) {
      const { createConfigInstructions, createPoolWithFirstBuyInstructions } =
        await client.partner.createConfigAndPoolWithFirstBuy({
          ...created.parameters,
          ...created.accounts,
          preCreatePoolParam: createPoolParam,
          firstBuyParam,
        });
      await context.send(
        { label: 'Create config', instructions: createConfigInstructions },
        {
          label: 'Create pool',
          instructions: createPoolWithFirstBuyInstructions,
          dependsOnPrevious: true,
        }
      );
    } else {
      const { instructions } = await client.creator.createPoolWithFirstBuy({
        createPoolParam: { ...createPoolParam, config: poolConfig, payer: wallet },
        firstBuyParam,
      });
      await context.send({ label: 'Create pool', instructions });
    }

    return {
      pool: await deriveDbcPoolAddress(quoteMintAddress, baseMint.address, poolConfig),
      poolConfig,
      baseMint: baseMint.address,
      ...metadata,
      ...(created && describeCurve(created.parameters, quoteDecimals)),
      ...(firstBuy && {
        buyAmount: input.buyAmount,
        quotedAmountOut: toUiAmount(firstBuy.quotedAmountOut, config.tokenDecimal),
      }),
    };
  },
});

const swapInput = {
  pool: pool(),
  inputMint: address('Mint of the token to pay with, the base or the quote token of the pool'),
  amountIn: amount(
    'Amount to pay. A buy that would pass the migration threshold pays less'
  ).optional(),
  amountOut: amount('Amount to receive, instead of amountIn').optional(),
  slippageBps: slippageBps(),
};

async function quoteSwap(context: Context, input: z.output<z.ZodObject<typeof swapInput>>) {
  if (!input.amountIn === !input.amountOut) {
    throw invalidInput('Pass one of --amount-in and --amount-out');
  }
  const { virtualPool, state, config, baseMint, quoteMint } = await loadPool(context, input.pool);
  const swapBaseForQuote = input.inputMint === state.baseMint;
  if (!swapBaseForQuote && input.inputMint !== config.quoteMint) {
    throw invalidInput(`--input-mint must be ${state.baseMint} or ${config.quoteMint}`);
  }
  const [mintIn, mintOut] = swapBaseForQuote ? [baseMint, quoteMint] : [quoteMint, baseMint];
  const [currentPoint, { epoch }] = await Promise.all([
    getCurrentPoint(context.rpc, config.activationType),
    context.rpc.getEpochInfo().send(),
  ]);
  const client = createClient(context);
  const params = {
    virtualPool,
    config,
    swapBaseForQuote,
    slippageBps: input.slippageBps,
    currentPoint,
    currentEpoch: epoch,
    baseMint,
    quoteMint,
  };
  const toUiIn = (value: bigint) => toUiAmount(value, mintIn.data.decimals);
  const toUiOut = (value: bigint) => toUiAmount(value, mintOut.data.decimals);
  const summary = { pool: input.pool, inputMint: input.inputMint, outputMint: mintOut.address };

  if (input.amountIn) {
    const amountIn = toBaseUnits(input.amountIn, mintIn.data.decimals);
    const quote = client.pool.swapQuote2({
      ...params,
      swapMode: SwapMode.PartialFill,
      amountIn,
    });
    return {
      swapBaseForQuote,
      order: {
        swapMode: SwapMode.PartialFill as const,
        amountIn,
        minimumAmountOut: quote.minimumAmountOut,
      },
      result: {
        ...summary,
        amountIn: toUiIn(quote.includedTransferFeeAmountIn),
        quotedAmountOut: toUiOut(quote.excludedTransferFeeAmountOut),
        minimumAmountOut: toUiOut(quote.minimumAmountOut),
      },
    };
  }
  const amountOut = toBaseUnits(input.amountOut!, mintOut.data.decimals);
  const quote = client.pool.swapQuote2({
    ...params,
    swapMode: SwapMode.ExactOut,
    amountOut,
  });
  return {
    swapBaseForQuote,
    order: {
      swapMode: SwapMode.ExactOut as const,
      amountOut,
      maximumAmountIn: quote.maximumAmountIn,
    },
    result: {
      ...summary,
      amountOut: input.amountOut!,
      quotedAmountIn: toUiIn(quote.includedTransferFeeAmountIn),
      maximumAmountIn: toUiIn(quote.maximumAmountIn),
    },
  };
}

const getQuote = defineCommand({
  name: 'dbc-get-quote',
  product: 'dbc',
  access: 'read',
  summary: 'Quote a swap on the bonding curve',
  input: z.strictObject(swapInput),
  async run(context, input) {
    const { result } = await quoteSwap(context, input);
    return result;
  },
});

const swap = defineCommand({
  name: 'dbc-swap',
  product: 'dbc',
  access: 'write',
  summary: 'Buy or sell the token of a pool on its bonding curve',
  input: z.strictObject(swapInput),
  async run(context, input) {
    const owner = await context.wallet();
    const { swapBaseForQuote, order, result } = await quoteSwap(context, input);
    const { instructions } = await createClient(context).pool.swap2({
      ...order,
      pool: input.pool,
      owner,
      swapBaseForQuote,
      referralTokenAccount: null,
    });
    await context.send({ label: 'Swap', instructions });
    return result;
  },
});

const transferPoolCreator = defineCommand({
  name: 'dbc-transfer-pool-creator',
  product: 'dbc',
  access: 'write',
  summary: 'Hand a pool to a new creator, who then gets the creator fees',
  input: z.strictObject({ pool: pool(), newCreator: address('Wallet that becomes the creator') }),
  async run(context, input) {
    const creator = await walletAs(context, await loadPool(context, input.pool), 'creator');
    const { instructions } = await createClient(context).creator.transferPoolCreator({
      pool: input.pool,
      creator,
      newCreator: input.newCreator,
    });
    await context.send({ label: 'Transfer pool creator', instructions });
    return { pool: input.pool, creator: input.newCreator };
  },
});

const createPoolMetadata = defineCommand({
  name: 'dbc-create-pool-metadata',
  product: 'dbc',
  access: 'write',
  summary: 'Publish the project name, website and logo of a pool as its creator',
  input: z.strictObject({
    pool: pool(),
    name: z.string().min(1).meta({ description: 'Project name' }),
    website: z.url().meta({ description: 'Website URL' }),
    logo: z.url().meta({ description: 'Logo image URL' }),
  }),
  async run(context, { pool, ...metadata }) {
    const creator = await walletAs(context, await loadPool(context, pool), 'creator');
    const { instructions } = await createClient(context).creator.createPoolMetadata({
      ...metadata,
      virtualPool: pool,
      creator,
      payer: creator,
    });
    await context.send({ label: 'Create pool metadata', instructions });
    return { pool, poolMetadata: await deriveDbcPoolMetadata(pool), ...metadata };
  },
});

export const poolCommands = [
  getPool,
  createPool,
  getQuote,
  swap,
  transferPoolCreator,
  createPoolMetadata,
];
