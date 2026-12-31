import { decodeLimitOrderDataFromData, deriveLimitOrder } from '@meteora-ag/dlmm-pro-sdk';
import { fetchEncodedAccount, generateKeyPairSigner } from '@solana/kit';
import { z } from 'zod';
import { toBaseUnits, toUiAmount } from '../../core/amount';
import { defineCommand } from '../../core/command';
import { address, amount, flag, price } from '../../core/schema';
import {
  loadPool,
  priceOfSqrtPrice,
  priceOfTick,
  tickAtOrAbove,
  tickAtOrBelow,
} from '../dlmm-pro/shared';
import { createZap, toStep } from './shared';

const placeCrossedLimitOrder = defineCommand({
  name: 'zap-place-crossed-limit-order',
  product: 'zap',
  access: 'write',
  summary: 'Swap on a DLMM Pro pool up to a price and leave what remains there as a limit order',
  input: z.strictObject({
    pool: address('Pool address'),
    side: z
      .enum(['bid', 'ask'])
      .meta({ description: 'bid buys token X with token Y, ask sells token X for token Y' }),
    price: price('Token Y per token X. A bid rounds down to a usable tick, an ask rounds up'),
    amount: amount(
      'Token Y to spend for a bid, token X to sell for an ask, including any transfer fee'
    ),
    allowPartialFill: flag(
      'When the swap cannot reach the price, keep what it filled and the rest in the wallet'
    ),
  }),
  async run(context, input) {
    const owner = await context.wallet();
    const { grid, state, mintX, mintY } = await loadPool(context, input.pool);
    const isAskSide = input.side === 'ask';
    const { decimals } = (isAskSide ? mintX : mintY).data;
    const tickId = isAskSide ? tickAtOrAbove(grid, input.price) : tickAtOrBelow(grid, input.price);

    const nftMint = await generateKeyPairSigner();
    const built = await createZap(context).openDlmmProCrossedLimitOrder({
      user: owner,
      pool: input.pool,
      nftMint,
      isAskSide,
      amount: toBaseUnits(input.amount, decimals),
      tickId,
      allowPartialFill: input.allowPartialFill,
    });
    await context.send(toStep('Place crossed limit order', built));

    const placed = {
      pool: input.pool,
      side: input.side,
      price: priceOfTick(grid, tickId),
      amount: input.amount,
      priceBefore: priceOfSqrtPrice(grid, state.sqrtPrice),
    };
    if (!context.settings.send) {
      return placed;
    }
    // A swap that takes the whole amount leaves no order behind.
    const order = await fetchEncodedAccount(context.rpc, await deriveLimitOrder(nftMint.address));
    const resting = order.exists
      ? decodeLimitOrderDataFromData(order.data).reduce((total, tick) => total + tick.amount, 0n)
      : 0n;
    return {
      ...placed,
      limitOrder: order.exists ? nftMint.address : null,
      restingAmount: toUiAmount(resting, decimals),
    };
  },
});

export const limitOrderCommands = [placeCrossedLimitOrder];
