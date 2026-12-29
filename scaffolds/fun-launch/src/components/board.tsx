'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import {
  formatAge,
  formatChange,
  formatCount,
  formatPercent,
  formatUsd,
  formatUsdPrice,
} from '@/lib/format';
import { fetchBoard, type Board as BoardName, type TokenListing } from '@/lib/market-data';
import { POOL_CONFIG } from '@/lib/site';
import { useNow } from '@/lib/use-now';
import { CurveMeter } from './curve-meter';
import { QueryError } from './query-error';
import { TokenMark } from './token-mark';

const TABS: Record<BoardName, { title: string; empty: string }> = {
  recent: { title: 'New', empty: 'Nothing has launched in the last 24 hours.' },
  aboutToGraduate: { title: 'Graduating', empty: 'No curve is close to selling out right now.' },
  graduated: { title: 'Graduated', empty: 'No token has graduated in the last 24 hours.' },
};

export function Board({ board }: { board: BoardName }) {
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ['board', board],
    queryFn: ({ signal }) => fetchBoard(board, signal),
    refetchInterval: 10_000,
  });

  return (
    <>
      <nav aria-label="Boards" className="flex gap-6 pt-10 pb-6 sm:gap-8">
        {(Object.keys(TABS) as BoardName[]).map((name) => (
          <Link
            key={name}
            href={name === 'recent' ? '/' : `/?board=${name}`}
            aria-current={name === board ? 'page' : undefined}
            className="text-display text-xl text-muted hover:text-ink aria-[current]:text-ink sm:text-4xl"
          >
            {TABS[name].title}
          </Link>
        ))}
      </nav>
      {!POOL_CONFIG && (
        <p className="mb-6 text-muted">
          These are the launches of every site on DBC. Set NEXT_PUBLIC_POOL_CONFIG_KEY to list
          yours.
        </p>
      )}
      {isError && <QueryError message="The token list did not load." onRetry={refetch} />}
      {data?.length === 0 && <EmptyBoard message={TABS[board].empty} />}
      {(isPending || !!data?.length) && <TokenTable board={board} tokens={data} />}
    </>
  );
}

function EmptyBoard({ message }: { message: string }) {
  return (
    <p className="border-t border-ink py-6">
      {message}{' '}
      <Link href="/create" className="font-semibold underline">
        Create a token
      </Link>
    </p>
  );
}

interface TableProps {
  board: BoardName;
  /** Undefined while the board loads. */
  tokens: TokenListing[] | undefined;
}

const numeric = 'pl-3 text-right font-normal';

function TokenTable({ board, tokens }: TableProps) {
  const now = useNow();
  const isGraduated = board === 'graduated';
  return (
    <table className="w-full table-fixed border-t border-ink">
      <thead className="text-muted">
        <tr className="h-10">
          <th className="text-left font-normal">Token</th>
          <th className={`${numeric} hidden w-32 md:table-cell`}>Price</th>
          <th className={`${numeric} w-24`}>24h</th>
          <th className={`${numeric} w-28`}>Market cap</th>
          <th className={`${numeric} hidden w-32 md:table-cell`}>Volume 24h</th>
          <th className={`${numeric} hidden w-24 lg:table-cell`}>Holders</th>
          <th className="hidden w-44 text-right font-normal sm:table-cell">
            {isGraduated ? 'Liquidity' : 'Curve sold'}
          </th>
        </tr>
      </thead>
      <tbody>
        {!tokens && Array.from({ length: 10 }, (_, index) => <PendingRow key={index} />)}
        {tokens?.map((token) => (
          <TokenRow key={token.baseAsset.id} token={token} isGraduated={isGraduated} now={now} />
        ))}
      </tbody>
    </table>
  );
}

function TokenRow({
  token: { baseAsset: asset, bondingCurve = 0, createdAt },
  isGraduated,
  now,
}: {
  token: TokenListing;
  isGraduated: boolean;
  now: number;
}) {
  const { priceChange, buyVolume = 0, sellVolume = 0 } = asset.stats24h ?? {};
  const age = formatAge((isGraduated && asset.graduatedAt) || asset.createdAt || createdAt, now);
  return (
    <tr className="relative h-15 border-t border-line hover:bg-raised">
      <td>
        <div className="flex items-center gap-3">
          <TokenMark symbol={asset.symbol} icon={asset.icon} />
          <div className="min-w-0">
            <Link
              href={`/token/${asset.id}`}
              className="block truncate font-semibold after:absolute after:inset-0"
            >
              {asset.symbol}
            </Link>
            <div className="flex gap-2 text-muted">
              <span className="truncate">{asset.name}</span>
              <span>{age}</span>
            </div>
          </div>
        </div>
      </td>
      <td className={`${numeric} hidden md:table-cell`}>{formatUsdPrice(asset.usdPrice)}</td>
      <td className={`${numeric} ${changeColor(priceChange)}`}>{formatChange(priceChange)}</td>
      <td className={numeric}>{formatUsd(asset.mcap)}</td>
      <td className={`${numeric} hidden md:table-cell`}>{formatUsd(buyVolume + sellVolume)}</td>
      <td className={`${numeric} hidden lg:table-cell`}>{formatCount(asset.holderCount)}</td>
      <td className="hidden text-right sm:table-cell">
        {isGraduated ? (
          formatUsd(asset.liquidity)
        ) : (
          <div className="flex items-center justify-end">
            <CurveMeter percent={bondingCurve} className="w-24" />
            <span className="w-12">{formatPercent(Math.floor(bondingCurve))}</span>
          </div>
        )}
      </td>
    </tr>
  );
}

/** Matches formatChange, which rounds to one decimal. */
export function changeColor(change = 0): string {
  if (Math.abs(change) < 0.05) {
    return 'text-muted';
  }
  return change > 0 ? 'text-up' : 'text-down';
}

function PendingRow() {
  return (
    <tr className="h-15 border-t border-line">
      <td colSpan={7}>
        <div className="flex items-center gap-3">
          <div className="size-9 rounded-mark bg-raised" />
          <div className="h-3 w-40 bg-raised" />
          <div className="ml-auto h-3 w-1/2 bg-raised" />
        </div>
      </td>
    </tr>
  );
}
