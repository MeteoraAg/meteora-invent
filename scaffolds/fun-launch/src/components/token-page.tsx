'use client';

import type { Address } from '@solana/kit';
import type { ReactNode } from 'react';
import {
  formatChange,
  formatCount,
  formatPercent,
  formatUsd,
  formatUsdPrice,
  shortAddress,
} from '@/lib/format';
import { describeLoadError } from '@/lib/errors';
import type { Market } from '@/lib/market';
import {
  configOf,
  useDescription,
  useLaunchConfig,
  useMarket,
  useToken,
  type Token,
} from '@/lib/queries';
import { Activity } from './activity';
import { changeColor } from './board';
import { CopyButton } from './copy-button';
import { CurveMeter } from './curve-meter';
import { Terms } from './launch-terms';
import { PriceChart } from './price-chart';
import { QueryError } from './query-error';
import { TokenMark } from './token-mark';
import { TradePanel } from './trade-panel';

export function TokenPage({ mint }: { mint: Address }) {
  const { data: token, error, isPending, refetch } = useToken(mint);
  const configAddress = token ? configOf(token) : null;
  const config = useLaunchConfig(configAddress);
  const launch = config.data;
  const { data: market, ...pool } = useMarket(mint, launch);
  const poolError = config.error ?? pool.error;

  if (isPending) {
    return <PendingPage />;
  }
  if (!token) {
    return (
      <div className="pt-8">
        <QueryError
          message="This token did not load."
          detail={error ? describeLoadError(error) : undefined}
          onRetry={refetch}
        />
      </div>
    );
  }
  return (
    <div className="grid gap-x-10 gap-y-8 pt-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div>
        <Heading token={token} />
        <Stats token={token} />
        <PriceChart mint={mint} />
      </div>
      <aside className="space-y-8 lg:row-span-2">
        {!configAddress ? (
          <p className="border-t border-ink py-6">
            No bonding curve is known for this token, so it cannot be traded here.
          </p>
        ) : poolError && !market ? (
          <QueryError
            message="The pool did not load."
            detail={describeLoadError(poolError)}
            onRetry={() => (config.error ? config.refetch() : pool.refetch())}
          />
        ) : (
          <TradePanel mint={mint} symbol={token.info.symbol} market={market} />
        )}
        {market && <CurveStatus market={market} />}
        <About token={token} />
        {launch && <Terms launch={launch} />}
      </aside>
      <Activity mint={mint} symbol={token.info.symbol} />
    </div>
  );
}

function Heading({ token: { info } }: { token: Token }) {
  return (
    <div className="flex items-center gap-4">
      <TokenMark symbol={info.symbol} icon={info.image} className="size-14 text-xl" />
      <div className="min-w-0">
        <h1 className="text-display truncate text-2xl sm:text-3xl">{info.name}</h1>
        <div className="flex items-center gap-3 text-muted">
          <span className="font-semibold text-ink">{info.symbol}</span>
          <CopyButton value={info.mint}>{shortAddress(info.mint)}</CopyButton>
        </div>
      </div>
    </div>
  );
}

function Stats({ token: { listing } }: { token: Token }) {
  if (!listing) {
    return (
      <p className="mt-6 border-t border-line pt-4 text-muted">
        This token just launched. Its price and trades show up here in a few seconds.
      </p>
    );
  }
  const { usdPrice, mcap, holderCount, stats24h } = listing.baseAsset;
  const volume = (stats24h?.buyVolume ?? 0) + (stats24h?.sellVolume ?? 0);
  const stats: [string, ReactNode][] = [
    ['Price', formatUsdPrice(usdPrice)],
    [
      '24h',
      <span key="change" className={changeColor(stats24h?.priceChange)}>
        {formatChange(stats24h?.priceChange)}
      </span>,
    ],
    ['Market cap', formatUsd(mcap)],
    ['Volume 24h', formatUsd(volume)],
    ['Holders', formatCount(holderCount)],
  ];
  return (
    <dl className="mt-6 flex flex-wrap gap-x-8 gap-y-4 border-t border-line pt-4">
      {stats.map(([label, value]) => (
        <div key={label}>
          <dt className="text-muted">{label}</dt>
          <dd className="text-lg font-semibold">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function CurveStatus({ market }: { market: Market }) {
  if (market.venue === 'damm') {
    return (
      <p className="border-t border-line pt-4">
        Graduated. It now trades in the DAMM v2 pool{' '}
        <a
          href={`https://app.meteora.ag/damm-v2/${market.pool}`}
          target="_blank"
          rel="noreferrer"
          className="underline"
        >
          {shortAddress(market.pool)}
        </a>
        .
      </p>
    );
  }
  const { quoteReserve } = market.state.poolState;
  const threshold = market.launch.config.migrationQuoteThreshold;
  const percent = Math.min(100, Number((quoteReserve * 10_000n) / threshold) / 100);
  return (
    <div className="border-t border-line pt-4">
      <div className="flex justify-between font-semibold">
        <h2>Curve sold</h2>
        <span>{formatPercent(percent)}</span>
      </div>
      <CurveMeter percent={percent} className="mt-3 !h-4" />
      <p className="mt-3 text-muted">
        {percent < 100
          ? 'When the curve sells out, its liquidity moves to a DAMM v2 pool.'
          : 'The curve is sold out. Trading resumes once the DAMM v2 pool is created.'}
      </p>
    </div>
  );
}

const isWebLink = (url: string | undefined): url is string => /^https?:\/\//.test(url ?? '');

function About({ token: { info, listing } }: { token: Token }) {
  const links = [
    ['Website', info.website],
    ['X', info.twitter],
    ['Telegram', info.telegram],
  ].filter((link): link is [string, string] => isWebLink(link[1]));
  const creator = listing?.baseAsset.dev;
  // A token without a listing carries its description in the metadata read from the chain.
  const fetched = useDescription(info.mint, listing !== null);
  const description = info.description ?? fetched.data;
  if (!description && !fetched.isLoading && !fetched.isError && links.length === 0 && !creator) {
    return null;
  }
  return (
    <div className="space-y-3 border-t border-line pt-4">
      {fetched.isLoading && <div aria-busy className="h-10 bg-raised" />}
      {fetched.isError && (
        <QueryError message="The description did not load." onRetry={fetched.refetch} />
      )}
      {description && <p className="break-words">{description}</p>}
      {links.length > 0 && (
        <ul className="flex gap-4 font-semibold">
          {links.map(([label, url]) => (
            <li key={label}>
              <a href={url} target="_blank" rel="noreferrer nofollow" className="underline">
                {label}
              </a>
            </li>
          ))}
        </ul>
      )}
      {creator && (
        <p className="text-muted">
          Created by <CopyButton value={creator}>{shortAddress(creator)}</CopyButton>
        </p>
      )}
    </div>
  );
}

function PendingPage() {
  return (
    <div aria-busy className="grid gap-10 pt-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div>
        <div className="flex items-center gap-4">
          <div className="size-14 rounded-mark bg-raised" />
          <div className="h-8 w-56 bg-raised" />
        </div>
        <div className="mt-6 h-16 border-t border-line" />
        <div className="mt-6 h-96 bg-raised" />
      </div>
      <div className="h-80 bg-raised" />
    </div>
  );
}
