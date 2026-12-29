'use client';

import { useQuery } from '@tanstack/react-query';
import {
  CandlestickSeries,
  createChart,
  HistogramSeries,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts';
import { useEffect, useRef, useState } from 'react';
import { formatPrice } from '@/lib/format';
import { CHART_INTERVALS, fetchCandles, type ChartInterval } from '@/lib/market-data';
import { QueryError } from './query-error';

const LABELS: Record<ChartInterval, string> = {
  '1_MINUTE': '1m',
  '5_MINUTE': '5m',
  '15_MINUTE': '15m',
  '1_HOUR': '1h',
  '4_HOUR': '4h',
  '1_DAY': '1d',
};

const MIN_MOVE = 1e-12;

const formatTick = (price: number) => (price < MIN_MOVE ? '0' : formatPrice(price));

interface Chart {
  chart: IChartApi;
  candles: ISeriesApi<'Candlestick'>;
  volume: ISeriesApi<'Histogram'>;
}

export function PriceChart({ mint }: { mint: string }) {
  const [interval, setCandleInterval] = useState<ChartInterval>('5_MINUTE');
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ['candles', mint, interval],
    queryFn: ({ signal }) => fetchCandles(mint, interval, signal),
    refetchInterval: 10_000,
  });
  const container = useRef<HTMLDivElement>(null);
  const chart = useRef<Chart>(null);

  useEffect(() => {
    chart.current = mountChart(container.current!);
    const scheme = matchMedia('(prefers-color-scheme: dark)');
    const repaint = () => applyColors(chart.current!);
    repaint();
    scheme.addEventListener('change', repaint);
    return () => {
      scheme.removeEventListener('change', repaint);
      chart.current?.chart.remove();
      chart.current = null;
    };
  }, []);

  const isLoaded = data !== undefined;
  useEffect(() => {
    const points = (data ?? []).map(({ time, ...candle }) => ({
      ...candle,
      time: time as UTCTimestamp,
    }));
    chart.current?.candles.setData(points);
    chart.current?.volume.setData(points.map(({ time, volume }) => ({ time, value: volume })));
  }, [data]);

  // Runs after the effect above, and not on refetches, which would undo the zoom of the user.
  useEffect(() => {
    if (isLoaded) {
      chart.current?.chart.timeScale().fitContent();
    }
  }, [isLoaded, interval]);

  return (
    <div className="mt-6 border-t border-line">
      <div role="group" aria-label="Candle length" className="flex gap-1 py-2">
        {CHART_INTERVALS.map((option) => (
          <button
            key={option}
            aria-pressed={option === interval}
            onClick={() => setCandleInterval(option)}
            className="h-8 rounded-mark px-2 text-muted hover:text-ink aria-pressed:bg-raised aria-pressed:font-semibold aria-pressed:text-ink"
          >
            {LABELS[option]}
          </button>
        ))}
      </div>
      <div className="relative h-96">
        <div ref={container} className="absolute inset-0" />
        {isPending && <div aria-busy className="absolute inset-0 bg-raised" />}
        {data?.length === 0 && (
          <p className="absolute inset-0 grid place-items-center text-muted">No trades yet</p>
        )}
        {isError && !data && (
          <div className="absolute inset-0 bg-paper">
            <QueryError message="The chart did not load." onRetry={refetch} />
          </div>
        )}
      </div>
    </div>
  );
}

function mountChart(container: HTMLElement): Chart {
  const chart = createChart(container, {
    autoSize: true,
    rightPriceScale: { borderVisible: false },
    timeScale: { borderVisible: false, timeVisible: true, maxBarSpacing: 14 },
    localization: { priceFormatter: formatTick },
  });
  const candles = chart.addSeries(CandlestickSeries, {
    borderVisible: false,
    priceFormat: { type: 'custom', formatter: formatTick, minMove: MIN_MOVE },
  });
  const volume = chart.addSeries(HistogramSeries, {
    priceScaleId: 'volume',
    lastValueVisible: false,
    priceLineVisible: false,
  });
  chart.priceScale('right').applyOptions({ scaleMargins: { top: 0.08, bottom: 0.25 } });
  chart.priceScale('volume').applyOptions({ scaleMargins: { top: 0.85, bottom: 0 } });
  return { chart, candles, volume };
}

/** The chart draws on a canvas, so it takes the colors of the stylesheet as values. */
function applyColors({ chart, candles, volume }: Chart) {
  const style = getComputedStyle(document.documentElement);
  const color = (name: string) => style.getPropertyValue(`--${name}`).trim();
  chart.applyOptions({
    layout: {
      background: { color: color('paper') },
      textColor: color('muted'),
      fontFamily: getComputedStyle(document.body).fontFamily,
    },
    grid: { vertLines: { visible: false }, horzLines: { color: color('line') } },
  });
  candles.applyOptions({
    upColor: color('up'),
    downColor: color('down'),
    wickUpColor: color('up'),
    wickDownColor: color('down'),
  });
  volume.applyOptions({ color: color('line') });
}
