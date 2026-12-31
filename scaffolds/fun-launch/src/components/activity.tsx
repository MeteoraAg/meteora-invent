'use client';

import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { formatAge, formatAmount, formatUsd, formatUsdPrice, shortAddress } from '@/lib/format';
import { fetchHolders, fetchTrades } from '@/lib/market-data';
import { accountUrl, transactionUrl } from '@/lib/explorer';
import { useNow } from '@/lib/use-now';
import { QueryError } from './query-error';

const TABS = ['Trades', 'Holders'] as const;
const MAX_ROWS = 50;

export function Activity({ mint, symbol }: { mint: string; symbol: string }) {
  const [tab, setTab] = useState<(typeof TABS)[number]>('Trades');
  return (
    <section>
      <div role="group" aria-label="Activity" className="flex gap-5 pb-3">
        {TABS.map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={name === tab}
            onClick={() => setTab(name)}
            className="text-display text-lg text-muted hover:text-ink aria-pressed:text-ink"
          >
            {name}
          </button>
        ))}
      </div>
      {tab === 'Trades' ? <Trades mint={mint} symbol={symbol} /> : <Holders mint={mint} />}
    </section>
  );
}

const cell = 'h-10 font-normal';

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="hover:underline">
      {children}
    </a>
  );
}

function Trades({ mint, symbol }: { mint: string; symbol: string }) {
  const now = useNow(1_000);
  const { data, isError, refetch } = useQuery({
    queryKey: ['trades', mint],
    queryFn: ({ signal }) => fetchTrades(mint, signal),
    refetchInterval: 5_000,
  });
  if (!data) {
    return isError ? (
      <QueryError message="The trades did not load." onRetry={refetch} />
    ) : (
      <div aria-busy className="h-60 bg-raised" />
    );
  }
  if (data.length === 0) {
    return <p className="border-t border-line py-6 text-muted">No trades yet.</p>;
  }
  return (
    <table className="w-full border-t border-ink">
      <thead className="text-muted">
        <tr>
          <th className={`${cell} text-left`}>Age</th>
          <th className={`${cell} text-left`}>Side</th>
          <th className={`${cell} text-right`}>Value</th>
          <th className={`${cell} text-right`}>{symbol}</th>
          <th className={`${cell} hidden text-right sm:table-cell`}>Price</th>
          <th className={`${cell} text-right`}>Trader</th>
        </tr>
      </thead>
      <tbody>
        {data.slice(0, MAX_ROWS).map((trade) => (
          <tr key={`${trade.txHash}${trade.type}${trade.amount}`} className="border-t border-line">
            <td className={`${cell} text-muted`}>
              <ExternalLink href={transactionUrl(trade.txHash)}>
                {formatAge(trade.timestamp, now)}
              </ExternalLink>
            </td>
            <td className={trade.type === 'buy' ? 'text-up' : 'text-down'}>
              {trade.type === 'buy' ? 'Buy' : 'Sell'}
            </td>
            <td className="text-right">{formatUsd(trade.usdVolume)}</td>
            <td className="text-right">{formatAmount(trade.amount)}</td>
            <td className="hidden text-right sm:table-cell">{formatUsdPrice(trade.usdPrice)}</td>
            <td className="text-right">
              <ExternalLink href={accountUrl(trade.traderAddress)}>
                {shortAddress(trade.traderAddress)}
              </ExternalLink>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Holders({ mint }: { mint: string }) {
  const { data, isError, refetch } = useQuery({
    queryKey: ['holders', mint],
    queryFn: ({ signal }) => fetchHolders(mint, signal),
    refetchInterval: 30_000,
  });
  if (!data) {
    return isError ? (
      <QueryError message="The holders did not load." onRetry={refetch} />
    ) : (
      <div aria-busy className="h-60 bg-raised" />
    );
  }
  if (data.length === 0) {
    return <p className="border-t border-line py-6 text-muted">No holders yet.</p>;
  }
  return (
    <table className="w-full border-t border-ink">
      <thead className="text-muted">
        <tr>
          <th className={`${cell} w-10 text-left`}>#</th>
          <th className={`${cell} text-left`}>Wallet</th>
          <th className={`${cell} text-right`}>Amount</th>
        </tr>
      </thead>
      <tbody>
        {data.slice(0, MAX_ROWS).map((holder, index) => (
          <tr key={holder.address} className="border-t border-line">
            <td className={`${cell} text-muted`}>{index + 1}</td>
            <td>
              <ExternalLink href={accountUrl(holder.address)}>
                {shortAddress(holder.address)}
              </ExternalLink>
              {holder.tags?.[0] && <span className="ml-2 text-muted">{holder.tags[0].name}</span>}
            </td>
            <td className="text-right">{formatAmount(holder.amount)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
