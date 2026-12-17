'use client';
import { AreaSeries, createChart, type IChartApi, type ISeriesApi, type UTCTimestamp } from 'lightweight-charts';
import { useEffect, useRef } from 'react';
import { price } from '@shared/format';

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** Compact area chart with a crosshair that reads out the exact price. */
export function PriceChart({ points, tone, theme }: { points: { time: number; value: number }[]; tone: '--buy' | '--avoid'; theme: string }) {
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<{ api: IChartApi; series: ISeriesApi<'Area'> } | null>(null);

  useEffect(() => {
    if (!host.current) return;
    const api = createChart(host.current, {
      autoSize: true,
      layout: { background: { color: 'transparent' }, attributionLogo: false, fontFamily: 'Inter Variable', fontSize: 11 },
      grid: { vertLines: { visible: false }, horzLines: { visible: false } },
      rightPriceScale: { visible: false },
      timeScale: { visible: false, fixLeftEdge: true, fixRightEdge: true },
      handleScroll: false,
      handleScale: false,
      crosshair: { horzLine: { visible: false, labelVisible: false } },
    });
    const series = api.addSeries(AreaSeries, { lineWidth: 2, priceLineVisible: false, lastValueVisible: false });
    series.priceScale().applyOptions({ scaleMargins: { top: 0.14, bottom: 0.06 } });
    chart.current = { api, series };

    const tip = document.createElement('div');
    tip.className = 'pointer-events-none absolute top-0 left-0 z-10 hidden whitespace-nowrap rounded-md border border-line bg-[var(--page)] px-2 py-1 text-[0.8rem] text-ink shadow-lg';
    host.current.append(tip);
    api.subscribeCrosshairMove((p) => {
      const v = p.seriesData.get(series) as { value: number } | undefined;
      if (!v || !p.point || !host.current) {
        tip.style.display = 'none';
        return;
      }
      const when = new Date(Number(p.time) * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
      tip.textContent = `${price(v.value)}  ${when}`;
      tip.style.display = 'block';
      const left = Math.min(Math.max(p.point.x - tip.offsetWidth / 2, 4), host.current.clientWidth - tip.offsetWidth - 4);
      tip.style.transform = `translate(${left}px, 4px)`;
    });
    return () => {
      chart.current = null;
      api.remove();
      tip.remove();
    };
  }, []);

  useEffect(() => {
    const c = chart.current;
    if (!c) return;
    const color = css(tone);
    c.series.applyOptions({ lineColor: color, topColor: `${color}66`, bottomColor: `${color}08` });
    c.api.applyOptions({ crosshair: { vertLine: { color: css('--mute'), labelVisible: false, width: 1 } } });
  }, [tone, theme]);

  useEffect(() => {
    const c = chart.current;
    if (!c) return;
    c.series.setData(points.map((p) => ({ time: p.time as UTCTimestamp, value: p.value })));
    c.api.timeScale().fitContent();
  }, [points]);

  return <div ref={host} className="relative size-full" />;
}
