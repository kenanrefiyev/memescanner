import { describe, expect, it, vi } from 'vitest';
import { Database } from '../backend/db';
import { HttpClient } from '../backend/http';
import { silentLogger } from '../backend/log';
import { diffBalances, isPumpFunMint, parseBalances, parseMigration, PumpFeed, type SocketLike } from '../backend/pump/feed';
import { buildPumpReport, type PumpInput } from '../backend/pump/report';
import { PumpSignals } from '../backend/pump/signals';
import { parseRugCheck } from '../backend/providers/security';
import { BackendService } from '../backend/service';
import { DEFAULT_SETTINGS } from '../shared/ipc';
import type { PumpReport, SmartMoneyTrade } from '../shared/types';
import { market, NOW, security } from './fixtures';

const TWO = '7jHGjfwer6d7eMjvPuHJdxpRxsQk7TDZ7BxVyHEFpump';
const COPY = '7JJkoGcZp7Kch3uM3mbWynNR1o4G8d9sgziLinWgpump';
const WALLET = '5YRgrP3mjGzrzirYYN5HAQH19cTYREYwGxW6XRJQUzij';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const two = (over: Parameters<typeof market>[0] = {}) =>
  market({
    address: TWO, symbol: 'TWO', name: 'TwoStrangers', dexId: 'meteora', liquidityUsd: 173_000, marketCap: 2_500_000, fdv: 2_500_000,
    volume: { m5: 1, h1: 20_000, h6: 100_000, h24: 700_000 }, priceChange: { m5: 0, h1: 4, h6: 10, h24: 20 },
    links: { website: null, telegram: null, x: 'https://x.com/two' }, ...over,
  });

const input = (over: Partial<PumpInput> = {}): PumpInput => ({
  market: two(), security: security({ holderCount: 35_000, creatorPct: 0, largestHolderPct: 3.3, top10Pct: 15 }),
  venues: ['pumpswap', 'meteora'], orders: { paid: true, paidAt: NOW - 3_600_000, boosts: 10 }, sameSymbol: [two(), two({ address: COPY, liquidityUsd: 1_100 })],
  graduatedAt: null, trades: [], minHolders: 500, recommendation: 'HOLD', reason: 'Not enough price history for a trend analysis', invalidationPrice: null, now: NOW, ...over,
});

const buy = (over: Partial<SmartMoneyTrade> = {}): SmartMoneyTrade => ({ name: 'slingoor', wallet: WALLET, side: 'buy', tokens: 1_000_000, usd: 2_500, at: NOW - 60_000, ...over });

describe('pump.fun feed parsing', () => {
  it('recognises pump.fun mints', () => {
    expect(isPumpFunMint(TWO)).toBe(true);
    expect(isPumpFunMint('DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263')).toBe(false);
    expect(isPumpFunMint('notpump')).toBe(false);
  });
  it('reads a PumpPortal migration and ignores everything else', () => {
    // Shape captured from the live feed.
    expect(parseMigration(JSON.stringify({ signature: 'x', mint: TWO, txType: 'migrate', pool: 'pump-amm' }))).toBe(TWO);
    expect(parseMigration(JSON.stringify({ message: "Subscribed to 'migration' events." }))).toBeNull();
    expect(parseMigration(JSON.stringify({ mint: TWO, txType: 'buy' }))).toBeNull();
    expect(parseMigration('{broken')).toBeNull();
  });
  it('turns balance changes into buys and sells, ignoring dust and other tokens', () => {
    const acc = (mint: string, amount: string) => ({ account: { data: { parsed: { info: { mint, tokenAmount: { amount, decimals: 6 } } } } } });
    const before = parseBalances([{ result: { value: [acc(TWO, '1000000000'), acc(COPY, '5000000')] } }]);
    const after = parseBalances([
      { result: { value: [acc(TWO, '1000000001')] } },
      { result: { value: [acc('So11111111111111111111111111111111111111112', '9'), acc('C3pump', 'x')] } },
    ]);
    expect(diffBalances(before, after)).toEqual([{ mint: COPY, side: 'sell', tokens: 5 }]);
    const later = parseBalances([{ result: { value: [acc(TWO, '3000000000')] } }]);
    expect(diffBalances(after, later)).toEqual([{ mint: TWO, side: 'buy', tokens: 1999.999999 }]);
  });
});

describe('pump.fun report', () => {
  it('lists every reason a coin qualifies and passes a clean coin', () => {
    const r = buildPumpReport(input({ graduatedAt: NOW - 5 * 60_000, trades: [buy()] }));
    expect(r.triggers.map((t) => t.kind)).toEqual(['smartMoney', 'graduated', 'holders', 'dexPaid', 'xBuzz']);
    expect(r.triggers[0]!.text).toBe('slingoor bought $2.5K');
    expect(r.triggers[1]!.text).toBe('Graduated from pump.fun 5 minutes ago');
    expect(r.checks.filter((c) => c.status === 'fail')).toEqual([]);
    expect(r.verdict).toBe('watch');
    expect(r.plain.at(-1)).toMatch(/^Not a buy yet: not enough price history/i);
  });
  it('says ready only when the rule engine says BUY', () => {
    const r = buildPumpReport(input({ recommendation: 'BUY', invalidationPrice: 0.0021 }));
    expect(r.verdict).toBe('ready');
    expect(r.plain.at(-1)).toContain('below $0.0021');
  });
  it('skips a copycat of a bigger coin with the same ticker', () => {
    const fake = two({ address: COPY, liquidityUsd: 1_100, marketCap: 1_100, volume: { m5: 0, h1: 0, h6: 0, h24: 28_000 } });
    const r = buildPumpReport(input({ market: fake, sameSymbol: [two(), fake], recommendation: 'BUY' }));
    expect(r.verdict).toBe('skip');
    expect(r.checks.find((c) => c.id === 'copycat')!.status).toBe('fail');
    expect(r.plain[0]).toMatch(/^Skip it\./);
  });
  it('does not call the original a copycat because of a fake pool elsewhere', () => {
    // Live case: a $TWO copy with $11.4M "liquidity", an $11.8M cap and $79K of daily volume.
    const inflated = two({ address: 'CafCtb2BmUwL2PBswsQfgkraWKmK4FL8pgiRyg3gDhfv', liquidityUsd: 11_400_000, marketCap: 11_800_000, volume: { m5: 0, h1: 0, h6: 0, h24: 79_000 } });
    const r = buildPumpReport(input({ sameSymbol: [two(), inflated] }));
    expect(r.checks.find((c) => c.id === 'copycat')!.status).toBe('pass');
    expect(r.verdict).toBe('watch');
  });
  it('catches pool money larger than the whole coin', () => {
    const r = buildPumpReport(input({ market: two({ liquidityUsd: 11_400_000, marketCap: 11_800_000 }) }));
    expect(r.checks.find((c) => c.id === 'liquidity')).toMatchObject({ status: 'fail', title: "Numbers don't add up" });
  });
  it('flags a dev bag, a whale and a tracked trader who already sold', () => {
    const r = buildPumpReport(input({
      security: security({ creatorPct: 22, largestHolderPct: 20 }),
      trades: [buy({ at: NOW - 120_000 }), buy({ side: 'sell', at: NOW - 60_000 })],
    }));
    const status = Object.fromEntries(r.checks.map((c) => [c.id, c.status]));
    expect(status).toMatchObject({ creator: 'fail', whale: 'fail', 'smart-exit': 'warn' });
    expect(r.triggers.some((t) => t.kind === 'smartMoney')).toBe(false);
  });
  it('never treats missing data as a pass', () => {
    const r = buildPumpReport(input({ venues: null, sameSymbol: null, security: security({ status: 'unavailable', top10Pct: null, largestHolderPct: null, insiderWallets: null, lpLockedPct: null }) }));
    const unknown = r.checks.filter((c) => c.status === 'unknown').map((c) => c.id);
    expect(unknown).toEqual(expect.arrayContaining(['copycat', 'whale', 'top10', 'insiders', 'lp', 'rugcheck']));
  });
  it('reads the creator share from RugCheck', () => {
    const facts = parseRugCheck({ mint: TWO, token: { supply: 1_000_000, mintAuthority: null, freezeAuthority: null }, creatorBalance: 50_000 });
    expect(facts!.creatorPct).toBeCloseTo(5);
  });
});

describe('pump.fun signals and live feed', () => {
  it('keeps signals across restarts and puts tracked buys first', () => {
    const db = new Database(':memory:');
    const s = new PumpSignals(db);
    const now = Date.now();
    s.graduated(COPY, now - 1_000);
    s.trade(TWO, buy({ at: now - 5_000 }));
    s.save();
    const again = new PumpSignals(db);
    expect(again.recent(now - 60_000)).toEqual([TWO, COPY]);
    expect(again.get(TWO).trades).toHaveLength(1);
  });
  it('subscribes to graduations and reconnects after a drop', async () => {
    vi.useFakeTimers();
    try {
      const sockets: (SocketLike & { sent: string[] })[] = [];
      const factory = () => {
        const s = { sent: [] as string[], onopen: null, onmessage: null, onclose: null, onerror: null, send(d: string) { this.sent.push(d); }, close() {} } as SocketLike & { sent: string[] };
        sockets.push(s);
        return s;
      };
      const graduated = vi.fn();
      const feed = new PumpFeed(new HttpClient(async () => json({ result: { value: [] } }), silentLogger), silentLogger, { graduated, trade: vi.fn() }, factory);
      feed.start([]);
      sockets[0]!.onopen!({});
      expect(sockets[0]!.sent).toEqual([JSON.stringify({ method: 'subscribeMigration' })]);
      sockets[0]!.onmessage!({ data: JSON.stringify({ mint: TWO, txType: 'migrate', pool: 'pump-amm' }) });
      expect(graduated).toHaveBeenCalledWith(TWO, expect.any(Number));
      expect(feed.status).toMatchObject({ state: 'live', graduations: 1 });
      sockets[0]!.onclose!({});
      expect(feed.status.state).toBe('error');
      await vi.advanceTimersByTimeAsync(5_000);
      expect(sockets).toHaveLength(2);
      feed.stop();
      expect(feed.status.state).toBe('off');
    } finally {
      vi.useRealTimers();
    }
  });
  it('reports a tracked wallet buy only after a baseline reading', async () => {
    vi.useFakeTimers();
    try {
      const acc = (amount: string) => ({ account: { data: { parsed: { info: { mint: TWO, tokenAmount: { amount, decimals: 6 } } } } } });
      let amount = '1000000';
      const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
        const program = JSON.parse(String(init!.body)).params[1].programId as string;
        return json({ result: { value: program.startsWith('Tokenz') ? [acc(amount)] : [] } });
      });
      const trade = vi.fn();
      const feed = new PumpFeed(new HttpClient(fetch, silentLogger), silentLogger, { graduated: vi.fn(), trade }, null);
      feed.start([{ name: 'slingoor', address: WALLET }]);
      await vi.advanceTimersByTimeAsync(2_500);
      expect(trade).not.toHaveBeenCalled();
      amount = '5000000';
      await vi.advanceTimersByTimeAsync(31_000);
      expect(trade).toHaveBeenCalledWith(TWO, expect.objectContaining({ name: 'slingoor', side: 'buy', tokens: 4 }));
      feed.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Top Opportunities', () => {
  it('keeps only pump.fun coins with a reason to be there and no failed check', () => {
    const s = new BackendService({ dataDir: ':memory:', fetch: async () => json({}, 404), log: silentLogger, emit: () => {}, socket: null });
    const save = (address: string, pump: PumpReport | undefined, rec = 'HOLD') =>
      s.db.saveAnalysis({
        id: 0, address, market: two({ address }), security: security(), technicals: null, sentiment: { communityUpPct: null, fearGreed: null, mentions: 0 },
        recommendation: rec as 'HOLD', confidence: 50, score: 50, risk: 'High', trend: 'Unknown', reason: 'r', summary: 's', evidence: [], entry: '', invalidation: '',
        invalidationPrice: null, ai: null, aiNotice: null, chart: [], chartTimeframe: null, origin: 'scanner', createdAt: Date.now(), ...(pump ? { pump } : {}),
      });
    const report = (verdict: PumpReport['verdict'], triggers: PumpReport['triggers'] = [{ kind: 'graduated', text: 'Graduated', at: null }]): PumpReport => ({ triggers, checks: [], verdict, headline: 'h', plain: ['p'], smartMoney: [], graduatedAt: null });
    save(TWO, report('watch'));
    save(COPY, report('skip'));
    save('2qEHjDLDLbuBgRYvsxhc5D6uDWAivNFZGan56P1tpump', report('watch', []));
    save('DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', undefined);
    save('9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump', report('ready'));
    const list = (s as unknown as { dashboard(): { opportunities: { address: string }[] } }).dashboard().opportunities.map((o) => o.address);
    expect(list).toEqual(['9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump', TWO]);
    expect(DEFAULT_SETTINGS.pumpOnly).toBe(true);
  });
});

describe('preload bridge', () => {
  it('allows every event the backend can send', async () => {
    const { readFileSync } = await import('node:fs');
    const { EVENT_NAMES } = await import('../shared/ipc');
    const preload = readFileSync(new URL('../electron/preload.ts', import.meta.url), 'utf8');
    for (const name of EVENT_NAMES) expect(preload).toContain(`'${name}'`);
  });
});
