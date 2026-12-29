'use client';

import type { Address } from '@solana/kit';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { parseAmount, toDecimalString, toNumber } from '@/lib/amount';
import { describeSendError } from '@/lib/errors';
import { transactionUrl } from '@/lib/explorer';
import { formatAmount } from '@/lib/format';
import {
  buildSwap,
  NATIVE_MINT,
  quoteSwap,
  type Market,
  type Quote,
  type Side,
} from '@/lib/market';
import { useBalance } from '@/lib/queries';
import { send } from '@/lib/send';
import { useWallet } from '@/lib/use-wallet';
import { Button } from './button';
import { QueryError } from './query-error';
import { ConnectWallet } from './wallet-button';

const SLIPPAGE_OPTIONS = [100, 300, 1_000];
/** SOL that stays in the wallet for fees and the rent of a token account. */
const SOL_RESERVE = 10_000_000n;
const SHARES = [25n, 50n, 100n];

interface Props {
  mint: Address;
  symbol: string;
  /** Undefined while it loads. */
  market: Market | undefined;
}

export function TradePanel({ mint, symbol, market }: Props) {
  const [side, setSide] = useState<Side>('buy');
  const [amount, setAmount] = useState('');
  const [slippageBps, setSlippageBps] = useState(SLIPPAGE_OPTIONS[0]!);
  const queryClient = useQueryClient();
  const { wallet } = useWallet();

  const { launch } = market ?? {};
  const quoteToken = {
    mint: launch?.config.quoteMint ?? NATIVE_MINT,
    symbol: launch?.quoteSymbol ?? 'SOL',
    decimals: launch?.quoteDecimals ?? 9,
    program: market?.quote.programAddress,
  };
  const baseToken = {
    mint,
    symbol,
    decimals: market?.base.data.decimals ?? 6,
    program: market?.base.programAddress,
  };
  const [input, output] = side === 'buy' ? [quoteToken, baseToken] : [baseToken, quoteToken];

  const {
    data: balance,
    isError: isBalanceError,
    refetch: refetchBalance,
  } = useBalance(wallet?.account.address as Address | undefined, input.mint, input.program);
  const reserve = input.mint === NATIVE_MINT ? SOL_RESERVE : 0n;
  const spendable = balance === undefined ? undefined : balance > reserve ? balance - reserve : 0n;

  const amountIn = parseAmount(amount, input.decimals);
  const { quote, problem } = readQuote(market, side, amountIn, slippageBps);
  const isShort =
    wallet !== null && quote !== undefined && spendable !== undefined && quote.amountIn > spendable;

  const swap = useMutation({
    mutationFn: async ({ side, quote }: { side: Side; quote: Quote }) => {
      if (!market || !wallet?.signer) {
        throw new Error('This wallet cannot sign transactions');
      }
      return send(await buildSwap(market, side, quote, wallet.signer));
    },
    onSuccess: (signature, { side }) => {
      setAmount('');
      toast.success(side === 'buy' ? `Bought ${symbol}` : `Sold ${symbol}`, {
        action: { label: 'View', onClick: () => window.open(transactionUrl(signature), '_blank') },
      });
      for (const key of ['market', 'balance', 'trades', 'token']) {
        queryClient.invalidateQueries({ queryKey: [key] });
      }
    },
    onError: (cause) => toast.error(describeSendError(cause)),
  });

  const selectSide = (next: Side) => {
    setSide(next);
    setAmount('');
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (quote && wallet && !swap.isPending) {
          swap.mutate({ side, quote });
        }
      }}
    >
      <div role="group" aria-label="Side" className="grid grid-cols-2">
        {(['buy', 'sell'] as const).map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={name === side}
            onClick={() => selectSide(name)}
            className="h-11 border-b-2 border-line text-base font-semibold text-muted hover:text-ink aria-pressed:border-ink aria-pressed:text-ink"
          >
            {name === 'buy' ? 'Buy' : 'Sell'}
          </button>
        ))}
      </div>

      <label className="mt-5 flex items-baseline gap-3">
        <span className="sr-only">Amount of {input.symbol} to spend</span>
        <input
          value={amount}
          onChange={({ target }) => setAmount(target.value.replace(',', '.'))}
          inputMode="decimal"
          autoComplete="off"
          placeholder="0"
          className="text-display w-full min-w-0 bg-transparent text-4xl outline-none placeholder:text-muted"
        />
        <span className="font-semibold">{input.symbol}</span>
      </label>

      {wallet &&
        (spendable !== undefined ? (
          <div className="mt-3 flex items-center justify-between text-muted">
            <span>{formatAmount(toNumber(spendable, input.decimals))} available</span>
            <span className="flex gap-3">
              {SHARES.map((share) => (
                <button
                  key={share}
                  type="button"
                  onClick={() =>
                    setAmount(toDecimalString((spendable * share) / 100n, input.decimals))
                  }
                  className="hover:text-ink hover:underline"
                >
                  {share === 100n ? 'Max' : `${share}%`}
                </button>
              ))}
            </span>
          </div>
        ) : isBalanceError ? (
          <QueryError message="Your balance did not load." onRetry={refetchBalance} />
        ) : (
          <div aria-busy className="mt-3 h-5 w-32 bg-raised" />
        ))}

      <dl className="mt-5 space-y-2 border-t border-line pt-4">
        <div className="flex justify-between">
          <dt className="text-muted">You get</dt>
          <dd className="font-semibold">
            {quote ? formatAmount(toNumber(quote.amountOut, output.decimals)) : '0'} {output.symbol}
          </dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-muted">Slippage</dt>
          <dd role="group" aria-label="Slippage" className="flex gap-3">
            {SLIPPAGE_OPTIONS.map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={option === slippageBps}
                onClick={() => setSlippageBps(option)}
                className="text-muted hover:text-ink aria-pressed:font-semibold aria-pressed:text-ink"
              >
                {option / 100}%
              </button>
            ))}
          </dd>
        </div>
      </dl>

      {quote && amountIn && quote.amountIn < amountIn && (
        <p className="mt-3 text-muted">
          Only {formatAmount(toNumber(quote.amountIn, input.decimals))} {input.symbol} is left on
          the curve. You keep the rest.
        </p>
      )}

      <div className="mt-5">
        {wallet ? (
          <Button
            type="submit"
            size="lg"
            className="w-full"
            disabled={!quote || isShort || swap.isPending}
          >
            {swap.isPending
              ? 'Waiting for confirmation'
              : isShort
                ? `Not enough ${input.symbol}`
                : (problem ?? `${side === 'buy' ? 'Buy' : 'Sell'} ${symbol}`)}
          </Button>
        ) : (
          <ConnectWallet size="lg" className="w-full">
            Connect a wallet to trade
          </ConnectWallet>
        )}
      </div>
    </form>
  );
}

function readQuote(
  market: Market | undefined,
  side: Side,
  amountIn: bigint | null,
  slippageBps: number
): { quote?: Quote; problem?: string } {
  if (!market) {
    return { problem: 'Loading the pool' };
  }
  if (!amountIn) {
    return { problem: 'Enter an amount' };
  }
  try {
    return { quote: quoteSwap(market, side, amountIn, slippageBps) };
  } catch {
    return { problem: 'This amount cannot be traded now' };
  }
}
