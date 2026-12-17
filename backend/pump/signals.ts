import type { SmartMoneyTrade } from '../../shared/types';
import type { Database } from '../db';

const KEEP_MS = 24 * 3_600_000;
const MAX_COINS = 400;
const STATE_KEY = 'pump.signals';

interface CoinSignals {
  graduatedAt: number | null;
  trades: SmartMoneyTrade[];
  lastAt: number;
}

/** Remembers graduations and tracked-wallet trades for a day, across restarts. */
export class PumpSignals {
  private coins = new Map<string, CoinSignals>();
  private dirty = false;

  constructor(private db: Database) {
    const saved = db.getState<[string, CoinSignals][]>(STATE_KEY);
    if (Array.isArray(saved)) for (const [mint, s] of saved) if (s && Array.isArray(s.trades)) this.coins.set(mint, s);
    this.prune();
  }

  private entry(mint: string): CoinSignals {
    let e = this.coins.get(mint);
    if (!e) this.coins.set(mint, (e = { graduatedAt: null, trades: [], lastAt: 0 }));
    return e;
  }

  graduated(mint: string, at: number) {
    const e = this.entry(mint);
    e.graduatedAt ??= at;
    e.lastAt = Math.max(e.lastAt, at);
    this.dirty = true;
  }

  trade(mint: string, t: SmartMoneyTrade) {
    const e = this.entry(mint);
    e.trades = [...e.trades, t].slice(-20);
    e.lastAt = Math.max(e.lastAt, t.at);
    this.dirty = true;
  }

  get(mint: string): { graduatedAt: number | null; trades: SmartMoneyTrade[] } {
    const e = this.coins.get(mint);
    return e ? { graduatedAt: e.graduatedAt, trades: e.trades.slice() } : { graduatedAt: null, trades: [] };
  }

  /** Coins with a fresh signal, newest first. Tracked-wallet buys come before plain graduations. */
  recent(since: number): string[] {
    const bought = (s: CoinSignals) => s.trades.some((t) => t.side === 'buy');
    return [...this.coins]
      .filter(([, s]) => s.lastAt >= since)
      .sort(([, a], [, b]) => Number(bought(b)) - Number(bought(a)) || b.lastAt - a.lastAt)
      .map(([mint]) => mint);
  }

  prune(now = Date.now()) {
    for (const [mint, s] of this.coins) if (s.lastAt < now - KEEP_MS) this.coins.delete(mint);
    if (this.coins.size > MAX_COINS) {
      const oldest = [...this.coins].sort(([, a], [, b]) => a.lastAt - b.lastAt).slice(0, this.coins.size - MAX_COINS);
      for (const [mint] of oldest) this.coins.delete(mint);
    }
  }

  save() {
    if (!this.dirty) return;
    this.prune();
    this.db.setState(STATE_KEY, [...this.coins]);
    this.dirty = false;
  }
}
