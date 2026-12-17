import { describe, expect, it } from 'vitest';
import { isSolanaAddress, parseTokenInput } from '../backend/address';
import { decide, type DecisionInput } from '../backend/engine/decide';
import { rejectReason } from '../backend/engine/filter';
import { computeTechnicals, rsi, sma, supportResistance } from '../backend/engine/indicators';
import { price } from '../shared/format';
import type { Candle, Technicals } from '../shared/types';
import { BONK, market, NOW, security } from './fixtures';

const tech = (over: Partial<Technicals> = {}): Technicals => ({
  timeframe: '1h', candles: 120, rsi: 60, smaFast: 1, smaSlow: 0.95, volumeChangePct: 60, momentumPct: 6, support: 0.9, resistance: 1.1,
  atrPct: 3, trend: 'Bullish', lastCandleAt: NOW - 600_000, ...over,
});

const input = (over: Partial<DecisionInput> = {}): DecisionInput => ({
  market: market(), security: security(), technicals: tech(), sentiment: { communityUpPct: 70, fearGreed: null, mentions: 1 },
  sensitivity: 'balanced', minLiquidityUsd: 50_000, position: null, now: NOW, ...over,
});

describe('addresses', () => {
  it('accepts only strings that decode to 32 bytes', () => {
    expect(isSolanaAddress(BONK)).toBe(true);
    expect(isSolanaAddress('11111111111111111111111111111111')).toBe(true);
    expect(isSolanaAddress('zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz')).toBe(false);
    expect(isSolanaAddress(`${BONK}x`)).toBe(false);
    expect(isSolanaAddress('0xba0c122ad2420756a408a1b3ef421b9159cb8b8d')).toBe(false);
  });
  it('reads DEX Screener links and refuses other sites and chains', () => {
    const pair = '5zpyutju9ee6jfymdgok7f6s5kczqtc9fomp3uekuya9';
    expect(parseTokenInput(`https://dexscreener.com/solana/${pair}?x=1`)).toEqual({ kind: 'pair', pair });
    expect(parseTokenInput(`dexscreener.com/solana/${pair}`)).toEqual({ kind: 'pair', pair });
    expect(() => parseTokenInput('https://dexscreener.com/ethereum/0xabc')).toThrow(/Only Solana/);
    expect(() => parseTokenInput(`https://dexscreener.com.evil.io/solana/${pair}`)).toThrow();
    expect(() => parseTokenInput('hello')).toThrow();
  });
});

describe('indicators', () => {
  it('matches a published Wilder RSI example', () => {
    const closes = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28];
    expect(rsi(closes)!).toBeCloseTo(70.46, 1);
  });
  it('returns null instead of guessing from too little data', () => {
    expect(rsi([1, 2, 3])).toBeNull();
    expect(sma([1, 2], 3)).toBeNull();
    expect(computeTechnicals([], '1h', 1)).toBeNull();
  });
  it('handles a flat and a one-way series', () => {
    expect(rsi(Array(20).fill(5))).toBe(50);
    expect(rsi(Array.from({ length: 20 }, (_, i) => i + 1))).toBe(100);
  });
  it('only reports levels that really traded', () => {
    const candles: Candle[] = Array.from({ length: 40 }, (_, i) => {
      const mid = 10 + Math.sin(i / 3);
      return { time: i, open: mid, close: mid, high: mid + 0.1, low: mid - 0.1, volume: 1 };
    });
    const { support, resistance } = supportResistance(candles, 10);
    expect(candles.some((c) => c.low === support)).toBe(true);
    expect(candles.some((c) => c.high === resistance)).toBe(true);
    expect(support!).toBeLessThan(10);
    expect(resistance!).toBeGreaterThan(10);
  });
});

describe('decision engine', () => {
  it('recommends BUY only when every condition is met', () => {
    const d = decide(input());
    expect(d.recommendation).toBe('BUY');
    expect(d.invalidationPrice).toBe(0.9);
    expect(d.entry).toContain('$0.9');
    expect(d.confidence).toBeLessThanOrEqual(95);
  });

  it.each<[string, Partial<DecisionInput>]>([
    ['mint authority unknown', { security: security({ mintAuthority: 'unknown', status: 'partial' }) }],
    ['holder data missing', { security: security({ top10Pct: null, status: 'partial' }) }],
    ['security unavailable', { security: security({ status: 'unavailable', mintAuthority: 'unknown', freezeAuthority: 'unknown', top10Pct: null }) }],
    ['no chart', { technicals: null }],
    ['too few candles', { technicals: tech({ candles: 12 }) }],
    ['stale candles', { technicals: tech({ lastCandleAt: NOW - 5 * 3_600_000 }) }],
    ['stale market data', { market: market({ fetchedAt: NOW - 10 * 60_000 }) }],
    ['price unavailable', { market: market({ priceUsd: null }) }],
    ['liquidity unavailable', { market: market({ liquidityUsd: null }) }],
    ['rising volume on a falling price', { technicals: tech({ momentumPct: -3 }) }],
    ['downtrend', { technicals: tech({ trend: 'Bearish' }) }],
  ])('never says BUY with: %s', (_, over) => {
    expect(decide(input(over)).recommendation).toBe('HOLD');
  });

  it.each<[string, Partial<DecisionInput>]>([
    ['active mint authority', { security: security({ mintAuthority: 'active' }) }],
    ['active freeze authority', { security: security({ freezeAuthority: 'active' }) }],
    ['rugged', { security: security({ rugged: true }) }],
    ['one dominant wallet', { security: security({ largestHolderPct: 30 }) }],
    ['concentrated supply', { security: security({ top10Pct: 70 }) }],
    ['danger finding', { security: security({ risks: [{ name: 'x', description: '', level: 'danger' }] }) }],
    ['almost no liquidity', { market: market({ liquidityUsd: 900 }) }],
    ['buys without sells', { market: market({ txns: { m5: null, h1: null, h6: null, h24: { buys: 900, sells: 3 } } }) }],
    ['24h collapse', { market: market({ priceChange: { m5: 0, h1: 0, h6: 0, h24: -85 } }) }],
  ])('says AVOID, or SELL when held, with: %s', (_, over) => {
    const avoid = decide(input(over));
    expect(avoid.recommendation).toBe('AVOID');
    expect(avoid.risk).toBe('Extreme');
    expect(avoid.invalidationPrice).toBeNull();
    expect(decide(input({ ...over, position: { invalidationPrice: null } })).recommendation).toBe('SELL');
  });

  it('never says SELL without a position', () => {
    const weak = { technicals: tech({ trend: 'Bearish', rsi: 25, momentumPct: -12, volumeChangePct: 80 }) };
    expect(decide(input(weak)).recommendation).toBe('HOLD');
    expect(decide(input({ ...weak, market: market({ txns: { m5: null, h1: { buys: 20, sells: 80 }, h6: null, h24: null } }), position: { invalidationPrice: null } })).recommendation).toBe('SELL');
  });

  it('says SELL when the invalidation level breaks', () => {
    const d = decide(input({ position: { invalidationPrice: 1.05 } }));
    expect(d.recommendation).toBe('SELL');
    expect(d.evidence.some((e) => e.code === 'stop')).toBe(true);
  });

  it('marks missing data as missing, never as safe', () => {
    const d = decide(input({ security: security({ lpLockedPct: null, top10Pct: null, mintAuthority: 'unknown', status: 'partial' }) }));
    const missing = d.evidence.filter((e) => e.kind === 'missing').map((e) => e.code);
    expect(missing).toEqual(expect.arrayContaining(['lp-unknown', 'holders-unknown', 'mint-unknown']));
    expect(d.evidence.some((e) => e.code === 'authorities')).toBe(false);
    expect(d.risk).not.toBe('Low');
  });

  it('always backs the recommendation with evidence and an invalidation', () => {
    for (const over of [{}, { technicals: null }, { security: security({ rugged: true }) }]) {
      const d = decide(input(over));
      expect(d.evidence.length).toBeGreaterThan(2);
      expect(d.invalidation.length).toBeGreaterThan(10);
    }
  });
});

describe('filter and formatting', () => {
  const limits = { minLiquidityUsd: 50_000, minVolumeUsd: 25_000 };
  it('drops unsuitable tokens before any paid-for lookup', () => {
    expect(rejectReason(market(), limits, NOW)).toBeNull();
    expect(rejectReason(market({ symbol: 'USDC' }), limits, NOW)).toBe('not a memecoin');
    expect(rejectReason(market({ liquidityUsd: null }), limits, NOW)).toBe('low liquidity');
    expect(rejectReason(market({ pairCreatedAt: NOW - 60_000 }), limits, NOW)).toBe('too new');
  });
  it('keeps tiny prices readable', () => {
    expect(price(0.0000247)).toBe('$0.0000247');
    expect(price(0.5)).toBe('$0.5');
    expect(price(1.234)).toBe('$1.23');
    expect(price(null)).toBe('unavailable');
  });
});

describe('chart signal', async () => {
  const { chartSignal } = await import('../backend/engine/chartSignal');
  const { describeChart, parseChartReply } = await import('../backend/ai/chartAnalyst');
  const T0 = Math.floor(NOW / 1000) - 120 * 300;
  const series = (fn: (i: number) => number, vol = (i: number) => 1000 + i * 10): Candle[] =>
    Array.from({ length: 120 }, (_, i) => {
      const o = fn(i - 1 < 0 ? 0 : i - 1);
      const c = fn(i);
      return { time: T0 + i * 300, open: o, high: Math.max(o, c) * 1.002, low: Math.min(o, c) * 0.998, close: c, volume: vol(i) };
    });
  // A steady climb with small pullbacks.
  const up = series((i) => 1 + i * 0.003 + Math.sin(i * 1.7) * 0.025, (i) => (i > 110 ? 3000 : 1000));
  const down = series((i) => 2 - i * 0.006 + Math.sin(i * 1.7) * 0.025, (i) => (i > 110 ? 3000 : 1000));
  const engine = { recommendation: 'HOLD' as const, risk: 'High' as const };

  it('reads a steady uptrend as BUY and a steady downtrend as SELL', () => {
    expect(chartSignal({ candles: up, timeframe: '5m', price: null, engine, now: NOW })!.signal).toBe('BUY');
    expect(chartSignal({ candles: down, timeframe: '5m', price: null, engine, now: NOW })!.signal).toBe('SELL');
  });
  it('never says BUY without a safety analysis, with too little history or on stale candles', () => {
    expect(chartSignal({ candles: up, timeframe: '5m', price: null, engine: null, now: NOW })!.signal).toBe('HOLD');
    expect(chartSignal({ candles: up.slice(-30), timeframe: '5m', price: null, engine, now: NOW })!.signal).not.toBe('BUY');
    expect(chartSignal({ candles: up, timeframe: '5m', price: null, engine, now: NOW + 3_600_000 })!.signal).toBe('HOLD');
  });
  it('lets the safety analysis veto the chart', () => {
    expect(chartSignal({ candles: up, timeframe: '5m', price: null, engine: { recommendation: 'AVOID', risk: 'Extreme' }, now: NOW })!.signal).toBe('AVOID');
  });
  it('drops invented figures from the AI reply and explains without AI', () => {
    const s = chartSignal({ candles: up, timeframe: '5m', price: null, engine, now: NOW })!;
    const reply = parseChartReply(JSON.stringify({
      summary: 'The trend is up and buyers are active on rising volume. It will hit $9.99 soon. Momentum is positive and RSI is not overbought yet.',
      points: ['Watch the support level', 'Price target is $50'],
      stance: 'agree',
    }), { price: s.price });
    expect(reply.summary).not.toMatch(/9\.99/);
    expect(reply.points.join(' ')).not.toMatch(/50/);
    expect(describeChart(s).summary.length).toBeGreaterThan(40);
  });
  it('writes the reading in Azerbaijani, leads with the action and drops invented figures', () => {
    const s = chartSignal({ candles: up, timeframe: '5m', price: null, engine, now: NOW })!;
    const built = describeChart(s);
    expect(built.summary.startsWith('İndi almaq olar.')).toBe(true);
    expect(built.points.some((p) => p.startsWith('Almaq üçün:'))).toBe(true);
    expect(built.points.some((p) => p.startsWith('Satmaq üçün:'))).toBe(true);
    const reply = parseChartReply(JSON.stringify({
      summary: 'İndi almaq olar. Qiymət tezliklə $9.99 olacaq. Trend yüksələndir və MACD müsbətdir, alıcılar güclüdür.',
      points: ['Almaq üçün: həcm artmalıdır', 'Satmaq üçün: zəmanətli qazanc yoxdur'],
      stance: 'agree',
    }), { price: s.price });
    expect(reply.summary).toBe('İndi almaq olar. Trend yüksələndir və MACD müsbətdir, alıcılar güclüdür.');
    expect(reply.points).toEqual(['Almaq üçün: həcm artmalıdır']);
  });
});
