import {
  calculateTransferFeeIncludedAmount,
  isSupportExtension,
  LIMIT_ORDER_MAX_TICK,
  LimitOrderDelegatePermission,
  limitOrderDelegatePermissionMask,
  PoolExtension,
  readClock,
  tickArraysForTickIds,
  type DecodedLimitOrderData,
  type DecodedTick,
} from '@meteora-ag/dlmm-pro-sdk';
import { generateKeyPairSigner } from '@solana/kit';
import { z } from 'zod';
import { toBaseUnits, toUiAmount } from '../../core/amount';
import { defineCommand } from '../../core/command';
import { invalidInput, notFound } from '../../core/errors';
import { address, amount, flag, price } from '../../core/schema';
import type { Step } from '../../core/transaction';
import {
  approveNftDelegate,
  createClient,
  findLimitOrders,
  loadPool,
  pool,
  priceOfSqrtPrice,
  priceOfTick,
  tickAtOrAbove,
  tickAtOrBelow,
} from './shared';

/** A cancelled tick stays in the order with a zero amount and a zero age. */
const isOpen = ({ amount, age }: DecodedLimitOrderData) => amount !== 0n || age !== 0n;

const placeLimitOrder = defineCommand({
  name: 'dlmm-pro-place-limit-order',
  product: 'dlmm-pro',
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
          price: price('Token Y per token X. A bid rounds down to a usable tick, an ask rounds up'),
          amount: amount('Token Y to spend for a bid, token X to sell for an ask'),
        })
      )
      .min(1)
      .max(LIMIT_ORDER_MAX_TICK)
      .meta({ description: 'Prices and the amount to deposit at each' }),
  }),
  async run(context, input) {
    const owner = await context.wallet();
    const { grid, state, mintX, mintY } = await loadPool(context, input.pool);
    const isAskSide = input.side === 'ask';
    const mint = isAskSide ? mintX : mintY;
    const amounts = new Map<number, bigint>();
    for (const order of input.orders) {
      const tick = isAskSide ? tickAtOrAbove(grid, order.price) : tickAtOrBelow(grid, order.price);
      const deposit = toBaseUnits(order.amount, mint.data.decimals);
      amounts.set(tick, (amounts.get(tick) ?? 0n) + deposit);
    }
    const ticks = [...amounts]
      .sort(([a], [b]) => a - b)
      .map(([id, tickAmount]) => ({ id, amount: tickAmount }));
    const total = ticks.reduce((sum, tick) => sum + tick.amount, 0n);
    const { epoch } = await readClock(context.rpc);

    const nftMint = await generateKeyPairSigner();
    const { instructions } = await createClient(context).limitOrder.openLimitOrder({
      pool: input.pool,
      nftMint,
      owner,
      payer: owner,
      tokenMint: mint.address,
      parameters: {
        isAskSide,
        maxAmount: calculateTransferFeeIncludedAmount(mint, epoch, total).amount,
        relativeTick: null,
        ticks,
      },
    });
    await context.send({ label: 'Place limit order', instructions });
    return {
      limitOrder: nftMint.address,
      pool: input.pool,
      side: input.side,
      poolPrice: priceOfSqrtPrice(grid, state.sqrtPrice),
      orders: ticks.map((tick) => ({
        price: priceOfTick(grid, tick.id),
        amount: toUiAmount(tick.amount, mint.data.decimals),
      })),
    };
  },
});

const cancelLimitOrder = defineCommand({
  name: 'dlmm-pro-cancel-limit-order',
  product: 'dlmm-pro',
  access: 'write',
  summary: 'Cancel limit orders, withdraw what they hold and close them',
  input: z.strictObject({
    pool: pool(),
    limitOrder: address('NFT mint of the order').optional(),
    all: flag('Cancel every order of the wallet on the pool'),
  }),
  async run(context, input) {
    if (input.all === (input.limitOrder !== undefined)) {
      throw invalidInput('Pass either --limit-order or --all');
    }
    const client = createClient(context);
    const owner = await context.wallet();
    const { state } = await loadPool(context, input.pool);
    const orders = (await findLimitOrders(context, input.pool, owner.address)).filter(
      ({ nftMint }) => input.all || nftMint === input.limitOrder
    );
    if (orders.length === 0) {
      throw notFound(`${owner.address} has no such limit order on pool ${input.pool}`);
    }
    for (const { nftMint, ticks } of orders) {
      const steps: Step[] = [];
      if (ticks.some(isOpen)) {
        const cancelled = await client.limitOrder.cancelLimitOrder({
          pool: input.pool,
          nftMint,
          owner: owner.address,
          signer: owner,
          tokenXMint: state.tokenXMint,
          tokenYMint: state.tokenYMint,
        });
        steps.push({ label: 'Cancel limit order', instructions: cancelled.instructions });
      }
      const closed = await client.limitOrder.closeLimitOrder({
        pool: input.pool,
        nftMint,
        owner,
        rentReceiver: owner.address,
      });
      steps.push({
        label: 'Close limit order',
        instructions: closed.instructions,
        dependsOnPrevious: steps.length > 0,
      });
      await context.send(...steps);
    }
    return { pool: input.pool, cancelled: orders.map(({ nftMint }) => nftMint) };
  },
});

const setLimitOrderDelegate = defineCommand({
  name: 'dlmm-pro-set-limit-order-delegate',
  product: 'dlmm-pro',
  access: 'write',
  summary: 'Let another wallet cancel a limit order. The tokens still go to the owner',
  input: z.strictObject({
    limitOrder: address('NFT mint of the order'),
    delegate: address('Wallet to approve on the order NFT. It replaces the current one'),
    revoke: flag('Take the permission away instead'),
  }),
  async run(context, input) {
    const owner = await context.wallet();
    const approve = await approveNftDelegate(input.limitOrder, owner, input.delegate);
    const { instructions } = await createClient(
      context
    ).limitOrder.updateLimitOrderDelegatePermission({
      nftMint: input.limitOrder,
      owner,
      permission: limitOrderDelegatePermissionMask(
        input.revoke ? [] : [LimitOrderDelegatePermission.CancelLimitOrder]
      ),
    });
    await context.send({ label: 'Set delegate', instructions: [approve, ...instructions] });
    return { limitOrder: input.limitOrder, delegate: input.delegate, canCancel: !input.revoke };
  },
});

const getLimitOrders = defineCommand({
  name: 'dlmm-pro-get-limit-orders',
  product: 'dlmm-pro',
  access: 'read',
  summary: 'List the limit orders of the wallet on a pool and how far each has filled',
  input: z.strictObject({ pool: pool() }),
  async run(context, input) {
    const { address: owner } = await context.wallet();
    const { grid, state, mintX, mintY } = await loadPool(context, input.pool);
    const orders = await findLimitOrders(context, input.pool, owner);
    const tickArrays = await tickArraysForTickIds(
      input.pool,
      orders.flatMap(({ ticks }) => ticks.map(({ tickId }) => tickId)),
      state.tickSpacing
    );
    const loaded = await createClient(context).state.fetchTickArraysWithTicks(tickArrays, {
      withReward: isSupportExtension(state.extensions, PoolExtension.LiquidityMining),
    });
    const poolTicks = new Map<number, DecodedTick>(
      loaded.flatMap(({ ticks }) => ticks.map((tick) => [tick.tickId, tick]))
    );
    return {
      pool: input.pool,
      owner,
      price: priceOfSqrtPrice(grid, state.sqrtPrice),
      limitOrders: orders.map(({ nftMint, ticks }) => ({
        limitOrder: nftMint,
        side: ticks[0]?.isAsk ? 'ask' : 'bid',
        orders: ticks.map((tick) => {
          const { decimals } = (tick.isAsk ? mintX : mintY).data;
          return {
            price: priceOfTick(grid, tick.tickId),
            ...describeFill(tick, poolTicks.get(tick.tickId), decimals),
          };
        }),
      })),
    };
  },
});

/**
 * A tick counts the batches of orders it has filled, and an order records that count when it is
 * placed. The difference tells whether the order still rests, is being filled, or is filled.
 */
function describeFill(
  order: DecodedLimitOrderData,
  tick: DecodedTick | undefined,
  decimals: number
) {
  const deposited = toUiAmount(order.amount, decimals);
  if (!isOpen(order)) {
    return { status: 'cancelled' };
  }
  const batches = (tick?.orderAge ?? order.age) - order.age;
  if (!tick || batches === 0n) {
    return { status: 'open', amount: deposited, filled: '0' };
  }
  const { processedOrderRemainingAmount: remaining, totalProcessingOrderAmount: processing } = tick;
  const unfilled = batches === 1n ? (order.amount * remaining + processing - 1n) / processing : 0n;
  return {
    status: unfilled > 0n ? 'filling' : 'filled',
    amount: deposited,
    filled: toUiAmount(order.amount - unfilled, decimals),
  };
}

export const limitOrderCommands = [
  getLimitOrders,
  placeLimitOrder,
  cancelLimitOrder,
  setLimitOrderDelegate,
];
