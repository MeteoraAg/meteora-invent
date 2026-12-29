import {
  ActivationType,
  BaseFeeMode,
  CollectFeeMode,
  CpAmm,
  deriveConfigAddress,
  deriveCustomizablePoolAddress,
  derivePoolAddress,
  getBaseFeeParams,
  getCurrentPoint,
  getDynamicFeeParams,
  getInitialPoolInformation,
  getMaxFeeNumerator,
  getTotalTradingFeeNumerator,
  MAX_FEE_BPS_V1,
  MAX_SQRT_PRICE,
  MIN_FEE_BPS,
  MIN_SQRT_PRICE,
  NATIVE_MINT,
  unwrapSOLInstruction,
  type PoolFeesParams,
} from '@meteora-ag/cp-amm-sdk';
import { generateKeyPairSigner, type Address } from '@solana/kit';
import { z } from 'zod';
import { toBaseUnits } from '../../core/amount';
import { defineCommand } from '../../core/command';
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
} from '../../core/schema';
import {
  COLLECT_FEE_MODES,
  createClient,
  fetchTokens,
  liquidityAmounts,
  loadPool,
  paid,
  pool,
  priceOf,
  sqrtPriceOf,
  toUi,
  type Token,
} from './shared';

const ACTIVATION_TYPES = { slot: ActivationType.Slot, timestamp: ActivationType.Timestamp };

const feeBps = (description: string) => bps(description, { min: MIN_FEE_BPS, max: MAX_FEE_BPS_V1 });

const scheduleFields = {
  startingFeeBps: feeBps('Fee at the start of the schedule'),
  endingFeeBps: feeBps('Fee at the end of the schedule'),
  periods: integer('Number of steps the fee falls in', { min: 1 }),
};

const baseFee = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('fixed'), feeBps: feeBps('Fee of every swap') }),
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
  'time-linear': BaseFeeMode.FeeTimeSchedulerLinear,
  'time-exponential': BaseFeeMode.FeeTimeSchedulerExponential,
  'market-cap-linear': BaseFeeMode.FeeMarketCapSchedulerLinear,
  'market-cap-exponential': BaseFeeMode.FeeMarketCapSchedulerExponential,
} as const;

const parameters = z.strictObject({
  baseFee,
  dynamicFee: flag('Add a fee that rises with volatility, up to 20% of the base fee'),
  collectFeeIn: z.enum(['both', 'quote', 'compounding']).prefault('both').meta({
    description:
      'both takes the fee in the output of each swap, quote always in the quote token, compounding adds a share of the quote fee to the liquidity',
  }),
  compoundingFeeBps: bps('Share of the fee that compounds. Only for compounding').optional(),
  minPrice: price('Lowest price of the pool. Defaults to the lowest possible').optional(),
  maxPrice: price('Highest price of the pool. Defaults to the highest possible').optional(),
  activationType: activationType(),
});

type Parameters = z.output<typeof parameters>;

function toBaseFeeParameters(fee: Parameters['baseFee']) {
  if (fee.mode === 'fixed') {
    return getBaseFeeParams({
      baseFeeMode: BaseFeeMode.FeeTimeSchedulerLinear,
      feeTimeSchedulerParam: {
        startingFeeBps: fee.feeBps,
        endingFeeBps: fee.feeBps,
        numberOfPeriod: 0,
        totalDuration: 0,
      },
    });
  }
  const schedule = {
    startingFeeBps: fee.startingFeeBps,
    endingFeeBps: fee.endingFeeBps,
    numberOfPeriod: fee.periods,
  };
  return 'duration' in fee
    ? getBaseFeeParams({
        baseFeeMode: SCHEDULE_MODES[fee.mode],
        feeTimeSchedulerParam: { ...schedule, totalDuration: fee.duration },
      })
    : getBaseFeeParams({
        baseFeeMode: SCHEDULE_MODES[fee.mode],
        feeMarketCapSchedulerParam: {
          ...schedule,
          priceMultiple: fee.priceMultiple,
          schedulerExpirationDuration: fee.expiration,
        },
      });
}

function toPoolFees(input: Parameters): PoolFeesParams {
  const { baseFee: fee, collectFeeIn, compoundingFeeBps } = input;
  if ((collectFeeIn === 'compounding') !== (compoundingFeeBps !== undefined)) {
    throw invalidInput('Set compoundingFeeBps with a collectFeeIn of compounding, and only then');
  }
  const settledFeeBps = fee.mode === 'fixed' ? fee.feeBps : fee.endingFeeBps;
  return {
    baseFee: toBaseFeeParameters(fee),
    compoundingFeeBps: compoundingFeeBps ?? 0,
    padding: 0,
    dynamicFee: input.dynamicFee ? getDynamicFeeParams(settledFeeBps) : null,
  };
}

/** The price bounds of a pool with these parameters. A compounding pool has none. */
function priceRange(input: Parameters, base: Token, quote: Token) {
  const { collectFeeIn, minPrice, maxPrice } = input;
  if (collectFeeIn === 'compounding' && (minPrice || maxPrice)) {
    throw invalidInput('A compounding pool covers every price, drop minPrice and maxPrice');
  }
  return {
    sqrtMinPrice: minPrice ? sqrtPriceOf(minPrice, base, quote) : MIN_SQRT_PRICE,
    sqrtMaxPrice: maxPrice ? sqrtPriceOf(maxPrice, base, quote) : MAX_SQRT_PRICE,
  };
}

const createPoolInput = z.strictObject({
  baseMint: address('Mint of the token being priced'),
  quoteMint: address('Mint of the token prices are in').prefault(NATIVE_MINT),
  baseAmount: amount('Most base tokens to deposit'),
  quoteAmount: amount(
    'Most quote tokens to deposit. Without it the pool holds only base tokens and the initial price is its lowest'
  ).optional(),
  initialPrice: price('Quote tokens per base token'),
  type: z.enum(['custom', 'config']).prefault('custom').meta({
    description: 'custom takes your parameters, config takes the settings of a static config',
  }),
  configIndex: integer('Index of the static config, for config').optional(),
  parameters: parameters.optional().meta({ description: 'Pool settings, for custom' }),
  activationPoint: point('Slot or timestamp at which swaps open. Defaults to now').optional(),
  lockLiquidity: flag('Lock the first position for good. It can never be withdrawn'),
  creator: address(
    'Wallet that gets the first position and can add rewards. Defaults to the wallet'
  ).optional(),
});

type CreatePoolInput = z.output<typeof createPoolInput>;

interface PoolSettings {
  collectFeeMode: CollectFeeMode;
  sqrtMinPrice: bigint;
  sqrtMaxPrice: bigint;
  source: { config: Address } | { parameters: Parameters };
}

async function loadSettings(
  client: CpAmm,
  { type, configIndex, parameters }: CreatePoolInput,
  base: Token,
  quote: Token
): Promise<PoolSettings> {
  if (type === 'config') {
    if (parameters) {
      throw invalidInput('parameters needs --type custom');
    }
    if (configIndex === undefined) {
      throw invalidInput('--config-index is required for a config pool');
    }
    const config = await deriveConfigAddress(BigInt(configIndex));
    const { collectFeeMode, sqrtMinPrice, sqrtMaxPrice } = await client.fetchConfigState(config);
    return { collectFeeMode, sqrtMinPrice, sqrtMaxPrice, source: { config } };
  }
  if (configIndex !== undefined) {
    throw invalidInput('--config-index needs --type config');
  }
  if (!parameters) {
    throw invalidInput('parameters is required for a custom pool');
  }
  return {
    collectFeeMode: COLLECT_FEE_MODES[parameters.collectFeeIn],
    ...priceRange(parameters, base, quote),
    source: { parameters },
  };
}

/** A pool without quote tokens starts at its lowest price, which only custom parameters can set. */
function startAtLowestPrice(
  settings: PoolSettings,
  initSqrtPrice: bigint,
  base: Token,
  quote: Token
): PoolSettings {
  const { collectFeeMode, sqrtMinPrice, source } = settings;
  if (collectFeeMode === CollectFeeMode.Compounding) {
    throw invalidInput('A compounding pool needs --quote-amount');
  }
  if ('config' in source && initSqrtPrice !== sqrtMinPrice) {
    throw invalidInput(
      `A pool of this config without quote tokens starts at ${priceOf(sqrtMinPrice, base, quote)}. Pass --quote-amount, or use --type custom`
    );
  }
  if ('parameters' in source && source.parameters.minPrice) {
    throw invalidInput('Without --quote-amount the initial price is the lowest, drop minPrice');
  }
  return { ...settings, sqrtMinPrice: initSqrtPrice };
}

/** The most liquidity the amounts buy at the initial price, and what it costs. */
function planDeposit(
  client: CpAmm,
  input: CreatePoolInput,
  { collectFeeMode, sqrtMinPrice, sqrtMaxPrice }: PoolSettings,
  initSqrtPrice: bigint,
  base: Token,
  quote: Token
) {
  const maxBase = toBaseUnits(input.baseAmount, base.mint.data.decimals);
  let liquidityDelta: bigint;
  if (input.quoteAmount === undefined) {
    liquidityDelta = client.preparePoolCreationSingleSide({
      tokenAAmount: maxBase,
      initSqrtPrice,
      minSqrtPrice: sqrtMinPrice,
      maxSqrtPrice: sqrtMaxPrice,
      tokenAInfo: base,
      collectFeeMode,
    });
  } else {
    if (
      collectFeeMode !== CollectFeeMode.Compounding &&
      (initSqrtPrice <= sqrtMinPrice || initSqrtPrice >= sqrtMaxPrice)
    ) {
      throw invalidInput(
        `--initial-price must be between ${priceOf(sqrtMinPrice, base, quote)} and ${priceOf(sqrtMaxPrice, base, quote)} to deposit both tokens`
      );
    }
    liquidityDelta = client.getLiquidityDelta({
      maxAmountTokenA: maxBase,
      maxAmountTokenB: toBaseUnits(input.quoteAmount, quote.mint.data.decimals),
      sqrtPrice: initSqrtPrice,
      sqrtMinPrice,
      sqrtMaxPrice,
      tokenAInfo: base,
      tokenBInfo: quote,
      collectFeeMode,
    });
  }
  const required = getInitialPoolInformation(
    collectFeeMode,
    sqrtMinPrice,
    sqrtMaxPrice,
    initSqrtPrice,
    liquidityDelta
  );
  return {
    liquidityDelta,
    tokenAAmount: paid(required.tokenAAmount, base),
    tokenBAmount: paid(required.tokenBAmount, quote),
  };
}

const createPool = defineCommand({
  name: 'damm-v2-create-pool',
  product: 'damm-v2',
  access: 'write',
  summary: 'Create a pool with your own settings or from a static config, and seed it',
  input: createPoolInput,
  async run(context, input) {
    const { baseMint, quoteMint, lockLiquidity } = input;
    const client = createClient(context);
    const wallet = await context.wallet();
    if (lockLiquidity && input.creator && input.creator !== wallet.address) {
      throw invalidInput('--lock-liquidity needs the creator to sign, drop --creator');
    }
    const [base, quote] = await fetchTokens(context, baseMint, quoteMint);
    const initSqrtPrice = sqrtPriceOf(input.initialPrice, base, quote);
    const loaded = await loadSettings(client, input, base, quote);
    const settings =
      input.quoteAmount === undefined
        ? startAtLowestPrice(loaded, initSqrtPrice, base, quote)
        : loaded;
    const deposit = planDeposit(client, input, settings, initSqrtPrice, base, quote);

    const { source, collectFeeMode, sqrtMinPrice, sqrtMaxPrice } = settings;
    const positionNft = await generateKeyPairSigner();
    const params = {
      ...(lockLiquidity
        ? { creator: wallet, isLockLiquidity: true }
        : { creator: input.creator ?? wallet.address }),
      ...deposit,
      payer: wallet,
      positionNft,
      tokenAMint: baseMint,
      tokenBMint: quoteMint,
      tokenAProgram: base.mint.programAddress,
      tokenBProgram: quote.mint.programAddress,
      initSqrtPrice,
      activationPoint: input.activationPoint ?? null,
    };
    const { instructions } =
      'config' in source
        ? await client.createPool({ ...params, config: source.config })
        : await client.createCustomPool({
            ...params,
            sqrtMinPrice,
            sqrtMaxPrice,
            poolFees: toPoolFees(source.parameters),
            collectFeeMode,
            activationType: ACTIVATION_TYPES[source.parameters.activationType],
            hasAlphaVault: false,
          });
    // The SDK wraps SOL for a new pool and leaves the wrapped account open.
    const unwrap = [baseMint, quoteMint].includes(NATIVE_MINT)
      ? [await unwrapSOLInstruction(wallet)]
      : [];

    await context.send({ label: 'Create pool', instructions: [...instructions, ...unwrap] });
    return {
      pool:
        'config' in source
          ? await derivePoolAddress(source.config, baseMint, quoteMint)
          : await deriveCustomizablePoolAddress(baseMint, quoteMint),
      position: positionNft.address,
      baseMint,
      quoteMint,
      initialPrice: priceOf(initSqrtPrice, base, quote),
      baseAmount: toUi(base, deposit.tokenAAmount),
      quoteAmount: toUi(quote, deposit.tokenBAmount),
    };
  },
});

const getPool = defineCommand({
  name: 'damm-v2-get-pool',
  product: 'damm-v2',
  access: 'read',
  summary: 'Show the price, liquidity, fee and rewards of a pool',
  input: z.strictObject({ pool: pool() }),
  async run(context, input) {
    const { state, base, quote } = await loadPool(context, input.pool);
    const now = await getCurrentPoint(context.rpc, state.activationType);
    const feeNumerator = getTotalTradingFeeNumerator(
      state.poolFees,
      now,
      state.activationPoint,
      getMaxFeeNumerator(state.feeVersion),
      state.sqrtPrice
    );
    const reserves = liquidityAmounts(state, state.liquidity);
    const isCompounding = state.collectFeeMode === CollectFeeMode.Compounding;
    return {
      pool: input.pool,
      baseMint: state.tokenAMint,
      quoteMint: state.tokenBMint,
      price: priceOf(state.sqrtPrice, base, quote),
      minPrice: isCompounding ? undefined : priceOf(state.sqrtMinPrice, base, quote),
      maxPrice: isCompounding ? undefined : priceOf(state.sqrtMaxPrice, base, quote),
      baseReserve: toUi(base, reserves.base),
      quoteReserve: toUi(quote, reserves.quote),
      // A fee numerator of 100000 is one basis point.
      currentFeeBps: Number(feeNumerator) / 100_000,
      collectFeeIn: Object.entries(COLLECT_FEE_MODES).find(
        ([, mode]) => mode === state.collectFeeMode
      )![0],
      dynamicFee: state.poolFees.dynamicFee.initialized !== 0,
      activationType: state.activationType === ActivationType.Slot ? 'slot' : 'timestamp',
      activationPoint: state.activationPoint,
      creator: state.creator,
      rewards: state.rewardInfos.flatMap((reward, rewardIndex) =>
        reward.initialized
          ? {
              rewardIndex,
              mint: reward.mint,
              funder: reward.funder,
              duration: reward.rewardDuration,
              endTime: reward.rewardDurationEnd,
            }
          : []
      ),
    };
  },
});

export const poolCommands = [getPool, createPool];
