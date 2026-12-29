import { getCurrentPoint, SwapMode } from '@meteora-ag/cp-amm-sdk';
import type { Address } from '@solana/kit';
import { z } from 'zod';
import { toBaseUnits, withSlippage } from '../../core/amount';
import { defineCommand } from '../../core/command';
import type { Context } from '../../core/context';
import { invalidInput } from '../../core/errors';
import { address, amount, slippageBps } from '../../core/schema';
import { createClient, loadPool, pool, poolAccounts, toUi } from './shared';

const swapInput = {
  pool: pool(),
  inputMint: address('Mint of the token to pay with, one of the two of the pool'),
  amountIn: amount('Amount to pay. Pass this or amountOut').optional(),
  amountOut: amount('Amount to receive. Pass this or amountIn').optional(),
};

async function quoteSwap(
  context: Context,
  input: { pool: Address; inputMint: Address; amountIn?: string; amountOut?: string }
) {
  if ((input.amountIn === undefined) === (input.amountOut === undefined)) {
    throw invalidInput('Pass either --amount-in or --amount-out');
  }
  const loadedPool = await loadPool(context, input.pool);
  const { state, base, quote } = loadedPool;
  const sellsBase = input.inputMint === state.tokenAMint;
  if (!sellsBase && input.inputMint !== state.tokenBMint) {
    throw invalidInput(`--input-mint must be ${state.tokenAMint} or ${state.tokenBMint}`);
  }
  const [tokenIn, tokenOut] = sellsBase ? [base, quote] : [quote, base];
  // Without slippage the quote's minimum output and maximum input are the expected amounts.
  const common = {
    inputTokenMint: input.inputMint,
    slippage: 0,
    poolState: state,
    currentPoint: await getCurrentPoint(context.rpc, state.activationType),
    inputTokenInfo: tokenIn,
    outputTokenInfo: tokenOut,
    tokenADecimal: base.mint.data.decimals,
    tokenBDecimal: quote.mint.data.decimals,
    hasReferral: false,
  };
  const client = createClient(context);
  const outputMint = tokenOut.mint.address;

  if (input.amountIn !== undefined) {
    const amountIn = toBaseUnits(input.amountIn, tokenIn.mint.data.decimals);
    const quoted = client.getQuote2({ ...common, swapMode: SwapMode.ExactIn, amountIn });
    return {
      loadedPool,
      outputMint,
      swapMode: SwapMode.ExactIn as const,
      amountIn,
      amountOut: quoted.minimumAmountOut!,
      tokenIn,
      tokenOut,
    };
  }
  const amountOut = toBaseUnits(input.amountOut!, tokenOut.mint.data.decimals);
  const quoted = client.getQuote2({ ...common, swapMode: SwapMode.ExactOut, amountOut });
  return {
    loadedPool,
    outputMint,
    swapMode: SwapMode.ExactOut as const,
    amountIn: quoted.maximumAmountIn!,
    amountOut,
    tokenIn,
    tokenOut,
  };
}

const getQuote = defineCommand({
  name: 'damm-v2-get-quote',
  product: 'damm-v2',
  access: 'read',
  summary: 'Quote what a swap pays or costs',
  input: z.strictObject(swapInput),
  async run(context, input) {
    const { outputMint, amountIn, amountOut, tokenIn, tokenOut } = await quoteSwap(context, input);
    return {
      pool: input.pool,
      inputMint: input.inputMint,
      outputMint,
      amountIn: toUi(tokenIn, amountIn),
      amountOut: toUi(tokenOut, amountOut),
    };
  },
});

const swap = defineCommand({
  name: 'damm-v2-swap',
  product: 'damm-v2',
  access: 'write',
  summary: 'Swap one token of a pool for the other, for an exact input or output',
  input: z.strictObject({ ...swapInput, slippageBps: slippageBps() }),
  async run(context, input) {
    const payer = await context.wallet();
    const quoted = await quoteSwap(context, input);
    const { loadedPool, outputMint, amountIn, amountOut, tokenIn, tokenOut } = quoted;
    const minimumAmountOut = withSlippage(amountOut, input.slippageBps).min;
    const maximumAmountIn = withSlippage(amountIn, input.slippageBps).max;
    const { instructions } = await createClient(context).swap2({
      ...poolAccounts(loadedPool),
      ...(quoted.swapMode === SwapMode.ExactIn
        ? { swapMode: quoted.swapMode, amountIn, minimumAmountOut }
        : { swapMode: quoted.swapMode, amountOut, maximumAmountIn }),
      payer,
      pool: input.pool,
      inputTokenMint: input.inputMint,
      outputTokenMint: outputMint,
      referralTokenAccount: null,
    });
    await context.send({ label: 'Swap', instructions });
    return {
      pool: input.pool,
      inputMint: input.inputMint,
      outputMint,
      quotedAmountIn: toUi(tokenIn, amountIn),
      quotedAmountOut: toUi(tokenOut, amountOut),
      ...(quoted.swapMode === SwapMode.ExactIn
        ? { minimumAmountOut: toUi(tokenOut, minimumAmountOut) }
        : { maximumAmountIn: toUi(tokenIn, maximumAmountIn) }),
    };
  },
});

export const swapCommands = [getQuote, swap];
