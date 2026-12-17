import type { PumpFeedStatus, SmartMoneyTrade, TrackedWallet } from '../../shared/types';
import { isSolanaAddress } from '../address';
import type { HttpClient } from '../http';
import { errorText, type Logger } from '../log';
import { arr, obj } from '../sanitize';

/**
 * Real-time pump.fun signals.
 *
 *  - Graduations come from PumpPortal's free websocket ("subscribeMigration").
 *  - Tracked wallets are watched through the public Solana RPC: their token balances are read every
 *    half minute and compared with the last reading. PumpPortal's wallet stream needs a funded API key,
 *    and reading every transaction is impossible on the free RPC because these wallets receive spam
 *    transfers every second.
 */

const PUMPPORTAL = 'wss://pumpportal.fun/api/data';
const RPC = 'https://api.mainnet-beta.solana.com';
const TOKEN_PROGRAMS = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];
const MIN_POLL_MS = 30_000;
const MAX_BACKOFF_MS = 120_000;

/** Coins launched on pump.fun all carry this vanity suffix in their mint address. */
export const isPumpFunMint = (address: string) => address.endsWith('pump') && isSolanaAddress(address);

export interface SocketLike {
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  send(data: string): void;
  close(): void;
}
export type SocketFactory = (url: string) => SocketLike;

export interface FeedEvents {
  graduated(mint: string, at: number): void;
  trade(mint: string, trade: SmartMoneyTrade): void;
}

/** A graduation message from PumpPortal. Unknown shapes are ignored rather than guessed at. */
export function parseMigration(raw: unknown): string | null {
  let o: Record<string, unknown>;
  try {
    o = obj(typeof raw === 'string' ? JSON.parse(raw) : raw);
  } catch {
    return null;
  }
  const mint = o.mint;
  if (typeof mint !== 'string' || !isPumpFunMint(mint)) return null;
  // Confirmation messages carry no mint; a migration has a txType like "migrate" or names the new pool.
  if (typeof o.txType === 'string' && !/migrat/i.test(o.txType)) return null;
  return mint;
}

export interface Holding {
  raw: bigint;
  decimals: number;
}

/** Raw token amounts per mint, only for pump.fun coins. */
export function parseBalances(answers: unknown[]): Map<string, Holding> {
  const out = new Map<string, Holding>();
  for (const answer of answers) {
    for (const acc of arr(obj(obj(answer).result).value)) {
      const info = obj(obj(obj(obj(obj(acc).account).data).parsed).info);
      const mint = info.mint;
      const amount = obj(info.tokenAmount).amount;
      const decimals = Number(obj(info.tokenAmount).decimals);
      if (typeof mint !== 'string' || !isPumpFunMint(mint) || typeof amount !== 'string' || !/^\d{1,30}$/.test(amount)) continue;
      if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) continue;
      out.set(mint, { raw: (out.get(mint)?.raw ?? 0n) + BigInt(amount), decimals });
    }
  }
  return out;
}

/** What changed between two readings of one wallet. Only clear moves count, so rounding dust never looks like a trade. */
export function diffBalances(before: Map<string, Holding>, after: Map<string, Holding>): { mint: string; side: 'buy' | 'sell'; tokens: number }[] {
  const out: { mint: string; side: 'buy' | 'sell'; tokens: number }[] = [];
  for (const mint of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(mint)?.raw ?? 0n;
    const b = after.get(mint)?.raw ?? 0n;
    const decimals = after.get(mint)?.decimals ?? before.get(mint)?.decimals ?? 6;
    if (b === a) continue;
    const delta = b > a ? b - a : a - b;
    // Ignore changes below 1% of the larger balance.
    const base = a > b ? a : b;
    if (delta * 100n < base) continue;
    out.push({ mint, side: b > a ? 'buy' : 'sell', tokens: Number(delta) / 10 ** decimals });
  }
  return out;
}

export class PumpFeed {
  status: PumpFeedStatus = { state: 'off', graduations: 0, smartTrades: 0, lastEventAt: null };
  private socket: SocketLike | null = null;
  private reconnect: NodeJS.Timeout | null = null;
  private poller: NodeJS.Timeout | null = null;
  private backoff = 5_000;
  private running = false;
  private wallets: TrackedWallet[] = [];
  private snapshots = new Map<string, Map<string, Holding>>();
  private polling = false;

  constructor(
    private http: HttpClient,
    private log: Logger,
    private events: FeedEvents,
    private socketFactory: SocketFactory | null = typeof WebSocket === 'function' ? (url) => new WebSocket(url) as unknown as SocketLike : null,
  ) {}

  start(wallets: TrackedWallet[]) {
    this.setWallets(wallets);
    if (this.running) return;
    this.running = true;
    this.connect();
    this.schedulePoll(2_000);
  }

  stop() {
    this.running = false;
    if (this.reconnect) clearTimeout(this.reconnect);
    if (this.poller) clearTimeout(this.poller);
    this.reconnect = this.poller = null;
    const s = this.socket;
    this.socket = null;
    if (s) {
      s.onclose = s.onerror = s.onmessage = s.onopen = null;
      try {
        s.close();
      } catch {
        /* already closed */
      }
    }
    this.status = { ...this.status, state: 'off' };
  }

  /** A changed list starts a fresh baseline for new wallets, so their existing bags are not reported as buys. */
  setWallets(wallets: TrackedWallet[]) {
    const keep = new Set(wallets.map((w) => w.address));
    for (const k of this.snapshots.keys()) if (!keep.has(k)) this.snapshots.delete(k);
    this.wallets = wallets.slice();
  }

  private connect() {
    if (!this.running) return;
    if (!this.socketFactory) {
      this.status = { ...this.status, state: 'error' };
      this.log.warn('pump feed: this runtime has no WebSocket');
      return;
    }
    this.status = { ...this.status, state: 'connecting' };
    let s: SocketLike;
    try {
      s = this.socketFactory(PUMPPORTAL);
    } catch (err) {
      this.log.warn('pump feed: connect failed', errorText(err));
      return this.retry();
    }
    this.socket = s;
    s.onopen = () => {
      this.backoff = 5_000;
      this.status = { ...this.status, state: 'live' };
      s.send(JSON.stringify({ method: 'subscribeMigration' }));
    };
    s.onmessage = (ev) => {
      const mint = parseMigration(ev.data);
      if (!mint) return;
      const at = Date.now();
      this.status = { ...this.status, graduations: this.status.graduations + 1, lastEventAt: at };
      this.events.graduated(mint, at);
    };
    s.onerror = () => this.log.warn('pump feed: websocket error');
    s.onclose = () => {
      if (this.socket !== s) return;
      this.socket = null;
      this.retry();
    };
  }

  private retry() {
    if (!this.running) return;
    this.status = { ...this.status, state: 'error' };
    this.reconnect = setTimeout(() => this.connect(), this.backoff);
    this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
  }

  /** Two RPC calls per wallet per round; the interval grows with the list to stay inside the free quota. */
  private schedulePoll(delay = Math.max(MIN_POLL_MS, this.wallets.length * 5_000)) {
    if (!this.running) return;
    this.poller = setTimeout(() => void this.poll(), delay);
  }

  private async poll() {
    if (this.polling) return;
    this.polling = true;
    try {
      for (const w of this.wallets) {
        if (!this.running) break;
        try {
          await this.checkWallet(w);
        } catch (err) {
          this.log.warn(`pump feed: wallet ${w.name} unavailable`, errorText(err));
        }
      }
    } finally {
      this.polling = false;
      this.schedulePoll();
    }
  }

  private async checkWallet(w: TrackedWallet) {
    const answers = await Promise.all(
      TOKEN_PROGRAMS.map((programId) =>
        this.http.json(RPC, {
          source: 'wallets',
          ttl: 0,
          timeoutMs: 20_000,
          retries: 0,
          init: {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              jsonrpc: '2.0', id: 1, method: 'getTokenAccountsByOwner',
              params: [w.address, { programId }, { encoding: 'jsonParsed', commitment: 'confirmed' }],
            }),
          },
        }),
      ),
    );
    if (answers.some((a) => obj(a).error)) throw new Error(String(obj(obj(answers.find((a) => obj(a).error)).error).message ?? 'RPC error'));
    const now = parseBalances(answers);
    const before = this.snapshots.get(w.address);
    this.snapshots.set(w.address, now);
    if (!before) return;
    const at = Date.now();
    for (const d of diffBalances(before, now)) {
      this.status = { ...this.status, smartTrades: this.status.smartTrades + 1, lastEventAt: at };
      // The dollar value is filled in from the market price when the coin is analysed.
      this.events.trade(d.mint, { name: w.name, wallet: w.address, side: d.side, tokens: d.tokens, usd: null, at });
    }
  }
}
