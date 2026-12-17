import type { Database } from '../db';
import { HttpError, type HttpClient } from '../http';
import { errorText, type Logger } from '../log';
import { arr, num, obj } from '../sanitize';
import { isPumpFunMint } from '../pump/feed';

/**
 * Read-only view of the user's own wallet: which pump.fun coins it holds, and what it paid and got
 * back for them, worked out from its own transactions on chain. Only the public address is used.
 * Nothing here can sign or send a transaction.
 */

const RPC = 'https://api.mainnet-beta.solana.com';
const TOKEN_PROGRAMS = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];
const WSOL = 'So11111111111111111111111111111111111111112';
/** Trades read per coin. Older ones are not counted. */
const HISTORY_PER_COIN = 100;
/** RPC calls per round, so the public RPC never rate-limits the rest of the app. */
const CALLS_PER_ROUND = 4;
const ROUND_MS = 10_000;
/** Transactions per batch request. */
const TX_BATCH = 8;

/** Per coin, everything the wallet put in and took out. Amounts in SOL and in dollars at the time of the trade. */
export interface Ledger {
  boughtTokens: number;
  soldTokens: number;
  spentSol: number;
  receivedSol: number;
  spentUsd: number;
  receivedUsd: number;
  lastTradeAt: number;
}

export interface WalletTrade {
  mint: string;
  side: 'buy' | 'sell';
  tokens: number;
  sol: number;
  at: number;
}

export interface WalletStatus {
  state: 'off' | 'syncing' | 'live' | 'error';
  progress: string | null;
  lastError: string | null;
}

/**
 * One transaction signed by the wallet, turned into swaps: a pump.fun token went up while SOL went down
 * (a buy), or the other way round (a sell). Wrapped SOL held by the wallet counts as SOL. Transfers
 * without a SOL leg are not trades and are ignored.
 */
export function parseWalletTx(raw: unknown, wallet: string): WalletTrade[] {
  const t = obj(obj(raw).result ?? raw);
  const meta = obj(t.meta);
  if (meta.err) return [];
  const keys = arr(obj(obj(t.transaction).message).accountKeys).map((k) => (typeof k === 'string' ? k : String(obj(k).pubkey)));
  if (keys[0] !== wallet) return [];
  const at = (num(t.blockTime) ?? 0) * 1000;
  const pre = arr(meta.preBalances).map(Number);
  const post = arr(meta.postBalances).map(Number);
  // The network fee is part of what a buy costs, so it stays in.
  let sol = ((post[0] ?? 0) - (pre[0] ?? 0)) / 1e9;

  const tokens = new Map<string, number>();
  const read = (list: unknown, sign: 1 | -1) => {
    for (const b of arr(list).map(obj)) {
      if (b.owner !== wallet || typeof b.mint !== 'string') continue;
      const ui = num(obj(b.uiTokenAmount).uiAmountString) ?? num(obj(b.uiTokenAmount).uiAmount) ?? 0;
      tokens.set(b.mint, (tokens.get(b.mint) ?? 0) + sign * ui);
    }
  };
  read(meta.preTokenBalances, -1);
  read(meta.postTokenBalances, 1);
  sol += tokens.get(WSOL) ?? 0;
  tokens.delete(WSOL);

  const moved = [...tokens].filter(([mint, d]) => isPumpFunMint(mint) && Math.abs(d) > 0);
  // One coin per swap. Anything more complex (routes through several coins) cannot be split fairly.
  if (moved.length !== 1) return [];
  const [mint, delta] = moved[0]!;
  if (delta > 0 && sol < 0) return [{ mint, side: 'buy', tokens: delta, sol: -sol, at }];
  if (delta < 0 && sol > 0) return [{ mint, side: 'sell', tokens: -delta, sol, at }];
  return [];
}

export function applyTrade(ledgers: Record<string, Ledger>, t: WalletTrade, solUsd: number | null) {
  const l = (ledgers[t.mint] ??= { boughtTokens: 0, soldTokens: 0, spentSol: 0, receivedSol: 0, spentUsd: 0, receivedUsd: 0, lastTradeAt: 0 });
  const usd = solUsd === null ? 0 : t.sol * solUsd;
  if (t.side === 'buy') {
    l.boughtTokens += t.tokens;
    l.spentSol += t.sol;
    l.spentUsd += usd;
  } else {
    l.soldTokens += t.tokens;
    l.receivedSol += t.sol;
    l.receivedUsd += usd;
  }
  l.lastTradeAt = Math.max(l.lastTradeAt, t.at);
}

/** Hourly SOL prices for the last 90 days, so old trades are valued at the price of their day. */
export class SolPrice {
  constructor(private http: HttpClient) {}
  private points: [number, number][] = [];
  private loadedAt = 0;

  async at(ms: number): Promise<number | null> {
    if (Date.now() - this.loadedAt > 20 * 60_000 || !this.points.length) {
      try {
        const data = obj(await this.http.json('https://api.coingecko.com/api/v3/coins/solana/market_chart?vs_currency=usd&days=90', { source: 'coingecko', ttl: 20 * 60_000 }));
        const pts = arr(data.prices).map((p) => arr(p).map(Number)).filter((p) => p.length === 2 && p.every(Number.isFinite)) as [number, number][];
        if (pts.length) {
          this.points = pts;
          this.loadedAt = Date.now();
        }
      } catch {
        if (!this.points.length) return null;
      }
    }
    if (!this.points.length) return null;
    // Nearest point; the list is sorted by time.
    let lo = 0;
    let hi = this.points.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.points[mid]![0] < ms) lo = mid + 1;
      else hi = mid;
    }
    const a = this.points[Math.max(lo - 1, 0)]!;
    const b = this.points[lo]!;
    return Math.abs(a[0] - ms) < Math.abs(b[0] - ms) ? a[1] : b[1];
  }
}

/** Per coin: the wallet's token account for it, how far its history has been read, and the ledger. */
interface CoinSync {
  account: string;
  /** Newest signature already read on that account; null until the first read. */
  newest: string | null;
  /** True once every trade up to the balance last seen has been read. Only then is the cost shown. */
  caughtUp: boolean;
  balance: number;
  ledger: Ledger | null;
}

interface Saved {
  address: string;
  coins: Record<string, CoinSync>;
}

/** The wallet's pump.fun token accounts: coin → account address and balance. */
export function parseAccounts(answers: unknown[]): Map<string, { account: string; balance: number }> {
  const out = new Map<string, { account: string; balance: number }>();
  for (const answer of answers) {
    for (const acc of arr(obj(obj(answer).result).value).map(obj)) {
      const info = obj(obj(obj(obj(acc.account).data).parsed).info);
      const ui = num(obj(info.tokenAmount).uiAmountString) ?? 0;
      if (typeof info.mint !== 'string' || !isPumpFunMint(info.mint) || typeof acc.pubkey !== 'string') continue;
      const prev = out.get(info.mint);
      // A coin can sit in more than one account; the biggest one carries its trades.
      if (!prev || ui > prev.balance) out.set(info.mint, { account: acc.pubkey, balance: ui + (prev?.balance ?? 0) });
      else prev.balance += ui;
    }
  }
  return out;
}

/**
 * Reads trades from each coin's own token account rather than the wallet's full history: busy wallets
 * receive spam transactions every second, which would bury the real buys and sells.
 */
export class WalletTracker {
  status: WalletStatus = { state: 'off', progress: null, lastError: null };
  holdings = new Map<string, number>();
  private saved: Saved | null = null;
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  /** Orders coins so the most valuable ones get their history first. */
  rank: (mints: string[]) => string[] = (m) => m;

  constructor(private http: HttpClient, private db: Database, private log: Logger, private sol: SolPrice, private onChange: () => void) {}

  get address() {
    return this.saved?.address ?? null;
  }

  get ledgers(): Record<string, Ledger> {
    const out: Record<string, Ledger> = {};
    for (const [mint, c] of Object.entries(this.saved?.coins ?? {})) if (c.ledger && c.caughtUp) out[mint] = c.ledger;
    return out;
  }

  setAddress(address: string | null) {
    if (address === this.address) return;
    this.stop();
    this.holdings.clear();
    if (!address) {
      this.saved = null;
      this.status = { state: 'off', progress: null, lastError: null };
      this.onChange();
      return;
    }
    const stored = this.db.getState<Saved>(`mywallet2.${address}`);
    this.saved = stored?.address === address && stored.coins ? stored : { address, coins: {} };
    this.status = { state: 'syncing', progress: null, lastError: null };
    this.onChange();
    this.schedule(0);
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(delay = ROUND_MS) {
    this.timer = setTimeout(() => void this.round(), delay);
  }

  private rpc(method: string, params: unknown[]) {
    return this.http
      .json(RPC, {
        source: 'mywallet', ttl: 0, timeoutMs: 20_000, retries: 3,
        init: { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) },
      })
      .then((r) => {
        const e = obj(r).error;
        if (e) throw new Error(String(obj(e).message ?? 'RPC error'));
        return obj(r).result;
      });
  }

  /**
   * Several calls in one request. Returns the answers up to the first one that failed, in the order asked:
   * the public RPC throttles part of a batch, and what did arrive is still progress.
   */
  private async batch(calls: [string, unknown[]][]): Promise<unknown[]> {
    const body = JSON.stringify(calls.map(([method, params], id) => ({ jsonrpc: '2.0', id, method, params })));
    const r = await this.http.json(RPC, { source: 'mywallet', ttl: 0, timeoutMs: 40_000, retries: 3, init: { method: 'POST', headers: { 'content-type': 'application/json' }, body } });
    const byId = new Map(arr(r).map(obj).map((x) => [Number(x.id), x]));
    const out: unknown[] = [];
    for (let i = 0; i < calls.length; i++) {
      const x = byId.get(i);
      if (!x || x.error) {
        if (out.length) break;
        const message = String(obj(x?.error).message ?? 'RPC batch answer missing');
        throw /too many requests/i.test(message) ? new HttpError(429, message, 10_000) : new Error(message);
      }
      out.push(x.result);
    }
    return out;
  }

  private async round() {
    const s = this.saved;
    if (!s || this.busy) return;
    this.busy = true;
    try {
      const accounts = await this.readAccounts(s.address);
      let budget = CALLS_PER_ROUND;
      // A coin needs reading when it is new, or when its balance moved since the last look (a trade happened).
      const due = this.rank([...accounts.keys()]).filter((mint) => {
        const c = s.coins[mint];
        const a = accounts.get(mint)!;
        return !c || c.account !== a.account || !c.caughtUp || Math.abs(c.balance - a.balance) > a.balance * 1e-6;
      });
      const progress = () => `${[...accounts.keys()].filter((m) => s.coins[m]?.caughtUp).length}/${accounts.size}`;
      for (const mint of due) {
        if (budget <= 1) break;
        budget = await this.syncCoin(s, mint, accounts.get(mint)!, budget);
        if (this.saved !== s) return;
        // Show each coin as soon as its history is in.
        this.status = { state: 'syncing', progress: progress(), lastError: null };
        this.onChange();
      }
      // Forget coins that left the wallet completely.
      for (const mint of Object.keys(s.coins)) if (!accounts.has(mint)) delete s.coins[mint];
      this.db.setState(`mywallet2.${s.address}`, s);
      const synced = [...accounts.keys()].filter((m) => s.coins[m]?.caughtUp && s.coins[m]?.balance === accounts.get(m)!.balance).length;
      const done = synced === accounts.size;
      this.status = { state: done ? 'live' : 'syncing', progress: done ? null : `${synced}/${accounts.size}`, lastError: null };
    } catch (err) {
      this.log.warn('my wallet sync failed', errorText(err));
      // The public RPC throttles bursts; that only slows the first sync down and is not worth an alarm.
      const throttled = err instanceof HttpError && err.status === 429;
      this.status = throttled ? { ...this.status, state: 'syncing', lastError: null } : { ...this.status, state: 'error', lastError: errorText(err) };
    } finally {
      this.busy = false;
      if (this.saved === s) {
        this.onChange();
        this.schedule();
      }
    }
  }

  private async readAccounts(address: string) {
    const answers = await Promise.all(
      TOKEN_PROGRAMS.map((programId) => this.rpc('getTokenAccountsByOwner', [address, { programId }, { encoding: 'jsonParsed', commitment: 'confirmed' }]).then((result) => ({ result }))),
    );
    const accounts = parseAccounts(answers);
    this.holdings = new Map([...accounts].map(([mint, a]) => [mint, a.balance]));
    return accounts;
  }

  /** Reads one coin's new trades within the call budget. Returns the budget left. */
  private async syncCoin(s: Saved, mint: string, a: { account: string; balance: number }, budget: number): Promise<number> {
    const prev = s.coins[mint]?.account === a.account ? s.coins[mint] : undefined;
    budget--;
    const result = await this.rpc('getSignaturesForAddress', [a.account, { limit: HISTORY_PER_COIN, commitment: 'confirmed', ...(prev?.newest ? { until: prev.newest } : {}) }]);
    // Oldest first, and failed transactions still move the bookmark forward.
    const all = arr(result).map(obj).filter((x) => typeof x.signature === 'string').reverse();
    if (!all.length) {
      s.coins[mint] = { account: a.account, newest: prev?.newest ?? '', caughtUp: true, balance: a.balance, ledger: prev?.ledger ?? null };
      return budget;
    }
    // Read in slices; the bookmark keeps the place, so a busy coin finishes over a few rounds.
    let slice = all.slice(0, TX_BATCH);
    const sigs = slice.filter((x) => !x.err).map((x) => x.signature as string);
    const ledger: Ledger | null = prev?.ledger ? { ...prev.ledger } : null;
    const ledgers: Record<string, Ledger> = ledger ? { [mint]: ledger } : {};
    // The public RPC takes seconds per request, so the slice goes as one batch.
    const txs = sigs.length ? await this.batch(sigs.map((sig) => ['getTransaction', [sig, { encoding: 'json', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]])) : [];
    budget--;
    if (txs.length < sigs.length) {
      // Only part arrived: move the bookmark to the last transaction that was read, never past it.
      const last = sigs[txs.length - 1]!;
      slice = slice.slice(0, slice.findIndex((x) => x.signature === last) + 1);
    }
    for (const tx of txs) {
      for (const t of parseWalletTx(tx, s.address)) if (t.mint === mint) applyTrade(ledgers, t, await this.sol.at(t.at));
    }
    const caughtUp = slice.length === all.length;
    s.coins[mint] = {
      account: a.account, newest: slice.at(-1)!.signature as string, caughtUp,
      // The balance is only taken as matched once the history reached it; otherwise the coin stays due.
      balance: caughtUp ? a.balance : -1,
      ledger: ledgers[mint] ?? null,
    };
    return budget;
  }
}
