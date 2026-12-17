'use client';
import {
  CandlestickSeries, createChart, HistogramSeries, LineSeries, LineStyle,
  type IChartApi, type IPriceLine, type ISeriesApi, type UTCTimestamp,
} from 'lightweight-charts';
import { useEffect, useRef, useState } from 'react';
import { price } from '@shared/format';
import { emaSeries } from '@shared/ta';
import type { Candle } from '@shared/types';

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
/** The chart library shows UTC; shifting the data shows the user's own clock. */
const local = (sec: number) => (sec - new Date(sec * 1000).getTimezoneOffset() * 60) as UTCTimestamp;

export interface ChartLevel {
  price: number;
  label: string;
  tone: '--buy' | '--avoid' | '--hold';
}

interface Parts {
  api: IChartApi;
  candles: ISeriesApi<'Candlestick'>;
  volume: ISeriesApi<'Histogram'>;
  fast: ISeriesApi<'Line'>;
  slow: ISeriesApi<'Line'>;
  lines: IPriceLine[];
}

/** Candles, volume and EMA 9/21, with the signal's key levels drawn as price lines. */
export function LiveCandleChart({ candles, levels, theme, viewKey }: { candles: Candle[]; levels: ChartLevel[]; theme: string; viewKey: string }) {
  const host = useRef<HTMLDivElement>(null);
  const parts = useRef<Parts | null>(null);
  const fitted = useRef<string | null>(null);
  const [hover, setHover] = useState<Candle | null>(null);

  useEffect(() => {
    if (!host.current) return;
    const api = createChart(host.current, {
      autoSize: true,
      layout: { background: { color: 'transparent' }, attributionLogo: false, fontFamily: 'Inter Variable', fontSize: 12 },
      localization: { priceFormatter: price },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.08, bottom: 0.24 } },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false, rightOffset: 6 },
      crosshair: { mode: 0 },
    });
    const priceFormat = { type: 'custom' as const, formatter: price, minMove: 1e-12 };
    const candleSeries = api.addSeries(CandlestickSeries, { priceFormat, priceLineVisible: true, lastValueVisible: true, borderVisible: false });
    const volume = api.addSeries(HistogramSeries, { priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
    api.priceScale('vol').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 }, visible: false });
    const line = { lineWidth: 2 as const, priceFormat, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false };
    const fast = api.addSeries(LineSeries, { ...line, color: '#f7b42e' });
    const slow = api.addSeries(LineSeries, { ...line, color: '#7a6bff' });
    parts.current = { api, candles: candleSeries, volume, fast, slow, lines: [] };

    api.subscribeCrosshairMove((p) => {
      const c = p.seriesData.get(candleSeries) as { open: number; high: number; low: number; close: number } | undefined;
      const v = p.seriesData.get(volume) as { value: number } | undefined;
      setHover(c && p.time ? { time: Number(p.time), ...c, volume: v?.value ?? 0 } : null);
    });
    return () => {
      parts.current = null;
      fitted.current = null;
      api.remove();
    };
  }, []);

  useEffect(() => {
    const p = parts.current;
    if (!p) return;
    const up = css('--buy');
    const down = css('--avoid');
    p.candles.applyOptions({ upColor: up, downColor: down, wickUpColor: up, wickDownColor: down });
    p.api.applyOptions({
      layout: { textColor: css('--mute') },
      grid: { vertLines: { color: css('--line') }, horzLines: { color: css('--line') } },
      crosshair: { vertLine: { color: css('--mute'), labelBackgroundColor: css('--accent') }, horzLine: { color: css('--mute'), labelBackgroundColor: css('--accent') } },
    });
  }, [theme]);

  useEffect(() => {
    const p = parts.current;
    if (!p) return;
    const up = css('--buy');
    const down = css('--avoid');
    p.candles.setData(candles.map((c) => ({ time: local(c.time), open: c.open, high: c.high, low: c.low, close: c.close })));
    p.volume.setData(candles.map((c) => ({ time: local(c.time), value: c.volume, color: `${c.close >= c.open ? up : down}55` })));
    const closes = candles.map((c) => c.close);
    const line = (values: (number | null)[]) => values.flatMap((v, i) => (v === null ? [] : [{ time: local(candles[i]!.time), value: v }]));
    p.fast.setData(line(emaSeries(closes, 9)));
    p.slow.setData(line(emaSeries(closes, 21)));
    // Zoom to the newest candles once per token and timeframe; afterwards the user's own zoom is kept.
    if (candles.length && fitted.current !== viewKey) {
      fitted.current = viewKey;
      // After layout: with autoSize the first frame can still have zero width, which skews the range.
      const n = candles.length;
      requestAnimationFrame(() => parts.current?.api.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 120), to: n + 5 }));
    }
  }, [candles, viewKey]);

  useEffect(() => {
    const p = parts.current;
    if (!p) return;
    for (const l of p.lines) p.candles.removePriceLine(l);
    p.lines = levels.map((l) =>
      p.candles.createPriceLine({ price: l.price, color: css(l.tone), lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: l.label }),
    );
  }, [levels, theme]);

  const shown = hover ?? candles.at(-1) ?? null;
  const change = shown ? (shown.close / shown.open - 1) * 100 : null;
  return (
    <div className="relative size-full">
      <div ref={host} className="absolute inset-0" />
      {shown && (
        <p className="pointer-events-none absolute left-3 top-2 z-10 flex flex-wrap gap-x-3.5 text-[0.85rem] tabular-nums text-mute">
          <span>O <b className="font-medium text-ink">{price(shown.open)}</b></span>
          <span>H <b className="font-medium text-ink">{price(shown.high)}</b></span>
          <span>L <b className="font-medium text-ink">{price(shown.low)}</b></span>
          <span>C <b className="font-medium text-ink">{price(shown.close)}</b></span>
          {change !== null && <span className={change >= 0 ? 'text-buy' : 'text-avoid'}>{change >= 0 ? '+' : ''}{change.toFixed(2)}%</span>}
          <span className="text-[#f7b42e]">EMA 9</span>
          <span className="text-[#7a6bff]">EMA 21</span>
        </p>
      )}
    </div>
  );
}
