import {
  ActivationType,
  BaseFeeMode,
  baseFeeParameters,
  bondingCurveActivationParameters,
  CollectFeeMode,
  DEFAULT_ADDRESS,
  deriveDynamicConfig,
  deriveStaticConfig,
  encodePoolExtensions,
  getDynamicFeeParams,
  getSqrtPriceFromTickId,
  isSupportExtension,
  MAX_OBSERVATION_LENGTH,
  MAX_TICK_SPACING,
  openActivationParameters,
  PoolExtension,
  timeBasedActivationParameters,
} from '@meteora-ag/dlmm-pro-sdk';
import type { Address } from '@solana/kit';
import { fetchAllMint } from '@solana-program/token-2022';
import { z } from 'zod';
import { toBaseUnits, toUiAmount } from '../../core/amount';
import { defineCommand } from '../../core/command';
import type { Context } from '../../core/context';
import { invalidInput } from '../../core/errors';
import {
  activationType,
  address,
  amount,
  bps,
  flag,
  integer,
  point,
  price,
  slippageBps,
} from '../../core/schema';
import { NATIVE_MINT } from '../../core/token';
import {
  createClient,
  findTokenBadges,
  loadPool,
  pool,
  priceOfSqrtPrice,
  priceOfTick,
  tickAtOrBelow,
} from './shared';

const ACTIVATION_TYPES = { slot: ActivationType.Slot, timestamp: ActivationType.Timestamp };
const COLLECT_FEE_MODES = { output: CollectFeeMode.OutputToken, quote: CollectFeeMode.OnlyY };

const scheduleFields = {
  startingFeeBps: bps('Fee at the start of the schedule', { max: 9900 }),
  endingFeeBps: bps('Fee at the end of the schedule', { max: 9900 }),
  periods: integer('Number of steps the fee falls in', { min: 1 }),
};

const baseFee = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('fixed'),
    feeBps: bps('Fee of every swap', { min: 1, max: 9900 }),
  }),
  z.strictObject({
    mode: z.enum(['time-linear', 'time-exponential']),
    ...scheduleFields,
    duration: integer('Slots or seconds from the activation point to the ending fee', { min: 1 }),
  }),
  z.strictObject({
    mode: z.enum(['market-cap-linear', 'market-cap-exponential']),
    ...scheduleFields,
    priceMultiple: integer('Multiple of the initial price at which the ending fee applies', {
      min: 2,
    }),
    expiration: integer('Slots or seconds after which the ending fee applies at any price', {
      min: 1,
    }),
  }),
]);

const SCHEDULE_MODES = {
  'time-linear': BaseFeeMode.TimeSchedulerLinear,
  'time-exponential': BaseFeeMode.TimeSchedulerExponential,
  'market-cap-linear': BaseFeeMode.MarketCapSchedulerLinear,
  'market-cap-exponential': BaseFeeMode.MarketCapSchedulerExponential,
} as const;

const activation = z.strictObject({
  swapWallet: address('Wallet that can swap before swaps open').optional(),
  addLiquidityWallet: address('Wallet that can deposit before deposits open').optional(),
  removeLiquidityWallet: address('Wallet that can withdraw before withdrawals open').optional(),
  targetSqrtPriceBps: integer(
    'Deposits and withdrawals open once the sqrt price reaches this share of the initial one (20000 is 4x the price)',
    { min: 10_001 }
  ).optional(),
  opensAt: z
    .strictObject({
      swap: point('When swaps open and fee schedules start'),
      addLiquidity: point('When deposits open'),
      removeLiquidity: point('When withdrawals open'),
    })
    .optional()
    .meta({ description: 'Slots or timestamps, at most 30 days after the pool is created' }),
});

const parameters = z.strictObject({
  tickSpacing: integer('Ticks between usable ticks. One tick is 0.01%', {
    min: 1,
    max: MAX_TICK_SPACING,
  }),
  baseFee,
  dynamicFee: flag('Add a fee that rises with volatility, up to 20% of the base fee'),
  collectFeeIn: z
    .enum(['output', 'quote'])
    .prefault('output')
    .meta({ description: 'Token of the fee: the output of each swap, or always the quote token' }),
  activationType: activationType(),
  liquidityMining: flag('Reserve the reward slots for liquidity mining'),
  activation: activation.optional().meta({ description: 'Opens the pool in stages' }),
});

type Parameters = z.output<typeof parameters>;

function toBaseFeeParameters(fee: Parameters['baseFee']) {
  if (fee.mode === 'fixed') {
    return baseFeeParameters({ baseFeeMode: BaseFeeMode.Fixed, feeBps: fee.feeBps });
  }
  const schedule = {
    startingBaseFeeBps: fee.startingFeeBps,
    endingBaseFeeBps: fee.endingFeeBps,
    numberOfPeriod: fee.periods,
  };
  return 'duration' in fee
    ? baseFeeParameters({
        ...schedule,
        baseFeeMode: SCHEDULE_MODES[fee.mode],
        totalDuration: fee.duration,
      })
    : baseFeeParameters({
        ...schedule,
        baseFeeMode: SCHEDULE_MODES[fee.mode],
        priceMultiple: fee.priceMultiple,
        schedulerExpirationDuration: fee.expiration,
      });
}

/** The program takes two activations, and the first of them has to be open unless both are set. */
function toPoolActivation({
  targetSqrtPriceBps,
  opensAt,
  ...wallets
}: z.output<typeof activation>) {
  const bondingCurve =
    targetSqrtPriceBps &&
    bondingCurveActivationParameters({ targetIncreaseBps: targetSqrtPriceBps });
  const timeBased =
    opensAt &&
    timeBasedActivationParameters({
      swapPoint: opensAt.swap,
      addLiquidityPoint: opensAt.addLiquidity,
      removeLiquidityPoint: opensAt.removeLiquidity,
    });
  return {
    whitelistedSwap: wallets.swapWallet ?? DEFAULT_ADDRESS,
    whitelistedAddLiquidity: wallets.addLiquidityWallet ?? DEFAULT_ADDRESS,
    whitelistedRemoveLiquidity: wallets.removeLiquidityWallet ?? DEFAULT_ADDRESS,
    activations:
      bondingCurve && timeBased
        ? [bondingCurve, timeBased]
        : [openActivationParameters(), bondingCurve || timeBased || openActivationParameters()],
  };
}

function toPoolParameters(input: Parameters, initialSqrtPrice: bigint) {
  const { baseFee: fee, tickSpacing } = input;
  const settledFeeBps = fee.mode === 'fixed' ? fee.feeBps : fee.endingFeeBps;
  return {
    poolFees: {
      baseFeeParameter: toBaseFeeParameters(fee),
      dynamicFeeParameter: input.dynamicFee
        ? getDynamicFeeParams(settledFeeBps, tickSpacing)
        : null,
    },
    tickSpacing,
    collectFeeMode: COLLECT_FEE_MODES[input.collectFeeIn],
    initialSqrtPrice,
    activationType: ACTIVATION_TYPES[input.activationType],
    activationPoint: input.activation?.opensAt?.swap ?? null,
    extensions: encodePoolExtensions([
      ...(input.liquidityMining ? [PoolExtension.LiquidityMining] : []),
      ...(input.activation ? [PoolExtension.ActivationAccess] : []),
    ]),
    poolActivation: input.activation ? toPoolActivation(input.activation) : null,
  };
}

const createPool = defineCommand({
  name: 'dlmm-pro-create-pool',
  product: 'dlmm-pro',
  access: 'write',
  summary: 'Create a pool from a static config, or with your own parameters as a launch pool',
  input: z.strictObject({
    baseMint: address('Mint of the token being priced, token X of the pool'),
    quoteMint: address('Mint of the token prices are in, token Y of the pool').prefault(
      NATIVE_MINT
    ),
    initialPrice: price('Quote tokens per base token. Rounds down to a usable tick'),
    type: z.enum(['static', 'launch', 'dynamic']).prefault('static').meta({
      description:
        'static takes the settings of a published config, launch takes yours, dynamic takes yours under a config issued to the wallet',
    }),
    configIndex: integer('Index of the static or dynamic config').optional(),
    parameters: parameters
      .optional()
      .meta({ description: 'Pool settings, for launch and dynamic' }),
  }),
  async run(context, { baseMint, quoteMint, initialPrice, type, configIndex, parameters }) {
    const client = createClient(context);
    const wallet = await context.wallet();
    const [[base, quote], [tokenBadgeX, tokenBadgeY]] = await Promise.all([
      fetchAllMint(context.rpc, [baseMint, quoteMint]),
      findTokenBadges(context, [baseMint, quoteMint]),
    ]);
    const accounts = {
      tokenXMint: baseMint,
      tokenYMint: quoteMint,
      creator: wallet.address,
      payer: wallet,
      tokenBadgeX,
      tokenBadgeY,
    };
    const startAt = (tickSpacing: number) => {
      const grid = {
        decimalsX: base!.data.decimals,
        decimalsY: quote!.data.decimals,
        tickSpacing,
      };
      const tick = tickAtOrBelow(grid, initialPrice);
      return { price: priceOfTick(grid, tick), sqrtPrice: getSqrtPriceFromTickId(tick) };
    };

    if (type !== 'launch' && configIndex === undefined) {
      throw invalidInput(`--config-index is required for a ${type} pool`);
    }
    if (type === 'launch' && configIndex !== undefined) {
      throw invalidInput('--config-index needs --type static or dynamic');
    }
    if (type === 'static' && parameters) {
      throw invalidInput('parameters needs --type launch or dynamic');
    }
    if (type !== 'static' && !parameters) {
      throw invalidInput(`parameters is required for a ${type} pool`);
    }

    let start: ReturnType<typeof startAt>;
    let created: Awaited<ReturnType<typeof client.pool.initializeLaunchPool>>;
    if (type === 'static') {
      const config = await deriveStaticConfig(configIndex!);
      const { tickSpacing } = await client.state.fetchStaticConfig(config);
      start = startAt(tickSpacing);
      created = await client.pool.initializePoolWithStaticConfig({
        ...accounts,
        config,
        initialSqrtPrice: start.sqrtPrice,
      });
    } else {
      start = startAt(parameters!.tickSpacing);
      const poolParameters = toPoolParameters(parameters!, start.sqrtPrice);
      created =
        type === 'launch'
          ? await client.pool.initializeLaunchPool({ ...accounts, parameters: poolParameters })
          : await client.pool.initializePoolWithDynamicConfig({
              ...accounts,
              config: await deriveDynamicConfig(wallet.address, configIndex!),
              poolCreatorAuthority: wallet,
              parameters: poolParameters,
            });
    }

    await context.send({ label: 'Create pool', instructions: created.instructions });
    return { pool: created.pool, baseMint, quoteMint, initialPrice: start.price };
  },
});

const getPool = defineCommand({
  name: 'dlmm-pro-get-pool',
  product: 'dlmm-pro',
  access: 'read',
  summary: 'Show the price, tokens and settings of a pool',
  input: z.strictObject({ pool: pool() }),
  async run(context, input) {
    const { state, grid } = await loadPool(context, input.pool);
    return {
      pool: input.pool,
      tokenX: state.tokenXMint,
      tokenY: state.tokenYMint,
      price: priceOfSqrtPrice(grid, state.sqrtPrice),
      tick: state.tickCurrentId,
      tickSpacing: state.tickSpacing,
      collectFeeIn: state.collectFeeMode === CollectFeeMode.OnlyY ? 'quote' : 'output',
      activationType: state.activationType === ActivationType.Slot ? 'slot' : 'timestamp',
      activationPoint: state.activationPoint,
      liquidityMining: isSupportExtension(state.extensions, PoolExtension.LiquidityMining),
      creator: state.creator,
    };
  },
});

const swapInput = {
  pool: pool(),
  inputMint: address('Mint of the token to pay with, one of the two of the pool'),
  amountIn: amount('Amount to pay'),
};

async function quoteSwap(
  context: Context,
  input: { pool: Address; inputMint: Address; amountIn: string },
  swapper: Address
) {
  const { state, mintX, mintY } = await loadPool(context, input.pool);
  const swapForY = input.inputMint === state.tokenXMint;
  if (!swapForY && input.inputMint !== state.tokenYMint) {
    throw invalidInput(`--input-mint must be ${state.tokenXMint} or ${state.tokenYMint}`);
  }
  const [mintIn, mintOut] = swapForY ? [mintX, mintY] : [mintY, mintX];
  const inputAmount = toBaseUnits(input.amountIn, mintIn.data.decimals);
  const { quote, ...accounts } = await createClient(context).pool.quoteExactIn({
    pool: input.pool,
    inputAmount,
    swapForY,
    swapper,
  });
  if (quote.amountLeft > 0n) {
    const filled = toUiAmount(inputAmount - quote.amountLeft, mintIn.data.decimals);
    throw invalidInput(
      `The pool has liquidity for ${filled} of ${input.amountIn}. Lower --amount-in`
    );
  }
  const amountOut = quote.transferFeeExcludedOutAmount;
  return {
    state,
    swapForY,
    inputAmount,
    accounts,
    amountOut,
    outputMint: mintOut.address,
    toUi: (value: bigint) => toUiAmount(value, mintOut.data.decimals),
  };
}

const getQuote = defineCommand({
  name: 'dlmm-pro-get-quote',
  product: 'dlmm-pro',
  access: 'read',
  summary: 'Quote a swap',
  input: z.strictObject(swapInput),
  async run(context, input) {
    const { address } = await context.wallet();
    const { amountOut, outputMint, toUi } = await quoteSwap(context, input, address);
    return { ...input, outputMint, amountOut: toUi(amountOut) };
  },
});

const swap = defineCommand({
  name: 'dlmm-pro-swap',
  product: 'dlmm-pro',
  access: 'write',
  summary: 'Swap one token of a pool for the other',
  input: z.strictObject({ ...swapInput, slippageBps: slippageBps() }),
  async run(context, input) {
    const user = await context.wallet();
    const { state, swapForY, inputAmount, accounts, amountOut, outputMint, toUi } = await quoteSwap(
      context,
      input,
      user.address
    );
    const minimumOutputAmount = (amountOut * BigInt(10_000 - input.slippageBps)) / 10_000n;
    const { instructions } = await createClient(context).pool.swap({
      ...accounts,
      pool: input.pool,
      tokenXMint: state.tokenXMint,
      tokenYMint: state.tokenYMint,
      user,
      swapForY,
      parameters: { inputAmount, minimumOutputAmount },
    });
    await context.send({ label: 'Swap', instructions });
    return {
      pool: input.pool,
      inputMint: input.inputMint,
      outputMint,
      amountIn: input.amountIn,
      quotedAmountOut: toUi(amountOut),
      minimumAmountOut: toUi(minimumOutputAmount),
    };
  },
});

const syncPrice = defineCommand({
  name: 'dlmm-pro-sync-price',
  product: 'dlmm-pro',
  access: 'write',
  summary: 'Move the price of a pool without liquidity to the market price',
  input: z.strictObject({ pool: pool(), price: price('Token Y per token X') }),
  async run(context, input) {
    const { grid } = await loadPool(context, input.pool);
    const tickId = tickAtOrBelow({ ...grid, tickSpacing: 1 }, input.price);
    const { instructions } = await createClient(context).pool.syncPoolPrice({
      pool: input.pool,
      user: await context.wallet(),
      tickId,
    });
    await context.send({ label: 'Sync price', instructions });
    return { pool: input.pool, price: priceOfTick(grid, tickId) };
  },
});

const increaseOracleLength = defineCommand({
  name: 'dlmm-pro-increase-oracle-length',
  product: 'dlmm-pro',
  access: 'write',
  summary: 'Add observations to the price oracle of a pool',
  input: z.strictObject({
    pool: pool(),
    length: integer('Observations to add', { min: 1, max: MAX_OBSERVATION_LENGTH }),
  }),
  async run(context, input) {
    const { instructions, oracle } = await createClient(context).pool.increaseOracleLength({
      pool: input.pool,
      payer: await context.wallet(),
      lengthToAdd: input.length,
    });
    await context.send({ label: 'Increase oracle length', instructions });
    return { pool: input.pool, oracle };
  },
});

const claimPartnerFee = defineCommand({
  name: 'dlmm-pro-claim-partner-fee',
  product: 'dlmm-pro',
  access: 'write',
  summary: 'Claim the fees a pool collected for the wallet as its partner',
  input: z.strictObject({ pool: pool() }),
  async run(context, input) {
    const { state, grid } = await loadPool(context, input.pool);
    const { pendingFeeX, pendingFeeY } = state.poolPartner;
    const { instructions } = await createClient(context).pool.claimPartnerFee({
      pool: input.pool,
      tokenXMint: state.tokenXMint,
      tokenYMint: state.tokenYMint,
      signer: await context.wallet(),
      maxAmountX: pendingFeeX,
      maxAmountY: pendingFeeY,
    });
    await context.send({ label: 'Claim partner fee', instructions });
    return {
      pool: input.pool,
      feeX: toUiAmount(pendingFeeX, grid.decimalsX),
      feeY: toUiAmount(pendingFeeY, grid.decimalsY),
    };
  },
});

export const poolCommands = [
  getPool,
  createPool,
  getQuote,
  swap,
  syncPrice,
  increaseOracleLength,
  claimPartnerFee,
];
