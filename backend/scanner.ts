import type { Analysis, ScannerStatus, Settings, TokenMarket } from '../shared/types';
import type { Analyzer } from './analyzer';
import type { AiAnalyst } from './ai/analyst';
import type { Database } from './db';
import { interest, rejectReason } from './engine/filter';
import { errorText, type Logger } from './log';
import type { NewsService } from './news/news';
import type { PaperTrading } from './paper';
import type { DiscoverySource, MarketProvider } from './providers/types';
import { isPumpFunMint } from './pump/feed';

/**
 * Established memecoins that are always considered next to newly discovered ones.
 * Only addresses: every figure shown for them is fetched live.
 */
export const ESTABLISHED = [
  'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', // BONK
  'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm', // WIF
  '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr', // POPCAT
  '2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv', // PENGU
  '9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump', // FARTCOIN
  '6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN', // TRUMP
  'MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP5', // MEW
  '2qEHjDLDLbuBgRYvsxhc5D6uDWAivNFZGan56P1tpump', // PNUT
  '63LfDmNb3MQ8mw9MtZ2To9bEA2M71kZUUGq5tiJxcqj9', // GIGA
  'ED5nyyWEzpPPiWimP8vYm7sD7TD3LAt3Q3gRTWHzPJBY', // MOODENG
];

const MIN = 60_000;
/** Deep analyses per scan. Bounded by the free GeckoTerminal quota. */
const MAX_PER_SCAN = 4;
/** AI requests per scan. Everything else is explained by the built-in engine. */
const MAX_AI_PER_SCAN = 2;
const PRICE_TICK = 20_000;
/** Live pump.fun events: at most one quick analysis this often, so the free quotas last. */
const FAST_GAP = 20_000;
const FAST_TICK = 5_000;
/** A coin is looked at again by a live event only after this long. */
const FAST_REPEAT = 4 * MIN;
/** Cheap gate before a live event costs a full analysis. */
const FAST_MIN_LIQUIDITY = 10_000;

interface Deps {
  db: Database;
  log: Logger;
  market: MarketProvider;
  discovery: DiscoverySource[];
  analyzer: Analyzer;
  ai: AiAnalyst;
  news: NewsService;
  paper: PaperTrading;
  settings: () => Settings;
  /** Addresses currently on screen, most important first. */
  shown: () => Analysis[];
  watchlist: () => string[];
  onStatus: (s: ScannerStatus) => void;
  onData: () => void;
  onPrices: (m: Map<string, TokenMarket>) => void;
  /** Only pump.fun coins are discovered and ranked. */
  pumpOnly?: () => boolean;
}

export class Scanner {
  status: ScannerStatus;
  private timer: NodeJS.Timeout | null = null;
  private ticker: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private stopped = false;
  private fast = new Map<string, { due: number; since: number }>();
  private fastDone = new Map<string, number>();
  private fastTimer: NodeJS.Timeout | null = null;
  private fastBusy = false;
  private fastLast = 0;

  constructor(private d: Deps) {
    this.status = {
      state: 'starting', step: null, nextScanAt: null, lastError: null, scansTotal: d.db.scanCount(),
      lastScanAt: d.db.getState<number>('scanner.lastScanAt'),
      lastResult: d.db.getState<ScannerStatus['lastResult']>('scanner.lastResult'),
    };
  }

  private set(patch: Partial<ScannerStatus>) {
    this.status = { ...this.status, ...patch };
    if (!this.stopped) this.d.onStatus(this.status);
  }

  start() {
    this.ticker = setInterval(() => void this.tickPrices(), PRICE_TICK);
    this.fastTimer = setInterval(() => void this.drainFast(), FAST_TICK);
    this.applySettings(true);
  }

  /** Called at launch and whenever the interval or the on/off switch changes. */
  applySettings(first = false) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.d.settings().scannerEnabled) {
      this.set({ state: this.running ? 'scanning' : 'paused', nextScanAt: null });
      return;
    }
    if (!this.running) this.schedule(first ? 0 : undefined);
  }

  private schedule(delay = this.d.settings().scanIntervalSec * 1000) {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.set({ state: this.status.lastError ? 'error' : 'idle', step: null, nextScanAt: Date.now() + delay });
    this.timer = setTimeout(() => void this.runNow(), delay);
  }

  /** Never runs twice at once: a second caller joins the scan already in progress. */
  runNow(): Promise<void> {
    this.running ??= this.scan().finally(() => {
      this.running = null;
      if (this.stopped) return;
      if (this.d.settings().scannerEnabled) this.schedule();
      else this.set({ state: 'paused', step: null, nextScanAt: null });
    });
    return this.running;
  }

  async stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.ticker) clearInterval(this.ticker);
    if (this.fastTimer) clearInterval(this.fastTimer);
    // Give a running scan a moment to finish its current database write.
    if (this.running) await Promise.race([this.running, new Promise((r) => setTimeout(r, 1500))]);
  }

  private async scan() {
    const { db, log, market, analyzer, news, paper, ai } = this.d;
    const settings = this.d.settings();
    const startedAt = Date.now();
    let discovered = 0;
    let qualified = 0;
    let analyzed = 0;
    let error: string | null = null;
    if (this.timer) clearTimeout(this.timer);
    this.set({ state: 'scanning', step: 'Discovering tokens', nextScanAt: null });

    try {
      // News is useful but never holds up or fails a scan.
      const newsJob = news.refresh().then(() => this.d.onData()).catch((e) => log.warn('news refresh failed', errorText(e)));
      if (news.updatedAt === null) await Promise.race([newsJob, new Promise((r) => setTimeout(r, 6000))]);

      const found = await Promise.allSettled(this.d.discovery.map((s) => s.discover()));
      const pumpOnly = this.d.pumpOnly?.() ?? false;
      const addresses = new Set(pumpOnly ? ESTABLISHED.filter(isPumpFunMint) : ESTABLISHED);
      for (const r of found) if (r.status === 'fulfilled') r.value.forEach((a) => (!pumpOnly || isPumpFunMint(a)) && addresses.add(a));
      const watch = this.d.watchlist();
      const held = paper.openAddresses();
      discovered = addresses.size;

      this.set({ step: 'Checking liquidity and volume' });
      const markets = await market.getTokens([...new Set([...addresses, ...watch, ...held])]);
      if (!markets.size) throw new Error('No market data was returned');
      paper.updatePrices(markets);
      this.d.onPrices(markets);

      const candidates = [...addresses]
        .map((a) => markets.get(a))
        .filter((m): m is TokenMarket => m !== undefined && rejectReason(m, settings, startedAt) === null)
        .sort((a, b) => interest(b) - interest(a));
      qualified = candidates.length;

      const queue = this.plan(candidates, markets, held, watch, startedAt);
      let aiLeft = ai.isConfigured(settings) ? MAX_AI_PER_SCAN : 0;
      this.set({ step: queue.length ? `Analyzing ${queue.length} tokens` : null });

      let next = 0;
      const worker = async () => {
        while (next < queue.length && !this.stopped) {
          const job = queue[next++]!;
          const useAi = aiLeft > 0;
          if (useAi) aiLeft--;
          try {
            await analyzer.analyze(job.address, { origin: job.origin, useAi, settings });
            analyzed++;
            if (!this.stopped) this.d.onData();
          } catch (err) {
            log.warn(`analysis failed for ${job.address}`, errorText(err));
          }
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      if (queue.length && !analyzed && !this.stopped) throw new Error('None of the selected tokens could be analyzed');
    } catch (err) {
      error = errorText(err);
      log.error('scan failed', error);
    }

    if (this.stopped) return;
    const result = { discovered, qualified, analyzed, durationMs: Date.now() - startedAt };
    db.recordScan({ startedAt, ...result, error });
    if (!error) {
      db.setState('scanner.lastScanAt', Date.now());
      db.setState('scanner.lastResult', result);
    }
    log.info('scan finished', { ...result, error });
    this.status = {
      ...this.status, step: null, lastError: error, scansTotal: this.status.scansTotal + 1,
      ...(error ? {} : { lastScanAt: Date.now(), lastResult: result }),
    };
    if (this.status.scansTotal % 60 === 1) db.prune();
    this.d.onData();
  }

  /** Who gets one of the few deep analyses: open positions, what is on screen, the watchlist, then new finds. */
  private plan(candidates: TokenMarket[], markets: Map<string, TokenMarket>, held: string[], watch: string[], now: number) {
    const queue = new Map<string, Analysis['origin']>();
    const olderThan = (address: string, ms: number) => now - (this.d.db.latestAnalysis(address)?.createdAt ?? 0) > ms;
    const add = (address: string, origin: Analysis['origin']) => {
      if (queue.size < MAX_PER_SCAN && !queue.has(address)) queue.set(address, origin);
    };

    for (const a of held) if (olderThan(a, 3 * MIN)) add(a, 'position');
    const shown = this.d.shown();
    for (const a of shown) {
      const live = markets.get(a.address)?.priceUsd ?? null;
      if (a.invalidationPrice !== null && live !== null && live < a.invalidationPrice) add(a.address, a.origin);
    }
    for (const a of shown) if (a.recommendation === 'BUY' && olderThan(a.address, 5 * MIN)) add(a.address, a.origin);
    if (shown[0] && olderThan(shown[0].address, 5 * MIN)) add(shown[0].address, shown[0].origin);

    // Keep at least two places for new finds even with a long watchlist.
    const fresh = candidates.filter((m) => olderThan(m.address, 20 * MIN));
    for (const m of fresh.slice(0, 2)) add(m.address, 'scanner');
    for (const a of watch) if (olderThan(a, 10 * MIN)) add(a, 'watchlist');
    for (const m of fresh) add(m.address, 'scanner');
    return [...queue].map(([address, origin]) => ({ address, origin }));
  }

  /**
   * A live pump.fun event (graduation, tracked wallet trade) asks for a quick look at one coin,
   * between scans and even with scanning switched off. Tracked-wallet trades come first.
   */
  fastTrack(address: string, delayMs: number) {
    if (this.stopped || !isPumpFunMint(address)) return;
    const now = Date.now();
    if (now - (this.fastDone.get(address) ?? 0) < FAST_REPEAT && delayMs > 0) return;
    const due = now + delayMs;
    const old = this.fast.get(address);
    this.fast.set(address, { due: old ? Math.min(old.due, due) : due, since: old?.since ?? now });
    // Keep the queue short: the oldest graduations are dropped first.
    if (this.fast.size > 40) {
      const oldest = [...this.fast].sort(([, a], [, b]) => b.due - a.due)[0]!;
      this.fast.delete(oldest[0]);
    }
  }

  private async drainFast() {
    const now = Date.now();
    if (this.stopped || this.fastBusy || now - this.fastLast < FAST_GAP) return;
    const next = [...this.fast].filter(([, j]) => j.due <= now).sort(([, a], [, b]) => a.due - b.due)[0];
    if (!next) return;
    const [address, job] = next;
    this.fast.delete(address);
    this.fastBusy = true;
    this.fastLast = now;
    try {
      const m = await this.d.market.getToken(address);
      if (!m) {
        // Not listed yet. Try again for up to ten minutes after the event.
        if (now - job.since < 10 * MIN) this.fast.set(address, { due: now + MIN, since: job.since });
        return;
      }
      this.d.onPrices(new Map([[address, m]]));
      const trades = m.txns.h1 ? m.txns.h1.buys + m.txns.h1.sells : 0;
      if ((m.liquidityUsd ?? 0) < FAST_MIN_LIQUIDITY || trades < 20) {
        this.d.log.info('live pump.fun coin skipped by the quick gate', { address, liquidity: m.liquidityUsd, trades });
        return;
      }
      this.fastDone.set(address, now);
      if (this.fastDone.size > 500) this.fastDone.delete(this.fastDone.keys().next().value as string);
      await this.d.analyzer.analyze(address, { origin: 'scanner', useAi: false, settings: this.d.settings() });
      if (!this.stopped) this.d.onData();
    } catch (err) {
      this.d.log.warn('live analysis failed for ' + address, errorText(err));
    } finally {
      this.fastBusy = false;
    }
  }

  /** One light request that keeps visible prices current between scans. */
  private async tickPrices() {
    // Prices only, no analysis: these keep running in manual mode too.
    if (this.stopped) return;
    const addresses = [...new Set([...this.d.shown().map((a) => a.address), ...this.d.paper.openAddresses(), ...this.d.watchlist()])].slice(0, 60);
    if (!addresses.length) return;
    try {
      const markets = await this.d.market.getTokens(addresses);
      if (this.stopped) return;
      this.d.paper.updatePrices(markets);
      this.d.onPrices(markets);
      this.d.onData();
    } catch (err) {
      this.d.log.warn('price refresh failed', errorText(err));
    }
  }
}
