import type { Candle, Technicals, Trend } from '../../shared/types';

/** Pure functions. `null` means there are not enough candles to calculate the value honestly. */

export function sma(values: number[], period: number): number | null {
  if (period <= 0 || values.length < period) return null;
  return values.slice(-period).reduce((a, b) => a + b, 0) / period;
}

/** Wilder's RSI. */
export function rsi(closes: number[], period = 14): number | null {
  if (closes.length < period + 1) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i]! - closes[i - 1]!;
    if (d > 0) gain += d;
    else loss -= d;
  }
  gain /= period;
  loss /= period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i]! - closes[i - 1]!;
    gain = (gain * (period - 1) + Math.max(d, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-d, 0)) / period;
  }
  if (gain === 0 && loss === 0) return 50;
  return loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
}

/** Average true range as a percentage of the last close. */
export function atrPct(candles: Candle[], period = 14): number | null {
  if (candles.length < period + 1) return null;
  let sum = 0;
  for (let i = candles.length - period; i < candles.length; i++) {
    const c = candles[i]!;
    const prev = candles[i - 1]!.close;
    sum += Math.max(c.high - c.low, Math.abs(c.high - prev), Math.abs(c.low - prev));
  }
  return (sum / period / candles.at(-1)!.close) * 100;
}

/** Nearest swing lows/highs: a candle whose extreme is not exceeded by its two neighbours on each side. */
export function supportResistance(candles: Candle[], price: number, minGapPct = 1): { support: number | null; resistance: number | null } {
  if (candles.length < 12) return { support: null, resistance: null };
  const lows: number[] = [];
  const highs: number[] = [];
  for (let i = 2; i < candles.length - 2; i++) {
    const around = [candles[i - 2]!, candles[i - 1]!, candles[i + 1]!, candles[i + 2]!];
    if (around.every((c) => c.low >= candles[i]!.low)) lows.push(candles[i]!.low);
    if (around.every((c) => c.high <= candles[i]!.high)) highs.push(candles[i]!.high);
  }
  // Levels closer than one average candle are noise, not support or resistance.
  const gap = Math.min(Math.max(minGapPct, 1), 25) / 100;
  const below = lows.filter((l) => l < price * (1 - gap));
  const above = highs.filter((h) => h > price * (1 + gap));
  return {
    support: below.length ? Math.max(...below) : null,
    resistance: above.length ? Math.min(...above) : null,
  };
}

/** Change of the mean volume of the last `n` candles against the `n` before them. */
export function volumeChange(candles: Candle[], n: number): number | null {
  if (candles.length < n * 2) return null;
  const mean = (list: Candle[]) => list.reduce((a, c) => a + c.volume, 0) / list.length;
  const before = mean(candles.slice(-n * 2, -n));
  return before > 0 ? (mean(candles.slice(-n)) / before - 1) * 100 : null;
}

export function computeTechnicals(candles: Candle[], timeframe: '15m' | '1h', price: number | null): Technicals | null {
  const last = candles.at(-1);
  if (!last) return null;
  const closes = candles.map((c) => c.close);
  const ref = price ?? last.close;
  const smaFast = sma(closes, 9);
  const smaSlow = sma(closes, 30);
  const back = closes.at(-7);
  const range = atrPct(candles);

  let trend: Trend = 'Unknown';
  if (smaFast !== null && smaSlow !== null) {
    const gap = (smaFast / smaSlow - 1) * 100;
    trend = gap > 0.5 && ref > smaSlow ? 'Bullish' : gap < -0.5 && ref < smaSlow ? 'Bearish' : 'Neutral';
  }
  return {
    timeframe,
    candles: candles.length,
    rsi: rsi(closes),
    smaFast,
    smaSlow,
    // The newest candle is still forming, so its volume would understate activity.
    volumeChangePct: volumeChange(candles.slice(0, -1), 6),
    momentumPct: back ? (ref / back - 1) * 100 : null,
    ...supportResistance(candles, ref, range ?? undefined),
    atrPct: range,
    trend,
    lastCandleAt: last.time * 1000,
  };
}
