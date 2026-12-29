import {
  ActivationType,
  calculateTransferFeeExcludedAmount,
  derivePositionAddress,
  derivePositionNftAccount,
  encodeDelegatePermissions,
  getCurrentPoint,
  getUnClaimLpFee,
  PositionDelegatePermission,
  positionLiquidity,
  Rounding,
  SPLIT_POSITION_DENOMINATOR,
} from '@meteora-ag/cp-amm-sdk';
import { generateKeyPairSigner, type Address, type TransactionSigner } from '@solana/kit';
import {
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstruction,
  getTransferCheckedInstruction,
  TOKEN_2022_PROGRAM_ADDRESS,
} from '@solana-program/token-2022';
import { z } from 'zod';
import { toBaseUnits, toUiAmount, withSlippage } from '../../core/amount';
import { defineCommand } from '../../core/command';
import type { Context } from '../../core/context';
import { invalidInput, notFound } from '../../core/errors';
import { address, amount, bps, flag, slippageBps } from '../../core/schema';
import { fetchDecimals } from '../../core/token';
import type { Step } from '../../core/transaction';
import {
  claimSteps,
  createClient,
  findPosition,
  findPositions,
  liquidityAmounts,
  loadPool,
  loadVesting,
  paid,
  pool,
  poolAccounts,
  position,
  priceOf,
  toUi,
  type LoadedPool,
  type Position,
  type Token,
} from './shared';

const depositInput = {
  pool: pool(),
  baseAmount: amount('Base tokens to deposit. Pass this or quoteAmount').optional(),
  quoteAmount: amount('Quote tokens to deposit. Pass this or baseAmount').optional(),
  slippageBps: slippageBps(),
};

type Deposit = z.output<z.ZodObject<typeof depositInput>>;

/** The liquidity one amount buys at the current price, and what both tokens then cost. */
function quoteDeposit(context: Context, loadedPool: LoadedPool, input: Deposit) {
  if ((input.baseAmount === undefined) === (input.quoteAmount === undefined)) {
    throw invalidInput(
      'Pass either --base-amount or --quote-amount, the pool price sets the other'
    );
  }
  const { state, base, quote } = loadedPool;
  const isTokenA = input.baseAmount !== undefined;
  const [given, other] = isTokenA ? [base, quote] : [quote, base];
  const { liquidityDelta } = createClient(context).getDepositQuote({
    inAmount: toBaseUnits((input.baseAmount ?? input.quoteAmount)!, given.mint.data.decimals),
    isTokenA,
    minSqrtPrice: state.sqrtMinPrice,
    maxSqrtPrice: state.sqrtMaxPrice,
    sqrtPrice: state.sqrtPrice,
    inputTokenInfo: given,
    outputTokenInfo: other,
    collectFeeMode: state.collectFeeMode,
    tokenAAmount: state.tokenAAmount,
    tokenBAmount: state.tokenBAmount,
    liquidity: state.liquidity,
  });
  const required = liquidityAmounts(state, liquidityDelta, Rounding.Up);
  const baseAmount = paid(required.base, base);
  const quoteAmount = paid(required.quote, quote);
  const maxAmountTokenA = withSlippage(baseAmount, input.slippageBps).max;
  const maxAmountTokenB = withSlippage(quoteAmount, input.slippageBps).max;
  return {
    params: {
      ...poolAccounts(loadedPool),
      pool: loadedPool.address,
      liquidityDelta,
      maxAmountTokenA,
      maxAmountTokenB,
      tokenAAmountThreshold: maxAmountTokenA,
      tokenBAmountThreshold: maxAmountTokenB,
    },
    deposited: {
      baseAmount: toUi(base, baseAmount),
      quoteAmount: toUi(quote, quoteAmount),
    },
  };
}

const openPosition = defineCommand({
  name: 'damm-v2-open-position',
  product: 'damm-v2',
  access: 'write',
  summary: 'Open a position and deposit into it at the current price',
  input: z.strictObject(depositInput),
  async run(context, input) {
    const owner = await context.wallet();
    const loadedPool = await loadPool(context, input.pool);
    const { params, deposited } = quoteDeposit(context, loadedPool, input);
    const positionNft = await generateKeyPairSigner();
    const { instructions } = await createClient(context).createPositionAndAddLiquidity({
      ...params,
      owner,
      positionNft,
    });
    await context.send({ label: 'Open position', instructions });
    return { position: positionNft.address, pool: input.pool, ...deposited };
  },
});

const addLiquidity = defineCommand({
  name: 'damm-v2-add-liquidity',
  product: 'damm-v2',
  access: 'write',
  summary: 'Deposit into a position at the current price',
  input: z.strictObject({ ...depositInput, position: position() }),
  async run(context, input) {
    const owner = await context.wallet();
    const loadedPool = await loadPool(context, input.pool);
    const target = await findPosition(context, input.pool, owner.address, input.position);
    const { params, deposited } = quoteDeposit(context, loadedPool, input);
    const { instructions } = await createClient(context).addLiquidity({
      ...params,
      owner,
      position: target.position,
      positionNftAccount: target.positionNftAccount,
    });
    await context.send({ label: 'Add liquidity', instructions });
    return { position: target.positionState.nftMint, pool: input.pool, ...deposited };
  },
});

const removalInput = {
  pool: pool(),
  position: position(),
  bps: bps('Share of the unlocked liquidity to withdraw', { min: 1 }).prefault(10_000),
  slippageBps: slippageBps(),
  close: flag('Also claim the fees and rewards, then close the position. Needs a bps of 10000'),
};

const removeLiquidity = defineCommand({
  name: 'damm-v2-remove-liquidity',
  product: 'damm-v2',
  access: 'write',
  summary: 'Withdraw a share of the unlocked liquidity of a position, and optionally close it',
  input: z.strictObject(removalInput),
  async run(context, input) {
    const { steps, loadedPool, nftMint, withdrawn } = await buildRemoval(context, input);
    await context.send(...steps);
    return {
      position: nftMint,
      pool: input.pool,
      withdrawnBase: toUi(loadedPool.base, withdrawn.base),
      withdrawnQuote: toUi(loadedPool.quote, withdrawn.quote),
      closed: input.close,
    };
  },
});

/** The steps of a withdrawal, and what they send to the wallet without the claims of a close. */
export async function buildRemoval(
  context: Context,
  input: z.output<z.ZodObject<typeof removalInput>>
) {
  if (input.close && input.bps !== 10_000) {
    throw invalidInput('--close needs a --bps of 10000');
  }
  const client = createClient(context);
  const owner = await context.wallet();
  const loadedPool = await loadPool(context, input.pool);
  const { state, base, quote } = loadedPool;
  const target = await findPosition(context, input.pool, owner.address, input.position);
  const { positionState } = target;
  const currentPoint = await getCurrentPoint(context.rpc, state.activationType);
  const { vestings, releasable } = await loadVesting(context, target, currentPoint);
  const unlocked = positionState.unlockedLiquidity + releasable;
  const liquidityDelta = (unlocked * BigInt(input.bps)) / 10_000n;
  if (input.close && positionLiquidity(positionState) !== unlocked) {
    throw invalidInput('The position still has locked liquidity, so it cannot be closed');
  }
  if (liquidityDelta === 0n && !input.close) {
    throw invalidInput('The position has no unlocked liquidity to withdraw');
  }

  const steps: Step[] = [];
  let withdrawn = { base: 0n, quote: 0n };
  if (liquidityDelta > 0n) {
    const { outAmountA, outAmountB } = client.getWithdrawQuote({
      liquidityDelta,
      minSqrtPrice: state.sqrtMinPrice,
      maxSqrtPrice: state.sqrtMaxPrice,
      sqrtPrice: state.sqrtPrice,
      tokenATokenInfo: base,
      tokenBTokenInfo: quote,
      collectFeeMode: state.collectFeeMode,
      tokenAAmount: state.tokenAAmount,
      tokenBAmount: state.tokenBAmount,
      liquidity: state.liquidity,
    });
    withdrawn = { base: outAmountA, quote: outAmountB };
    const { instructions } = await client.removeLiquidity({
      ...poolAccounts(loadedPool),
      owner,
      pool: input.pool,
      position: target.position,
      positionNftAccount: target.positionNftAccount,
      liquidityDelta,
      tokenAAmountThreshold: withSlippage(outAmountA, input.slippageBps).min,
      tokenBAmountThreshold: withSlippage(outAmountB, input.slippageBps).min,
      vestings,
      currentPoint,
    });
    steps.push({ label: 'Remove liquidity', instructions });
  }
  if (input.close) {
    steps.push(...(await claimSteps(context, loadedPool, target, owner)), {
      ...(await closeStep(context, input.pool, target, owner)),
      dependsOnPrevious: steps.length > 0,
    });
  }
  return {
    steps,
    loadedPool,
    nftMint: positionState.nftMint,
    currentPoint,
    liquidityDelta,
    withdrawn,
  };
}

async function closeStep(
  context: Context,
  poolAddress: Address,
  { position: positionAddress, positionNftAccount, positionState }: Position,
  owner: TransactionSigner
): Promise<Step> {
  const { instructions } = await createClient(context).closePosition({
    owner,
    pool: poolAddress,
    position: positionAddress,
    positionNftMint: positionState.nftMint,
    positionNftAccount,
  });
  return { label: 'Close position', instructions };
}

const closePosition = defineCommand({
  name: 'damm-v2-close-position',
  product: 'damm-v2',
  access: 'write',
  summary: 'Close a position without liquidity, claiming what it still holds',
  input: z.strictObject({ pool: pool(), position: position() }),
  async run(context, input) {
    const owner = await context.wallet();
    const loadedPool = await loadPool(context, input.pool);
    const target = await findPosition(context, input.pool, owner.address, input.position);
    if (positionLiquidity(target.positionState) > 0n) {
      throw invalidInput(
        'The position has liquidity. Withdraw it with damm-v2-remove-liquidity --close'
      );
    }
    await context.send(...(await claimSteps(context, loadedPool, target, owner)), {
      ...(await closeStep(context, input.pool, target, owner)),
      dependsOnPrevious: true,
    });
    return { position: target.positionState.nftMint, pool: input.pool };
  },
});

const claimFees = defineCommand({
  name: 'damm-v2-claim-fees',
  product: 'damm-v2',
  access: 'write',
  summary: 'Claim the fees and rewards of one position, or of every position on a pool',
  input: z.strictObject({
    pool: pool(),
    position: address(
      'NFT mint of the position. Defaults to every position on the pool'
    ).optional(),
  }),
  async run(context, input) {
    const owner = await context.wallet();
    const loadedPool = await loadPool(context, input.pool);
    const targets = input.position
      ? [await findPosition(context, input.pool, owner.address, input.position)]
      : await findPositions(context, input.pool, owner.address);
    if (targets.length === 0) {
      throw notFound(`${owner.address} has no position on pool ${input.pool}`);
    }
    const unclaimed = await unclaimedAmounts(context, loadedPool, targets);
    const steps: Step[] = [];
    for (const target of targets) {
      steps.push(...(await claimSteps(context, loadedPool, target, owner)));
    }
    await context.send(...steps);
    return targets.map(({ positionState }, index) => ({
      position: positionState.nftMint,
      ...unclaimed[index],
    }));
  },
});

/** The fees and rewards of each position, as of now. */
async function unclaimedAmounts(
  context: Context,
  { state, base, quote }: LoadedPool,
  positions: Position[]
) {
  const rewards = state.rewardInfos.flatMap(({ initialized, mint }, index) =>
    initialized ? { index, mint } : []
  );
  const [decimals, now] = await Promise.all([
    fetchDecimals(
      context,
      rewards.map(({ mint }) => mint)
    ),
    // Rewards accrue by the second, whatever the activation type of the pool.
    getCurrentPoint(context.rpc, ActivationType.Timestamp),
  ]);
  return positions.map(({ positionState }) => {
    const unclaimed = getUnClaimLpFee(state, positionState, now);
    return {
      feeBase: toUi(base, unclaimed.feeTokenA),
      feeQuote: toUi(quote, unclaimed.feeTokenB),
      rewards: rewards.map(({ index, mint }, i) => ({
        mint,
        amount: toUiAmount(unclaimed.rewards[index]!, decimals[i]!),
      })),
    };
  });
}

const getPositions = defineCommand({
  name: 'damm-v2-get-positions',
  product: 'damm-v2',
  access: 'read',
  summary: 'List the positions of the wallet on a pool, with their amounts and unclaimed fees',
  input: z.strictObject({ pool: pool() }),
  async run(context, input) {
    const { address: owner } = await context.wallet();
    const loadedPool = await loadPool(context, input.pool);
    const { state, base, quote } = loadedPool;
    const positions = await findPositions(context, input.pool, owner);
    const unclaimed = await unclaimedAmounts(context, loadedPool, positions);
    return {
      pool: input.pool,
      owner,
      price: priceOf(state.sqrtPrice, base, quote),
      positions: positions.map(({ positionState }, index) => {
        const amounts = liquidityAmounts(state, positionLiquidity(positionState));
        return {
          position: positionState.nftMint,
          baseAmount: toUi(base, amounts.base),
          quoteAmount: toUi(quote, amounts.quote),
          ...unclaimed[index],
          unlockedLiquidity: positionState.unlockedLiquidity,
          vestingLiquidity: positionState.vestedLiquidity,
          permanentLockedLiquidity: positionState.permanentLockedLiquidity,
        };
      }),
    };
  },
});

const mergePositions = defineCommand({
  name: 'damm-v2-merge-positions',
  product: 'damm-v2',
  access: 'write',
  summary: 'Move the liquidity of one position into another and close the emptied one',
  input: z.strictObject({
    pool: pool(),
    position: address('NFT mint of the position that receives the liquidity'),
    sourcePosition: address(
      'NFT mint of the position to empty and close. Its fees and rewards are claimed'
    ),
    slippageBps: slippageBps(),
  }),
  async run(context, input) {
    if (input.position === input.sourcePosition) {
      throw invalidInput('--position and --source-position must differ');
    }
    const client = createClient(context);
    const owner = await context.wallet();
    const loadedPool = await loadPool(context, input.pool);
    const { state, base, quote } = loadedPool;
    const [target, source] = await Promise.all([
      findPosition(context, input.pool, owner.address, input.position),
      findPosition(context, input.pool, owner.address, input.sourcePosition),
    ]);
    const currentPoint = await getCurrentPoint(context.rpc, state.activationType);
    const { vestings, innerReleasable, releasable } = await loadVesting(
      context,
      source,
      currentPoint
    );
    const unlocked = source.positionState.unlockedLiquidity + releasable;
    if (unlocked !== positionLiquidity(source.positionState)) {
      throw invalidInput('The source position has locked liquidity, so it cannot be closed');
    }
    if (unlocked === 0n) {
      throw invalidInput('The source position is empty, close it with damm-v2-close-position');
    }
    const moved = liquidityAmounts(state, unlocked);
    const received = (value: bigint, { mint, currentEpoch }: Token) =>
      calculateTransferFeeExcludedAmount(value, mint, currentEpoch).amount;
    const amountA = received(moved.base, base);
    const amountB = received(moved.quote, quote);
    const { instructions } = await client.mergePosition({
      owner,
      positionA: target.position,
      positionANftAccount: target.positionNftAccount,
      positionB: source.position,
      positionBNftAccount: source.positionNftAccount,
      // The SDK counts the vesting accounts it is given, not what the position releases itself.
      positionBState: {
        ...source.positionState,
        unlockedLiquidity: source.positionState.unlockedLiquidity + innerReleasable,
      },
      positionBVestings: vestings,
      poolState: state,
      currentPoint,
      tokenAAmountRemoveLiquidityThreshold: withSlippage(amountA, input.slippageBps).min,
      tokenBAmountRemoveLiquidityThreshold: withSlippage(amountB, input.slippageBps).min,
      tokenAAmountAddLiquidityThreshold: withSlippage(moved.base, input.slippageBps).max,
      tokenBAmountAddLiquidityThreshold: withSlippage(moved.quote, input.slippageBps).max,
      tokenAInfo: base,
      tokenBInfo: quote,
    });
    await context.send({ label: 'Merge positions', instructions });
    return {
      position: input.position,
      closedPosition: input.sourcePosition,
      pool: input.pool,
      movedBase: toUi(base, moved.base),
      movedQuote: toUi(quote, moved.quote),
    };
  },
});

const splitPosition = defineCommand({
  name: 'damm-v2-split-position',
  product: 'damm-v2',
  access: 'write',
  summary: 'Move a share of a position, with its fees and rewards, into a new position',
  input: z.strictObject({
    pool: pool(),
    position: position(),
    bps: bps(
      'Share of the liquidity, fees and rewards to move. Vesting schedules after the first stay',
      { min: 1 }
    ),
    owner: address('Wallet that gets the new position. Defaults to the wallet').optional(),
  }),
  async run(context, input) {
    const client = createClient(context);
    const wallet = await context.wallet();
    const source = await findPosition(context, input.pool, wallet.address, input.position);
    const positionNft = await generateKeyPairSigner();
    const [newPosition, newNftAccount] = await Promise.all([
      derivePositionAddress(positionNft.address),
      derivePositionNftAccount(positionNft.address),
    ]);
    const created = await client.createPosition({
      owner: wallet.address,
      payer: wallet,
      pool: input.pool,
      positionNft,
    });
    const split = await client.splitPosition2({
      pool: input.pool,
      firstPositionOwner: wallet,
      firstPosition: source.position,
      firstPositionNftAccount: source.positionNftAccount,
      secondPositionOwner: wallet,
      secondPosition: newPosition,
      secondPositionNftAccount: newNftAccount,
      numerator: input.bps * (SPLIT_POSITION_DENOMINATOR / 10_000),
    });
    const instructions = [...created.instructions, ...split.instructions];
    if (input.owner && input.owner !== wallet.address) {
      const mint = positionNft.address;
      const [destination] = await findAssociatedTokenPda({
        mint,
        owner: input.owner,
        tokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
      });
      instructions.push(
        getCreateAssociatedTokenIdempotentInstruction({
          payer: wallet,
          ata: destination,
          owner: input.owner,
          mint,
          tokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
        }),
        getTransferCheckedInstruction(
          { source: newNftAccount, mint, destination, authority: wallet, amount: 1n, decimals: 0 },
          { programAddress: TOKEN_2022_PROGRAM_ADDRESS }
        )
      );
    }
    await context.send({ label: 'Split position', instructions });
    return {
      position: source.positionState.nftMint,
      newPosition: positionNft.address,
      owner: input.owner ?? wallet.address,
      pool: input.pool,
      movedBps: input.bps,
    };
  },
});

const DELEGATE_PERMISSIONS = {
  'add-liquidity': PositionDelegatePermission.AddLiquidity,
  'remove-liquidity': PositionDelegatePermission.RemoveLiquidity,
  'remove-liquidity-to-owner': PositionDelegatePermission.RemoveLiquidityToOwner,
  'claim-fee': PositionDelegatePermission.ClaimPositionFee,
  'claim-fee-to-owner': PositionDelegatePermission.ClaimPositionFeeToOwner,
  'claim-reward': PositionDelegatePermission.ClaimReward,
  'claim-reward-to-owner': PositionDelegatePermission.ClaimRewardToOwner,
  'lock-position': PositionDelegatePermission.LockPosition,
};

const setPositionDelegate = defineCommand({
  name: 'damm-v2-set-position-delegate',
  product: 'damm-v2',
  access: 'write',
  summary: 'Let another wallet manage a position with the permissions you choose',
  input: z.strictObject({
    pool: pool(),
    position: position(),
    delegate: address('Wallet to approve on the position NFT. It replaces the current one'),
    permissions: z
      .array(
        z.enum([
          'add-liquidity',
          'remove-liquidity',
          'remove-liquidity-to-owner',
          'claim-fee',
          'claim-fee-to-owner',
          'claim-reward',
          'claim-reward-to-owner',
          'lock-position',
        ])
      )
      .meta({
        description:
          'What the delegate can do. Without -to-owner it can send what it withdraws or claims to any wallet. An empty list revokes everything',
      }),
  }),
  async run(context, input) {
    const owner = await context.wallet();
    const target = await findPosition(context, input.pool, owner.address, input.position);
    const { instructions } = await createClient(context).updateDelegatePermission({
      owner,
      position: target.position,
      positionNftAccount: target.positionNftAccount,
      delegate: input.delegate,
      permission: encodeDelegatePermissions(
        input.permissions.map((permission) => DELEGATE_PERMISSIONS[permission])
      ),
    });
    await context.send({ label: 'Set delegate', instructions });
    return {
      position: target.positionState.nftMint,
      delegate: input.delegate,
      permissions: input.permissions,
    };
  },
});

export const positionCommands = [
  getPositions,
  openPosition,
  addLiquidity,
  removeLiquidity,
  closePosition,
  claimFees,
  mergePositions,
  splitPosition,
  setPositionDelegate,
];
