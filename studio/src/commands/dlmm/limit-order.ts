import {
  isSupportLimitOrder,
  LimitOrderStatus,
  MAX_BIN_PER_LIMIT_ORDER,
  type ParsedLimitOrderWithPubkey,
} from '@meteora-ag/dlmm';
import { generateKeyPairSigner } from '@solana/kit';
import Decimal from 'decimal.js';
import { z } from 'zod';
import { toBaseUnits, toUiAmount } from '../../core/amount';
import { defineCommand } from '../../core/command';
import { invalidInput, notFound } from '../../core/errors';
import { address, amount, flag, price } from '../../core/schema';
import type { Step } from '../../core/transaction';
import {
  binAtOrAbove,
  binAtOrBelow,
  loadPool,
  pool,
  priceGrid,
  priceOfBin,
  type PriceGrid,
} from './shared';

const placeLimitOrder = defineCommand({
  name: 'dlmm-place-limit-order',
  product: 'dlmm',
  access: 'write',
  summary: 'Place a limit order on one or more prices',
  input: z.strictObject({
    pool: pool(),
    side: z
      .enum(['bid', 'ask'])
      .meta({ description: 'bid buys token X with token Y, ask sells token X for token Y' }),
    orders: z
      .array(
        z.strictObject({
          price: price('Token Y per token X. A bid rounds down to a bin, an ask rounds up'),
          amount: amount('Token Y to spend for a bid, token X to sell for an ask'),
        })
      )
      .min(1)
      .max(Number(MAX_BIN_PER_LIMIT_ORDER))
      .meta({ description: 'Prices and the amount to deposit at each' }),
  }),
  async run(context, input) {
    const owner = await context.wallet();
    const dlmm = await loadPool(context, input.pool);
    if (!isSupportLimitOrder(dlmm.lbPair)) {
      throw invalidInput('This pool does not take limit orders');
    }
    const grid = priceGrid(dlmm);
    const isAskSide = input.side === 'ask';
    const decimals = isAskSide ? grid.decimalsX : grid.decimalsY;
    const amounts = new Map<number, bigint>();
    for (const order of input.orders) {
      const binId = isAskSide ? binAtOrAbove(grid, order.price) : binAtOrBelow(grid, order.price);
      const deposit = toBaseUnits(order.amount, decimals);
      amounts.set(binId, (amounts.get(binId) ?? 0n) + deposit);
    }
    const bins = [...amounts]
      .sort(([a], [b]) => a - b)
      .map(([id, binAmount]) => ({ id, amount: binAmount }));

    const limitOrder = await generateKeyPairSigner();
    const { instructions } = await dlmm.placeLimitOrder({
      owner: owner.address,
      payer: owner,
      sender: owner,
      limitOrder,
      params: { isAskSide, relativeBin: null, bins },
    });
    await context.send({ label: 'Place limit order', instructions });
    return {
      limitOrder: limitOrder.address,
      pool: input.pool,
      side: input.side,
      poolPrice: priceOfBin(grid, dlmm.lbPair.activeId),
      orders: bins.map((bin) => ({
        price: priceOfBin(grid, bin.id),
        amount: toUiAmount(bin.amount, decimals),
      })),
    };
  },
});

const STATUSES = {
  [LimitOrderStatus.NotFilled]: 'open',
  [LimitOrderStatus.PartialFilled]: 'filling',
  [LimitOrderStatus.Fulfilled]: 'filled',
};

/** The SDK prints small amounts in exponential notation. */
const plain = (value: string) => new Decimal(value).toFixed();

function describeBins(
  grid: PriceGrid,
  { limitOrderBinData }: ParsedLimitOrderWithPubkey['limitOrderData']
) {
  return limitOrderBinData
    .filter((bin) => !bin.empty)
    .map((bin) => ({
      price: priceOfBin(grid, bin.binId),
      status: STATUSES[bin.status],
      amount: plain(bin.isAskSide ? bin.depositAmountX : bin.depositAmountY),
      filled: plain(bin.isAskSide ? bin.filledAmountX : bin.filledAmountY),
      received: plain(bin.isAskSide ? bin.swappedAmountY : bin.swappedAmountX),
      feeX: plain(bin.feeAmountX),
      feeY: plain(bin.feeAmountY),
    }));
}

const getLimitOrders = defineCommand({
  name: 'dlmm-get-limit-orders',
  product: 'dlmm',
  access: 'read',
  summary: 'List the limit orders of the wallet on a pool and how far each has filled',
  input: z.strictObject({ pool: pool() }),
  async run(context, input) {
    const { address: owner } = await context.wallet();
    const dlmm = await loadPool(context, input.pool);
    const grid = priceGrid(dlmm);
    const orders = await dlmm.getLimitOrderByUserAndLbPair(owner);
    return {
      pool: input.pool,
      owner,
      price: priceOfBin(grid, dlmm.lbPair.activeId),
      limitOrders: orders.map(({ publicKey, limitOrderData }) => ({
        limitOrder: publicKey,
        side: limitOrderData.limitOrderBinData[0]?.isAskSide ? 'ask' : 'bid',
        orders: describeBins(grid, limitOrderData),
      })),
    };
  },
});

const cancelLimitOrder = defineCommand({
  name: 'dlmm-cancel-limit-order',
  product: 'dlmm',
  access: 'write',
  summary: 'Cancel limit orders, withdraw what they hold and close them',
  input: z.strictObject({
    pool: pool(),
    limitOrder: address('Limit order address').optional(),
    all: flag('Cancel every order of the wallet on the pool'),
  }),
  async run(context, input) {
    if (input.all === (input.limitOrder !== undefined)) {
      throw invalidInput('Pass either --limit-order or --all');
    }
    const owner = await context.wallet();
    const dlmm = await loadPool(context, input.pool);
    const orders = (await dlmm.getLimitOrderByUserAndLbPair(owner.address)).filter(
      ({ publicKey }) => input.all || publicKey === input.limitOrder
    );
    if (orders.length === 0) {
      throw notFound(`${owner.address} has no such limit order on pool ${input.pool}`);
    }
    const steps: Step[] = [];
    for (const { publicKey, limitOrderData } of orders) {
      const { instructions } = await dlmm.cancelLimitOrder({
        limitOrderPubkey: publicKey,
        owner,
        rentReceiver: owner.address,
        binIds: limitOrderData.limitOrderBinData.flatMap((bin) => (bin.empty ? [] : [bin.binId])),
      });
      steps.push({ label: 'Cancel limit order', instructions });
    }
    await context.send(...steps);
    return { pool: input.pool, cancelled: orders.map(({ publicKey }) => publicKey) };
  },
});

export const limitOrderCommands = [getLimitOrders, placeLimitOrder, cancelLimitOrder];
