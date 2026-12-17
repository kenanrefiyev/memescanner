import { bollinger, emaSeries, macdSeries, TIMEFRAME_SEC } from '../../shared/ta';
import type { Candle, ChartSignal, ChartTimeframe, Evidence, Recommendation, RiskLevel, Trend } from '../../shared/types';
import { atrPct, rsi, supportResistance, volumeChange } from './indicators';

/**
 * Reads the chart alone and says whether it currently argues for buying, selling or waiting.
 * Deterministic: the AI explains it and may make it more cautious, never more optimistic.
 * Safety findings of the full analysis always win over the chart.
 */

export const MIN_CANDLES = 40;

export interface ChartInput {
  candles: Candle[];
  timeframe: ChartTimeframe;
  /** Live price; replaces the close of the still forming candle. */
  price: number | null;
  engine: { recommendation: Recommendation; risk: RiskLevel } | null;
  now: number;
}

const pct = (n: number) => `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`;

export function chartSignal({ candles, timeframe, price, engine, now }: ChartInput): ChartSignal | null {
  const last = candles.at(-1);
  if (!last) return null;
  const closes = candles.map((c) => c.close);
  if (price !== null && price > 0) closes[closes.length - 1] = price;
  const ref = closes.at(-1)!;
  const n = closes.length;
  const ev: Evidence[] = [];
  let score = 0;
  const add = (kind: Evidence['kind'], code: string, text: string, points = 0) => {
    ev.push({ kind, code, text });
    score += points;
  };

  const fast = emaSeries(closes, 9);
  const slow = emaSeries(closes, 21);
  const ef = fast.at(-1) ?? null;
  const es = slow.at(-1) ?? null;
  if (ef !== null && es !== null) {
    if (ef > es) add('bullish', 'ema', 'EMA 9 is above EMA 21 (short-term uptrend)', 1);
    else add('bearish', 'ema', 'EMA 9 is below EMA 21 (short-term downtrend)', -1);
    // A cross in the last three candles.
    for (let i = n - 3; i < n; i++) {
      const a = fast[i - 1], b = slow[i - 1], c = fast[i], d = slow[i];
      if (a == null || b == null || c == null || d == null) continue;
      if (a <= b && c > d) add('bullish', 'cross', 'EMA 9 crossed above EMA 21 in the last 3 candles', 1);
      if (a >= b && c < d) add('bearish', 'cross', 'EMA 9 crossed below EMA 21 in the last 3 candles', -1);
    }
    if (ref > es) add('bullish', 'above-ema', 'Price is above EMA 21', 1);
    else add('bearish', 'above-ema', 'Price is below EMA 21', -1);
  } else {
    add('missing', 'ema', 'Not enough candles for the moving averages');
  }

  const macd = macdSeries(closes);
  const m = macd.at(-1) ?? null;
  const mPrev = macd.at(-2) ?? null;
  if (m && mPrev) {
    if (m.hist > 0 && m.hist >= mPrev.hist) add('bullish', 'macd', 'MACD momentum is positive and rising', 1);
    else if (m.hist < 0 && m.hist <= mPrev.hist) add('bearish', 'macd', 'MACD momentum is negative and falling', -1);
    else add(m.hist > 0 ? 'risk' : 'bullish', 'macd', m.hist > 0 ? 'MACD is positive but fading' : 'MACD is negative but recovering');
  }

  const r = rsi(closes);
  if (r !== null) {
    if (r >= 78) add('risk', 'rsi', `RSI is ${r.toFixed(0)}: overbought, late to chase`, -1);
    else if (r >= 50 && r < 70) add('bullish', 'rsi', `RSI is ${r.toFixed(0)}: healthy buying pressure`, 1);
    else if (r >= 70) add('risk', 'rsi', `RSI is ${r.toFixed(0)}: getting hot`);
    else if (r < 30) add('risk', 'rsi', `RSI is ${r.toFixed(0)}: oversold, the fall has not stopped yet`);
    else if (r < 45) add('bearish', 'rsi', `RSI is ${r.toFixed(0)}: sellers in control`, -1);
    else add('bullish', 'rsi', `RSI is ${r.toFixed(0)}: neutral`);
  }

  // The forming candle's volume is incomplete, so volume reads closed candles only.
  const closed = candles.slice(0, -1);
  const vol = volumeChange(closed, 5);
  const recent = closed.slice(-5);
  const upVol = recent.filter((c) => c.close >= c.open).reduce((a, c) => a + c.volume, 0);
  const allVol = recent.reduce((a, c) => a + c.volume, 0);
  const upShare = allVol > 0 ? upVol / allVol : null;
  if (vol !== null && upShare !== null && vol >= 30) {
    if (upShare >= 0.6) add('bullish', 'volume', `Volume ${pct(vol)} and mostly on green candles`, 1);
    else if (upShare <= 0.4) add('bearish', 'volume', `Volume ${pct(vol)} and mostly on red candles`, -1);
  } else if (vol !== null && vol <= -40) {
    add('risk', 'volume', `Volume is fading (${pct(vol)})`);
  }

  const back = closes.at(-11);
  const move = back ? (ref / back - 1) * 100 : null;
  if (move !== null && move <= -15) add('bearish', 'move', `Price fell ${pct(move)} over the last 10 candles`, -1);
  if (move !== null && move >= 40) add('risk', 'move', `Price already rose ${pct(move)} over the last 10 candles: chasing risk`);

  const bb = bollinger(closes);
  if (bb && ref > bb.upper) add('risk', 'bands', 'Price is above the upper Bollinger band (stretched)');
  if (bb && ref < bb.lower) add('risk', 'bands', 'Price is below the lower Bollinger band (heavy selling)');

  const atr = atrPct(candles);
  const { support, resistance } = supportResistance(candles, ref, atr ?? undefined);
  const staleAfter = Math.max(3 * TIMEFRAME_SEC[timeframe], 600) * 1000;
  const stale = now - last.time * 1000 > staleAfter;

  let signal: Recommendation = score >= 3 ? 'BUY' : score <= -3 ? 'SELL' : 'HOLD';
  let gated = false;
  const block = (kind: Evidence['kind'], code: string, text: string) => {
    if (signal === 'BUY') {
      signal = 'HOLD';
      gated = true;
    }
    add(kind, code, text);
  };
  if (n < MIN_CANDLES) block('missing', 'candles', `Only ${n} candles: too little history for a BUY`);
  if (stale) block('missing', 'stale', 'The newest candle is old; trading may have stopped');
  if (signal === 'BUY' && ((r !== null && r >= 78) || (move !== null && move >= 40) || (bb !== null && ref > bb.upper && r !== null && r >= 70))) {
    block('risk', 'stretched', 'The chart is too stretched to buy now; wait for a pullback');
  }
  if (signal === 'BUY' && !engine) block('missing', 'engine', 'No safety analysis of this token yet, so BUY is not possible');
  else if (signal === 'BUY' && engine?.risk === 'Extreme') block('risk', 'engine-risk', 'The safety analysis rates this token Extreme risk');
  if (engine?.recommendation === 'AVOID') {
    signal = 'AVOID';
    add('risk', 'engine-avoid', 'The safety analysis found a disqualifying risk (AVOID): the chart cannot override it');
  }

  let confidence = Math.min(90, 35 + Math.abs(score) * 9);
  if (gated || signal === 'HOLD') confidence = Math.min(confidence, 55);
  if (n < MIN_CANDLES) confidence = Math.min(confidence, 35);

  const trend: Trend = ef === null || es === null ? 'Unknown' : ef > es && ref > es ? 'Bullish' : ef < es && ref < es ? 'Bearish' : 'Neutral';
  const below = (v: number | null) => (v !== null && v < ref ? v : null);
  const above = (v: number | null) => (v !== null && v > ref ? v : null);
  const stop = signal === 'SELL' ? above(es) ?? resistance : support ?? below(es);

  return {
    timeframe, signal, confidence, score, trend, evidence: ev,
    rsi: r, emaFast: ef, emaSlow: es, macdHist: m?.hist ?? null, volumeChangePct: vol,
    support, resistance, stop, price: ref, candles: n, lastCandleAt: last.time * 1000,
  };
}
