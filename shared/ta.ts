import type { ChartTimeframe } from './types';

/**
 * Indicator series shared by the backend (chart signal) and the renderer (chart overlays).
 * Pure functions; a `null` entry means there are not enough candles yet for an honest value.
 */

export function emaSeries(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  const k = 2 / (period + 1);
  let prev = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = values[i]! * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export interface MacdPoint {
  macd: number;
  signal: number;
  hist: number;
}

/** MACD(12, 26, 9). */
export function macdSeries(values: number[], fast = 12, slow = 26, signal = 9): (MacdPoint | null)[] {
  const f = emaSeries(values, fast);
  const s = emaSeries(values, slow);
  const line = values.map((_, i) => (f[i] != null && s[i] != null ? f[i]! - s[i]! : null));
  const start = line.findIndex((v) => v !== null);
  const out: (MacdPoint | null)[] = new Array(values.length).fill(null);
  if (start < 0) return out;
  const sig = emaSeries(line.slice(start) as number[], signal);
  for (let i = start; i < values.length; i++) {
    const m = line[i]!;
    const g = sig[i - start];
    if (g != null) out[i] = { macd: m, signal: g, hist: m - g };
  }
  return out;
}

/** Bollinger bands (20, 2). */
export function bollinger(values: number[], period = 20, mult = 2): { mid: number; upper: number; lower: number } | null {
  if (values.length < period) return null;
  const win = values.slice(-period);
  const mid = win.reduce((a, b) => a + b, 0) / period;
  const sd = Math.sqrt(win.reduce((a, b) => a + (b - mid) ** 2, 0) / period);
  return { mid, upper: mid + mult * sd, lower: mid - mult * sd };
}

export const CHART_TIMEFRAMES: readonly ChartTimeframe[] = ['1m', '5m', '15m', '1h', '4h'];
export const TIMEFRAME_SEC: Record<ChartTimeframe, number> = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14_400 };
