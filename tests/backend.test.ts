import { describe, expect, it, vi } from 'vitest';
import { AiAnalyst, applyStance, buildPayload, parseReply, removeInventedFigures } from '../backend/ai/analyst';
import { createProviders } from '../backend/ai/providers';
import { Database } from '../backend/db';
import { decide } from '../backend/engine/decide';
import { HttpClient } from '../backend/http';
import { redact, silentLogger } from '../backend/log';
import { dedupe, newsForToken, parseFeed } from '../backend/news/news';
import { PaperTrading, slippage, STARTING_BALANCE } from '../backend/paper';
import { parseLinks, parsePair } from '../backend/providers/dexscreener';
import { mergeSecurity, parseRugCheck } from '../backend/providers/security';
import { aggregate, judge, rankTraders, type TradeRow } from '../backend/engine/traders';
import { parseBirdeye, parseTrades } from '../backend/providers/traders';
import { httpsUrl, text } from '../backend/sanitize';
import { BackendService } from '../backend/service';
import { DEFAULT_SETTINGS } from '../shared/ipc';
import type { ProviderId } from '../shared/types';
import { BONK, market, security } from './fixtures';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const live = () => market({ fetchedAt: Date.now(), pairCreatedAt: Date.now() - 90 * 86_400_000 });

describe('paper trading', () => {
  it('charges fees and slippage and reconciles to the cent', () => {
    const p = new PaperTrading(new Database(':memory:'));
    p.buy(live(), 20, 0.9);
    let f = p.portfolio();
    expect(f.cash).toBeCloseTo(30);
    expect(f.open[0]!.avgEntryPrice).toBeGreaterThan(1);
    expect(f.equity!).toBeLessThan(STARTING_BALANCE);
    expect(f.winRate).toBeNull();

    p.sell(f.open[0]!.id, 50, { ...live(), priceUsd: 2 });
    p.sell(f.open[0]!.id, 100, { ...live(), priceUsd: 2 });
    f = p.portfolio();
    expect(f.open).toHaveLength(0);
    expect(f.winRate).toBe(100);
    expect(f.realizedUsd).toBeGreaterThan(19);
    expect(f.cash).toBeCloseTo(STARTING_BALANCE + f.realizedUsd, 6);
    expect(f.trades).toHaveLength(3);
  });
  it('refuses to trade without a live price, enough cash or an open position', () => {
    const p = new PaperTrading(new Database(':memory:'));
    expect(() => p.buy(live(), 51, null)).toThrow(/available/);
    expect(() => p.buy({ ...live(), priceUsd: null }, 10, null)).toThrow(/No live price/);
    expect(() => p.buy({ ...live(), fetchedAt: Date.now() - 300_000 }, 10, null)).toThrow(/out of date/);
    expect(() => p.sell(1, 100, live())).toThrow(/no longer open/);
    expect(p.portfolio().cash).toBe(STARTING_BALANCE);
  });
  it('makes large orders in small pools expensive', () => {
    expect(slippage(50, 1_000_000)).toBeLessThan(0.003);
    expect(slippage(5_000, 10_000)).toBeGreaterThan(0.4);
  });
});

describe('external data', () => {
  const pair = {
    chainId: 'solana', dexId: 'x', pairAddress: BONK, baseToken: { address: BONK, name: '<b>Evil</b>‮', symbol: '$EV' },
    quoteToken: { address: 'So11111111111111111111111111111111111111112' }, priceUsd: 'abc', info: { imageUrl: 'javascript:alert(1)' },
  };
  it('sanitizes a DEX Screener pair and leaves gaps as null', () => {
    const m = parsePair(pair)!;
    expect(m).toMatchObject({ name: 'Evil', symbol: 'EV', priceUsd: null, liquidityUsd: null, logoUrl: null, marketCap: null });
    expect(parsePair({ ...pair, chainId: 'bsc' })).toBeNull();
    expect(parsePair({ ...pair, quoteToken: { address: BONK } })).toBeNull();
    expect(parsePair(null)).toBeNull();
  });
  it('sorts project links by their real host', () => {
    expect(parseLinks({
      websites: [{ url: 'https://x.com/fromsite' }, { url: 'http://coin.example' }, { url: 'https://second.example' }],
      socials: [{ type: 'telegram', url: 'https://t.me.evil.io/a' }, { type: 'twitter', url: 'https://twitter.com/coin' }, { type: 'telegram', url: 'https://t.me/coin' }],
    })).toEqual({ website: 'https://coin.example/', telegram: 'https://t.me/coin', x: 'https://twitter.com/coin' });
    expect(parseLinks({ websites: [{ url: 'javascript:alert(1)' }], socials: 'x' })).toEqual({ website: null, telegram: null, x: null });
  });
  it('does not count pools as whales', () => {
    const f = parseRugCheck({
      mint: BONK, token: { mintAuthority: null, freezeAuthority: null }, rugged: false, risks: [],
      markets: [{ pubkey: 'pool', marketType: 'pump_fun_amm', lp: { lpLockedPct: 100, baseUSD: 10, quoteUSD: 10 } }, { pubkey: 'c', marketType: 'orca_whirlpool', lp: { lpLockedPct: 0, baseUSD: 900, quoteUSD: 900 } }],
      topHolders: [{ address: 'a', owner: 'pool', pct: 40 }, { address: 'b', owner: 'w1', pct: 5 }, { address: 'd', owner: 'w2', pct: 3 }],
    })!;
    expect(f).toMatchObject({ mintAuthority: 'revoked', top10Pct: 8, largestHolderPct: 5, lpLockedPct: 100 });
  });
  it('lets one "active" authority outvote a "revoked" one and keeps unknown unknown', () => {
    const r = mergeSecurity([{ source: 'a', mintAuthority: 'revoked' }, { source: 'b', mintAuthority: 'active' }]);
    expect(r.mintAuthority).toBe('active');
    expect(r.freezeAuthority).toBe('unknown');
    expect(mergeSecurity([]).status).toBe('unavailable');
  });
  it('accepts https links only and strips markup', () => {
    expect(httpsUrl('http://a.io')).toBeNull();
    expect(httpsUrl('https://u:p@a.io')).toBeNull();
    expect(text('A &amp; B <script>x</script>')).toBe('A & B x');
  });
  it('keeps credentials out of logs', () => {
    expect(redact('GET /?auth_token=abc123&x=1 Bearer gsk_abcdefghijk')).not.toMatch(/abc123|abcdefghijk/);
  });
});

describe('http client', () => {
  it('caches, shares running requests and backs off after a 429', async () => {
    const f = vi.fn(async () => json({ a: 1 }));
    const http = new HttpClient(f, silentLogger);
    await Promise.all([http.json('https://x/1', { source: 'rugcheck', ttl: 1000 }), http.json('https://x/1', { source: 'rugcheck', ttl: 1000 })]);
    await http.json('https://x/1', { source: 'rugcheck', ttl: 1000 });
    expect(f).toHaveBeenCalledTimes(1);

    const limited = vi.fn(async () => json({}, 429));
    const http2 = new HttpClient(limited, silentLogger);
    await expect(http2.json('https://x/2', { source: 'rugcheck' })).rejects.toThrow(/rate limit/);
    await expect(http2.json('https://x/3', { source: 'rugcheck' })).rejects.toThrow(/rate limit/);
    expect(limited).toHaveBeenCalledTimes(1);
  });
});

describe('news', () => {
  const now = Date.parse('2026-12-13T12:00:00Z');
  const item = (title: string, link: string, date = 'Sun, 13 Dec 2026 10:00:00 GMT') => `<item><title><![CDATA[${title}]]></title><link>${link}</link><pubDate>${date}</pubDate></item>`;
  const feed = (...items: string[]) => parseFeed(`<rss><channel>${items.join('')}</channel></rss>`, { source: 'S', url: '' }, now);

  it('drops items without a date or source link and removes duplicates', () => {
    const items = feed(
      item('Solana news', 'https://a.io/1?utm_source=x'), item('Solana news!', 'https://b.io/2'), item('Same', 'https://a.io/1'),
      item('No date', 'https://a.io/3', ''), item('Bad link', 'javascript:alert(1)'), item('Old', 'https://a.io/4', 'Sun, 01 Nov 2026 10:00:00 GMT'),
    );
    expect(items.map((n) => n.url)).toEqual(['https://a.io/1', 'https://b.io/2', 'https://a.io/1']);
    expect(dedupe(items)).toHaveLength(1);
  });
  it('does not give a small copycat the news of the real token', () => {
    const news = feed(item('BONK burns supply', 'https://a.io/1'), item('Bitcoin rises', 'https://a.io/2'));
    expect(newsForToken(news, market({ symbol: 'Bonk', name: 'Bonk', marketCap: 100_000_000 }))).toHaveLength(1);
    expect(newsForToken(news, market({ symbol: 'Bonk', name: 'Bonk', marketCap: 90_000 }))).toHaveLength(0);
    expect(newsForToken(news, market({ symbol: 'BTC', name: 'Bitcoin', marketCap: 100_000_000 }))).toHaveLength(0);
  });
});

describe('AI review', () => {
  const input = () => {
    const m = live();
    const base = { market: m, security: security(), technicals: null, sentiment: { communityUpPct: null, fearGreed: null, mentions: 0 } };
    return { ...base, news: [], decision: decide({ ...base, sensitivity: 'balanced', minLiquidityUsd: 50_000, position: null, now: Date.now() }) };
  };
  const good = JSON.stringify({ summary: 'TEST is up 10% over the last day. Buyers are slightly more active than sellers right now.', stance: 'agree' });

  it('removes sentences with figures we never supplied', () => {
    const payload = buildPayload(input());
    expect(removeInventedFigures('It is up 10% today. It will reach $5.40 soon. Liquidity is $600K.', payload)).toBe('It is up 10% today. Liquidity is $600K.');
  });
  it('rejects promises and junk', () => {
    const payload = buildPayload(input());
    expect(() => parseReply('sorry, no', payload)).toThrow();
    expect(() => parseReply(JSON.stringify({ summary: 'This token offers guaranteed profit for everyone who buys it right now.' }), payload)).toThrow(/promise/);
  });
  it('can only make a recommendation more cautious', () => {
    expect(applyStance('BUY', 'more_cautious')).toBe('HOLD');
    expect(applyStance('AVOID', 'agree')).toBe('AVOID');
    expect(applyStance('SELL', 'more_cautious')).toBe('SELL');
  });

  const analyst = (fetchFn: (url: string, init?: RequestInit) => Promise<Response>, keys: Partial<Record<ProviderId, string>>) =>
    new AiAnalyst(createProviders(new HttpClient(fetchFn, silentLogger)), new Database(':memory:'), silentLogger, (id) => keys[id]);

  it('falls back to the next free provider and caches the answer', async () => {
    const f = vi.fn(async (url: string) => (url.includes('googleapis') ? json({}, 429) : json({ choices: [{ message: { content: good } }] })));
    const ai = analyst(f, { gemini: 'k', groq: 'k' });
    const first = await ai.analyze(input(), DEFAULT_SETTINGS);
    expect(first.result?.info.provider).toBe('groq');
    await ai.analyze(input(), DEFAULT_SETTINGS);
    expect(f).toHaveBeenCalledTimes(2);
  });
  it('asks Gemini to think briefly and drops the setting for models that refuse it', async () => {
    const levels: unknown[] = [];
    const gemini = createProviders(new HttpClient(async (url, init) => {
      const level = JSON.parse(String(init?.body)).generationConfig.thinkingConfig?.thinkingLevel;
      levels.push(level);
      return level && url.includes('gemini-3-old') ? json({}, 400) : json({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] });
    }, silentLogger)).gemini;
    expect(await gemini.complete('k', 'gemini-3.8-flash', 's', 'u')).toBe('ok');
    expect(await gemini.complete('k', 'gemini-3-old', 's', 'u')).toBe('ok');
    expect(await gemini.complete('k', 'gemini-3-old', 's', 'u')).toBe('ok');
    expect(await gemini.complete('k', 'gemini-2.5-flash', 's', 'u')).toBe('ok');
    expect(levels).toEqual(['low', 'low', undefined, undefined, undefined]);
  });
  it('never uses a paid provider or model on its own', async () => {
    const f = vi.fn(async () => json({ choices: [{ message: { content: good } }] }));
    expect((await analyst(f, { deepseek: 'k' }).analyze(input(), DEFAULT_SETTINGS)).result).toBeNull();
    const paid = { ...DEFAULT_SETTINGS, aiModels: { ...DEFAULT_SETTINGS.aiModels, openrouter: 'openai/gpt-9' } };
    const out = await analyst(f, { openrouter: 'k' }).analyze(input(), paid);
    expect(out.result).toBeNull();
    expect(out.notice).toMatch(/not a free/);
    expect(f).not.toHaveBeenCalled();
  });
  it('explains a provider failure without failing the analysis', async () => {
    const out = await analyst(async () => json({}, 401), { gemini: 'k' }).analyze(input(), DEFAULT_SETTINGS);
    expect(out).toEqual({ result: null, notice: expect.stringMatching(/API key/) });
  });
});

describe('top traders', () => {
  const H = 3_600_000;
  const t = (side: 'buy' | 'sell', tokens: number, usd: number, hour: number, wallet = 'w'): TradeRow => ({ wallet, side, tokens, usd, at: hour * H });
  const winner = [t('buy', 1000, 1000, 0), t('buy', 1000, 1000, 2), t('sell', 500, 750, 4), t('sell', 500, 750, 6)];

  it('matches sales to purchases at average cost', () => {
    expect(aggregate(winner, 1.5)[0]).toMatchObject({ buys: 2, sells: 2, realizedUsd: 500, pnlUsd: 1000, heldShare: 0.5 });
  });
  it('never counts tokens bought earlier as profit', () => {
    expect(aggregate([t('sell', 1000, 5000, 1)], 1)[0]).toMatchObject({ pnlUsd: null, heldShare: null });
    expect(aggregate([t('buy', 100, 100, 0), t('sell', 1000, 1000, 1)], 1)[0]!.pnlUsd).toBeCloseTo(0);
  });
  it('recommends only a proven, still open and copyable position', () => {
    const s = aggregate(winner, 1.5)[0]!;
    expect(judge(s).verdict).toBe('follow');
    expect(judge({ ...s, tags: ['sniper'] }).verdict).toBe('avoid');
    expect(judge({ ...s, buys: 60, sells: 60 }).verdict).toBe('avoid');
    expect(judge({ ...s, pnlUsd: -200 }).verdict).toBe('avoid');
    expect(judge({ ...s, pnlUsd: -5 }).verdict).toBe('unclear');
    expect(judge({ ...s, heldShare: 0.1 }).verdict).toBe('unclear');
    expect(judge({ ...s, heldShare: null }).verdict).toBe('unclear');
    expect(judge(aggregate(winner, null)[0]!).verdict).toBe('unclear');
  });
  it('names nobody when the token itself is rated AVOID', () => {
    const stats = aggregate(winner, 1.5);
    expect(rankTraders(stats, 'HOLD')).toMatchObject({ pick: 'w', advice: expect.stringContaining('+50%') });
    const bad = rankTraders(stats, 'AVOID');
    expect(bad.pick).toBeNull();
    expect(bad.traders[0]!.verdict).toBe('unclear');
    expect(rankTraders([], null).pick).toBeNull();
  });
  it('reads sides from the token address and drops broken rows', () => {
    const row = (from: string, to: string, over = {}) => ({ attributes: { tx_from_address: BONK, from_token_address: from, to_token_address: to, from_token_amount: '2', to_token_amount: '3', volume_in_usd: '10', block_timestamp: '2026-12-13T10:00:00Z', ...over } });
    const rows = parseTrades({ data: [row('SOL', BONK), row(BONK, 'SOL'), row('SOL', BONK, { volume_in_usd: 'x' }), row('SOL', BONK, { tx_from_address: '<b>' })] }, BONK);
    expect(rows.map((r) => [r.side, r.tokens])).toEqual([['buy', 3], ['sell', 2]]);
    expect(parseTrades(null, BONK)).toEqual([]);
  });
  it('reads Birdeye rows and keeps gaps as null', () => {
    const [x] = parseBirdeye({ data: { items: [{ owner: BONK, tags: ['sniper'], tradeBuy: 1, tradeSell: 2, volumeBuy: 10, holdVolume: 5, volumeBuyUSD: 100, totalPnl: 7 }, { owner: 'x' }] } });
    expect(x).toMatchObject({ buys: 1, sells: 2, heldShare: 0.5, pnlUsd: 7, realizedUsd: null, lastAt: null, tags: ['sniper'] });
  });
});

describe('service', () => {
  it('survives a total outage: reports the error, invents nothing', async () => {
    const s = new BackendService({ dataDir: ':memory:', fetch: async () => json({}, 404), log: silentLogger, emit: () => {} });
    await s.scanner.runNow();
    const d = await s.handle('dashboard:get', undefined);
    expect(d.main).toBeNull();
    expect(d.opportunities).toEqual([]);
    expect(d.scanner.lastError).toBeTruthy();
    await s.stop();
  });
  it('never runs two scans at once', async () => {
    const s = new BackendService({ dataDir: ':memory:', fetch: async () => json({}, 404), log: silentLogger, emit: () => {} });
    expect(s.scanner.runNow()).toBe(s.scanner.runNow());
    await s.scanner.runNow();
    await s.stop();
  });
  it('ignores stored settings that are no longer valid', () => {
    const db = new Database(':memory:');
    db.saveSettings({ scanIntervalSec: 120 });
    db.sql.prepare("INSERT INTO settings VALUES('minLiquidityUsd', '-5'), ('theme', 'broken{')").run();
    expect(db.getSettings()).toEqual({ ...DEFAULT_SETTINGS, scanIntervalSec: 120 });
  });
});
