import { AsyncLocalStorage } from 'node:async_hooks';
import type { SourceHealth } from '../shared/types';
import { errorText, type Logger } from './log';

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export class HttpError extends Error {
  constructor(readonly status: number, message: string, readonly retryAfterMs: number | null = null) {
    super(message);
  }
}

interface SourceConfig {
  label: string;
  perMinute: number;
  /** Extra requests per minute kept free for things the user is actively waiting for. */
  reserve?: number;
  /** Wait out a rate limit instead of failing. For sources an analysis cannot do without. */
  patient?: boolean;
}

/** Deliberately below the published limits so normal use never reaches them. */
export const SOURCES = {
  dexscreener: { label: 'DEX Screener', perMinute: 50 },
  geckoterminal: { label: 'GeckoTerminal', perMinute: 6, reserve: 2, patient: true },
  rugcheck: { label: 'RugCheck', perMinute: 20 },
  solana: { label: 'Solana RPC', perMinute: 20 },
  wallets: { label: 'Tracked wallets (Solana RPC)', perMinute: 30 },
  mywallet: { label: 'Your wallet (Solana RPC)', perMinute: 60, patient: true },
  coingecko: { label: 'CoinGecko', perMinute: 5 },
  feargreed: { label: 'Fear & Greed Index', perMinute: 5 },
  news: { label: 'News feeds', perMinute: 40 },
  cryptopanic: { label: 'CryptoPanic', perMinute: 5 },
  solscan: { label: 'Solscan', perMinute: 20 },
  birdeye: { label: 'Birdeye', perMinute: 30 },
  gemini: { label: 'Google Gemini', perMinute: 8 },
  groq: { label: 'Groq', perMinute: 8 },
  openrouter: { label: 'OpenRouter', perMinute: 8 },
  deepseek: { label: 'DeepSeek', perMinute: 8 },
} satisfies Record<string, SourceConfig>;
export type SourceId = keyof typeof SOURCES;

interface RequestOptions {
  source: SourceId;
  /** Cache lifetime in ms. 0 disables caching. */
  ttl?: number;
  timeoutMs?: number;
  retries?: number;
  init?: RequestInit;
  /** Statuses that are a normal "not found" answer rather than an outage. */
  expected?: number[];
}

const MAX_BODY = 8_000_000;
const MAX_PATIENCE = 45_000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class HttpClient {
  private cache = new Map<string, { at: number; ttl: number; value: string }>();
  private inflight = new Map<string, Promise<string>>();
  private slots = new Map<SourceId, number[]>();
  private blockedUntil = new Map<SourceId, number>();
  private health = new Map<SourceId, SourceHealth>();
  private foreground = new AsyncLocalStorage<boolean>();

  constructor(private fetchFn: FetchFn, private log: Logger) {}

  /** Requests made inside `fn` may use the reserved part of each quota. */
  interactive<T>(fn: () => Promise<T>): Promise<T> {
    return this.foreground.run(true, fn);
  }

  sourceHealth(): SourceHealth[] {
    return [...this.health.values()];
  }

  async json(url: string, opts: RequestOptions): Promise<unknown> {
    const body = await this.text(url, opts);
    try {
      return JSON.parse(body);
    } catch {
      throw new Error(`${SOURCES[opts.source].label} returned an unreadable response`);
    }
  }

  async text(url: string, opts: RequestOptions): Promise<string> {
    const ttl = opts.ttl ?? 0;
    const key = `${opts.init?.method ?? 'GET'} ${url} ${typeof opts.init?.body === 'string' ? opts.init.body : ''}`;
    const hit = this.cache.get(key);
    if (ttl > 0 && hit && Date.now() - hit.at < hit.ttl) return hit.value;
    const running = this.inflight.get(key);
    if (running) return running;

    const task = this.run(url, opts)
      .then((value) => {
        if (ttl > 0) this.remember(key, value, ttl);
        return value;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, task);
    return task;
  }

  private remember(key: string, value: string, ttl: number) {
    this.cache.delete(key);
    this.cache.set(key, { at: Date.now(), ttl, value });
    if (this.cache.size > 400) {
      const now = Date.now();
      for (const [k, v] of this.cache) if (now - v.at > v.ttl) this.cache.delete(k);
      while (this.cache.size > 400) this.cache.delete(this.cache.keys().next().value as string);
    }
  }

  private async run(url: string, opts: RequestOptions): Promise<string> {
    const { source } = opts;
    const retries = opts.retries ?? 1;
    for (let attempt = 0; ; attempt++) {
      await this.takeSlot(source);
      try {
        const body = await this.once(url, opts);
        this.mark(source, null);
        return body;
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 0;
        if (opts.expected?.includes(status)) {
          this.mark(source, null);
          throw err;
        }
        if (status === 429) {
          const wait = Math.min((err as HttpError).retryAfterMs ?? 30_000, 120_000);
          this.blockedUntil.set(source, Date.now() + wait);
        }
        const { patient }: SourceConfig = SOURCES[source];
        const retryable = status === 0 || status >= 500 || (status === 429 && patient);
        if (!retryable || attempt >= retries) {
          this.mark(source, errorText(err));
          this.log.warn(`${source} request failed`, { url: url.split('?')[0], error: errorText(err) });
          throw err;
        }
        await sleep(600 * 2 ** attempt);
      }
    }
  }

  private async once(url: string, opts: RequestOptions): Promise<string> {
    const label = SOURCES[opts.source].label;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 12_000);
    try {
      const res = await this.fetchFn(url, {
        ...opts.init,
        signal: ctrl.signal,
        // The Solana RPC refuses Electron's default browser-like agent.
        headers: { accept: 'application/json, text/xml, */*', 'user-agent': 'MemeScanner/1.0', ...(opts.init?.headers as Record<string, string>) },
      });
      const body = await res.text();
      if (!res.ok) {
        const ra = Number(res.headers.get('retry-after'));
        const message = res.status === 429 ? `${label} rate limit reached` : `${label} answered ${res.status}`;
        throw new HttpError(res.status, message, Number.isFinite(ra) && ra > 0 ? ra * 1000 : null);
      }
      if (body.length > MAX_BODY) throw new Error(`${label} response is too large`);
      return body;
    } catch (err) {
      if (ctrl.signal.aborted) throw new Error(`${label} timed out`);
      if (err instanceof HttpError) throw err;
      throw new Error(`${label} is unreachable (${errorText(err)})`);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Sliding one-minute window. Fails fast while a provider has told us to back off. */
  private async takeSlot(source: SourceId): Promise<void> {
    for (;;) {
      const now = Date.now();
      const blocked = this.blockedUntil.get(source) ?? 0;
      const { perMinute, reserve = 0, patient }: SourceConfig = SOURCES[source];
      if (blocked > now) {
        if (!patient || blocked - now > MAX_PATIENCE) throw new HttpError(429, `${SOURCES[source].label} rate limit reached`, blocked - now);
        await sleep(blocked - now);
        continue;
      }
      const used = (this.slots.get(source) ?? []).filter((t) => now - t < 60_000);
      if (used.length < perMinute + (this.foreground.getStore() ? reserve : 0)) {
        used.push(now);
        this.slots.set(source, used);
        return;
      }
      this.slots.set(source, used);
      await sleep(Math.max(60_000 - (now - used[0]!), 50));
    }
  }

  private mark(id: SourceId, error: string | null) {
    const prev = this.health.get(id);
    this.health.set(id, {
      id,
      label: SOURCES[id].label,
      ok: error === null,
      lastOkAt: error === null ? Date.now() : prev?.lastOkAt ?? null,
      lastError: error,
    });
  }
}
