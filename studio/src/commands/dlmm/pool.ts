import DLMM, {
  ActivationType,
  CollectFeeMode,
  ConcreteFunctionType,
  deriveCustomizablePermissionlessLbPair,
  deriveLbPairWithPresetParamWithIndexKey,
  getFeeMode,
  getProgramAddress,
  isSupportLimitOrder,
  PairStatus,
  PairType,
} from '@meteora-ag/dlmm';
import type { Address } from '@solana/kit';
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
import { fetchDecimals, NATIVE_MINT } from '../../core/token';
import { binAtOrBelow, loadPool, pool, priceGrid, priceOfBin, sdkPriceOfBin } from './shared';

const ACTIVATION_TYPES = { slot: ActivationType.Slot, timestamp: ActivationType.Timestamp };
const COLLECT_FEE_MODES = { input: CollectFeeMode.InputOnly, quote: CollectFeeMode.OnlyY };
const PAIR_TYPES: Record<number, string> = {
  [PairType.Permissionless]: 'preset',
  [PairType.PermissionlessV2]: 'preset',
  [PairType.CustomizablePermissionless]: 'launch',
  [PairType.Permissioned]: 'permissioned',
};

/** Bin arrays read for a quote. A swap that needs more than these does not fit in a transaction. */
const SWAP_BIN_ARRAYS = 15;
/** Bin arrays past the quoted ones, in case the price moves before the swap lands. */
const EXTRA_BIN_ARRAYS = 2;

const getPool = defineCommand({
  name: 'dlmm-get-pool',
  product: 'dlmm',
  access: 'read',
  summary: 'Show the price, tokens, fees and settings of a pool',
  input: z.strictObject({ pool: pool() }),
  async run(context, input) {
    const dlmm = await loadPool(context, input.pool);
    const { lbPair, tokenX, tokenY } = dlmm;
    const grid = priceGrid(dlmm);
    return {
      pool: input.pool,
      type: PAIR_TYPES[lbPair.pairType],
      tokenX: tokenX.publicKey,
      tokenY: tokenY.publicKey,
      price: priceOfBin(grid, lbPair.activeId),
      activeBin: lbPair.activeId,
      binStep: lbPair.binStep,
      baseFeeBps: dlmm.getFeeInfo().baseFeeRatePercentage.mul(100).toNumber(),
      currentFeeBps: dlmm.getDynamicFee().mul(100).toNumber(),
      protocolFeePercentage: lbPair.parameters.protocolShare / 100,
      collectFeeIn: lbPair.parameters.collectFeeMode === CollectFeeMode.OnlyY ? 'quote' : 'input',
      limitOrders: isSupportLimitOrder(lbPair),
      enabled: lbPair.status === PairStatus.Enabled,
      activationType: lbPair.activationType === ActivationType.Slot ? 'slot' : 'timestamp',
      activationPoint: lbPair.activationPoint,
      reserveX: toUiAmount(tokenX.amount, grid.decimalsX),
      reserveY: toUiAmount(tokenY.amount, grid.decimalsY),
      rewardMints: dlmm.rewards.flatMap((reward) => (reward ? [reward.publicKey] : [])),
      creator: lbPair.creator,
    };
  },
});

/** The preset with this bin step and base fee for a pool that accepts limit orders. */
async function findPreset(
  { rpc }: Context,
  binStep: number,
  baseFeeBps: number,
  collectFeeMode: CollectFeeMode
): Promise<Address> {
  const { presetParameter2 } = await DLMM.getAllPresetParameters(rpc);
  const presets = presetParameter2
    .filter(
      ({ account }) =>
        account.concreteFunctionType === ConcreteFunctionType.LimitOrder &&
        account.collectFeeMode === collectFeeMode
    )
    .map(({ publicKey, account }) => ({
      publicKey,
      index: account.index,
      binStep: account.binStep,
      baseFeeBps:
        (account.baseFactor * account.binStep * 10 ** account.baseFeePowerFactor) / 10_000,
    }))
    .sort((a, b) => a.binStep - b.binStep || a.baseFeeBps - b.baseFeeBps || a.index - b.index);
  const preset = presets.find(
    (candidate) => candidate.binStep === binStep && candidate.baseFeeBps === baseFeeBps
  );
  if (!preset) {
    const offered = presets.map((item) => `${item.binStep}/${item.baseFeeBps}`);
    throw invalidInput(
      `No preset has a bin step of ${binStep} and a base fee of ${baseFeeBps} bps. Presets (bin step/base fee bps): ${[...new Set(offered)].join(', ') || 'none'}`
    );
  }
  return preset.publicKey;
}

const createPool = defineCommand({
  name: 'dlmm-create-pool',
  product: 'dlmm',
  access: 'write',
  summary: 'Create a pool from a public preset, or a launch pool with its own activation',
  input: z.strictObject({
    baseMint: address('Mint of the token being priced, token X of the pool'),
    quoteMint: address('Mint of the token prices are in, token Y of the pool').prefault(
      NATIVE_MINT
    ),
    initialPrice: price('Quote tokens per base token. Rounds down to a bin'),
    type: z.enum(['preset', 'launch']).prefault('preset').meta({
      description:
        'preset takes the settings of a public preset. launch creates the one customizable pool of the two tokens',
    }),
    binStep: integer('Price step between bins in basis points', { min: 1, max: 400 }),
    baseFeeBps: bps('Fee of every swap before the volatility fee', { min: 1, max: 1000 }),
    collectFeeIn: z
      .enum(['input', 'quote'])
      .prefault('input')
      .meta({ description: 'Token of the fee: the input of each swap, or always the quote token' }),
    activationType: activationType(),
    activationPoint: point(
      'When swaps open, for launch. Defaults to as soon as the pool exists'
    ).optional(),
    creatorCanDisable: flag(
      'Let the wallet disable and enable a launch pool with dlmm-set-pool-status'
    ),
  }),
  async run(context, input) {
    const { baseMint, quoteMint, binStep, baseFeeBps } = input;
    const creator = await context.wallet();
    const [decimalsX, decimalsY] = await fetchDecimals(context, [baseMint, quoteMint]);
    const grid = { decimalsX, decimalsY, binStep };
    const activeId = binAtOrBelow(grid, input.initialPrice);
    const collectFeeMode = COLLECT_FEE_MODES[input.collectFeeIn];
    const programAddress = getProgramAddress();

    let poolAddress: Address;
    let created: Awaited<ReturnType<typeof DLMM.createLbPair2>>;
    if (input.type === 'preset') {
      if (input.activationPoint !== undefined || input.creatorCanDisable) {
        throw invalidInput('--activation-point and --creator-can-disable need --type launch');
      }
      const preset = await findPreset(context, binStep, baseFeeBps, collectFeeMode);
      [poolAddress] = await deriveLbPairWithPresetParamWithIndexKey(
        preset,
        baseMint,
        quoteMint,
        programAddress
      );
      created = await DLMM.createLbPair2(
        context.rpc,
        creator,
        baseMint,
        quoteMint,
        preset,
        activeId
      );
    } else {
      if ((baseFeeBps * 10_000) % binStep !== 0) {
        throw invalidInput(
          `A base fee of ${baseFeeBps} bps does not work with a bin step of ${binStep}: 10000 times the fee has to be a multiple of the bin step`
        );
      }
      if (
        await DLMM.getCustomizablePermissionlessLbPairIfExists(context.rpc, baseMint, quoteMint)
      ) {
        throw invalidInput('These two tokens already have a launch pool');
      }
      [poolAddress] = await deriveCustomizablePermissionlessLbPair(
        baseMint,
        quoteMint,
        programAddress
      );
      created = await DLMM.createCustomizablePermissionlessLbPair2(
        context.rpc,
        binStep,
        baseMint,
        quoteMint,
        activeId,
        baseFeeBps,
        ACTIVATION_TYPES[input.activationType],
        false,
        creator,
        input.activationPoint,
        input.creatorCanDisable,
        ConcreteFunctionType.LimitOrder,
        collectFeeMode
      );
    }

    await context.send({ label: 'Create pool', instructions: created.instructions });
    return {
      pool: poolAddress,
      baseMint,
      quoteMint,
      initialPrice: priceOfBin(grid, activeId),
    };
  },
});

const swapInput = {
  pool: pool(),
  inputMint: address('Mint of the token to pay with, one of the two of the pool'),
  amountIn: amount('Amount to pay').optional(),
  amountOut: amount('Amount to receive, instead of --amount-in').optional(),
};

async function loadSwap(context: Context, input: { pool: Address; inputMint: Address }) {
  const dlmm = await loadPool(context, input.pool);
  const { tokenX, tokenY } = dlmm;
  const swapForY = input.inputMint === tokenX.publicKey;
  if (!swapForY && input.inputMint !== tokenY.publicKey) {
    throw invalidInput(`--input-mint must be ${tokenX.publicKey} or ${tokenY.publicKey}`);
  }
  const [tokenIn, tokenOut] = swapForY ? [tokenX, tokenY] : [tokenY, tokenX];
  const binArrays = await dlmm.getBinArrayForSwap(swapForY, SWAP_BIN_ARRAYS);
  return { dlmm, swapForY, tokenIn, tokenOut, binArrays };
}

type Swap = Awaited<ReturnType<typeof loadSwap>>;

function quoteExactIn(
  { dlmm, swapForY, tokenIn, binArrays }: Swap,
  amountIn: string,
  slippage: number
) {
  const inAmount = toBaseUnits(amountIn, tokenIn.mint.data.decimals);
  const quote = dlmm.swapQuote(inAmount, swapForY, slippage, binArrays, false, EXTRA_BIN_ARRAYS);
  return { inAmount, ...quote };
}

function quoteExactOut(
  { dlmm, swapForY, tokenOut, binArrays }: Swap,
  amountOut: string,
  slippage: number
) {
  const outAmount = toBaseUnits(amountOut, tokenOut.mint.data.decimals);
  return dlmm.swapQuoteExactOut(outAmount, swapForY, slippage, binArrays, EXTRA_BIN_ARRAYS);
}

const getQuote = defineCommand({
  name: 'dlmm-get-quote',
  product: 'dlmm',
  access: 'read',
  summary: 'Quote a swap for an exact input or an exact output',
  input: z.strictObject(swapInput),
  async run(context, input) {
    const { amountIn, amountOut } = exactlyOneAmount(input);
    const loaded = await loadSwap(context, input);
    const { dlmm, swapForY, tokenIn, tokenOut } = loaded;
    const toUiIn = (value: bigint) => toUiAmount(value, tokenIn.mint.data.decimals);
    const toUiOut = (value: bigint) => toUiAmount(value, tokenOut.mint.data.decimals);
    let amounts;
    let fee: bigint;
    if (amountIn !== undefined) {
      const quote = quoteExactIn(loaded, amountIn, 0);
      amounts = { amountIn, amountOut: toUiOut(quote.outAmount) };
      fee = quote.fee;
    } else {
      const quote = quoteExactOut(loaded, amountOut, 0);
      amounts = { amountIn: toUiIn(quote.inAmount), amountOut };
      fee = quote.fee;
    }
    const { feeOnInput } = getFeeMode(dlmm.lbPair, swapForY);
    return {
      pool: input.pool,
      inputMint: tokenIn.publicKey,
      outputMint: tokenOut.publicKey,
      ...amounts,
      fee: feeOnInput ? toUiIn(fee) : toUiOut(fee),
      feeMint: feeOnInput ? tokenIn.publicKey : tokenOut.publicKey,
    };
  },
});

function exactlyOneAmount({ amountIn, amountOut }: { amountIn?: string; amountOut?: string }) {
  if (amountIn !== undefined && amountOut === undefined) {
    return { amountIn };
  }
  if (amountOut !== undefined && amountIn === undefined) {
    return { amountOut };
  }
  throw invalidInput('Pass either --amount-in or --amount-out');
}

const swap = defineCommand({
  name: 'dlmm-swap',
  product: 'dlmm',
  access: 'write',
  summary: 'Swap one token of a pool for the other, with an exact input or an exact output',
  input: z.strictObject({ ...swapInput, slippageBps: slippageBps() }),
  async run(context, input) {
    const { amountIn, amountOut } = exactlyOneAmount(input);
    const user = await context.wallet();
    const loaded = await loadSwap(context, input);
    const { dlmm, tokenIn, tokenOut } = loaded;
    const accounts = {
      inToken: tokenIn.publicKey,
      outToken: tokenOut.publicKey,
      lbPair: input.pool,
      user,
    };
    const toUiIn = (value: bigint) => toUiAmount(value, tokenIn.mint.data.decimals);
    const toUiOut = (value: bigint) => toUiAmount(value, tokenOut.mint.data.decimals);
    const result = { pool: input.pool, inputMint: accounts.inToken, outputMint: accounts.outToken };

    if (amountIn !== undefined) {
      const quote = quoteExactIn(loaded, amountIn, input.slippageBps);
      const { instructions } = await dlmm.swap({
        ...accounts,
        inAmount: quote.inAmount,
        minOutAmount: quote.minOutAmount,
        binArraysPubkey: quote.binArraysPubkey,
      });
      await context.send({ label: 'Swap', instructions });
      return {
        ...result,
        amountIn,
        quotedAmountOut: toUiOut(quote.outAmount),
        minimumAmountOut: toUiOut(quote.minOutAmount),
      };
    }

    const quote = quoteExactOut(loaded, amountOut, input.slippageBps);
    const { instructions } = await dlmm.swapExactOut({
      ...accounts,
      outAmount: quote.outAmount,
      maxInAmount: quote.maxInAmount,
      binArraysPubkey: quote.binArraysPubkey,
    });
    await context.send({ label: 'Swap', instructions });
    return {
      ...result,
      amountOut,
      quotedAmountIn: toUiIn(quote.inAmount),
      maximumAmountIn: toUiIn(quote.maxInAmount),
    };
  },
});

const syncPrice = defineCommand({
  name: 'dlmm-sync-price',
  product: 'dlmm',
  access: 'write',
  summary: 'Move the price of a pool to the market price, past bins without liquidity',
  input: z.strictObject({
    pool: pool(),
    price: price('Token Y per token X. Rounds down to a bin'),
  }),
  async run(context, input) {
    const dlmm = await loadPool(context, input.pool);
    const grid = priceGrid(dlmm);
    const binId = binAtOrBelow(grid, input.price);
    const { instructions } = await dlmm.syncWithMarketPrice(
      sdkPriceOfBin(grid, binId),
      await context.wallet()
    );
    await context.send({ label: 'Sync price', instructions });
    return { pool: input.pool, price: priceOfBin(grid, binId) };
  },
});

const increaseOracleLength = defineCommand({
  name: 'dlmm-increase-oracle-length',
  product: 'dlmm',
  access: 'write',
  summary: 'Add observations to the price oracle of a pool',
  input: z.strictObject({ pool: pool(), length: integer('Observations to add', { min: 1 }) }),
  async run(context, input) {
    const dlmm = await loadPool(context, input.pool);
    const { instructions } = await dlmm.increaseOracleLength(
      BigInt(input.length),
      await context.wallet()
    );
    await context.send({ label: 'Increase oracle length', instructions });
    return { pool: input.pool, oracle: dlmm.lbPair.oracle };
  },
});

const setPoolStatus = defineCommand({
  name: 'dlmm-set-pool-status',
  product: 'dlmm',
  access: 'write',
  summary: 'Enable or disable a launch pool that the wallet created with --creator-can-disable',
  input: z.strictObject({
    pool: pool(),
    enabled: z.boolean().meta({
      description: 'Whether the pool trades. After activation it can only be enabled',
    }),
  }),
  async run(context, input) {
    const dlmm = await loadPool(context, input.pool);
    const { instructions } = await dlmm.setPairStatusPermissionless(
      input.enabled,
      await context.wallet()
    );
    await context.send({ label: 'Set pool status', instructions });
    return { pool: input.pool, enabled: input.enabled };
  },
});

export const poolCommands = [
  getPool,
  createPool,
  getQuote,
  swap,
  syncPrice,
  increaseOracleLength,
  setPoolStatus,
];
