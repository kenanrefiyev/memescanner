import { join } from 'node:path';
import { TIMEFRAME_SEC } from '../shared/ta';
import type { Analysis, ChartTimeframe, OpportunityAlert, Dashboard, LiveChart, SecretId, Settings, TokenMarket, WatchlistItem } from '../shared/types';
import type { BackendChannel, EventMap, EventName, RequestMap, ResponseMap } from '../shared/ipc';
import { parseTokenInput } from './address';
import { AiAnalyst } from './ai/analyst';
import { explainChart } from './ai/chartAnalyst';
import { createProviders } from './ai/providers';
import { Analyzer } from './analyzer';
import { Database } from './db';
import { chartSignal } from './engine/chartSignal';
import { rankTraders } from './engine/traders';
import { HttpClient, type FetchFn } from './http';
import type { Logger } from './log';
import { NewsService } from './news/news';
import { SentimentService } from './news/sentiment';
import { PaperTrading } from './paper';
import { DexScreener } from './providers/dexscreener';
import { GeckoTerminal } from './providers/geckoterminal';
import { RugCheck, SecurityService, SolanaRpc, Solscan } from './providers/security';
import { TraderService } from './providers/traders';
import { Scanner } from './scanner';
import { isPumpFunMint, PumpFeed, type SocketFactory } from './pump/feed';
import { PumpSignals } from './pump/signals';
import { PositionsService } from './positions/board';

const HOUR = 3_600_000;
const MAX_WATCHLIST = 50;

type Handlers = { [C in BackendChannel]: (payload: RequestMap[C]) => Promise<ResponseMap[C]> | ResponseMap[C] };

/** Wires the modules together and answers requests from the UI. */
export class BackendService {
  readonly db: Database;
  readonly scanner: Scanner;
  readonly analyzer: Analyzer;
  private settings: Settings;
  private secrets: Partial<Record<SecretId, string>> = {};
  private live = new Map<string, TokenMarket>();
  private http: HttpClient;
  private market: DexScreener;
  private news: NewsService;
  private paper: PaperTrading;
  private traders: TraderService;
  private ai: AiAnalyst;
  private gecko: GeckoTerminal;
  private emitTimer: NodeJS.Timeout | null = null;
  private signals: PumpSignals;
  private feed: PumpFeed;
  private saveTimer: NodeJS.Timeout | null = null;
  /** Coins already announced, so each one notifies once per six hours. */
  private alerted = new Map<string, number>();
  private positions: PositionsService;

  constructor(
    private opts: {
      dataDir: string;
      fetch: FetchFn;
      log: Logger;
      emit: <E extends EventName>(event: E, data: EventMap[E]) => void;
      onSettings?: (s: Settings) => void;
      /** Tests replace the websocket. Null disables the live pump.fun feed. */
      socket?: SocketFactory | null;
    },
  ) {
    const { log } = opts;
    this.db = new Database(opts.dataDir === ':memory:' ? ':memory:' : join(opts.dataDir, 'memescanner.db'));
    this.settings = this.db.getSettings();
    const http = (this.http = new HttpClient(opts.fetch, log));
    const gecko = (this.gecko = new GeckoTerminal(http));
    this.market = new DexScreener(http);
    this.news = new NewsService(http, this.db, log, () => this.secrets.cryptopanic);
    this.paper = new PaperTrading(this.db);
    this.traders = new TraderService(http, () => this.secrets.birdeye, log);
    this.ai = new AiAnalyst(createProviders(http), this.db, log, (id) => this.secrets[id]);
    this.signals = new PumpSignals(this.db);
    this.analyzer = new Analyzer({
      market: this.market, candles: gecko, news: this.news, ai: this.ai, paper: this.paper, db: this.db, log,
      security: new SecurityService([new RugCheck(http), new SolanaRpc(http), new Solscan(http, () => this.secrets.solscan)], gecko, log),
      sentiment: new SentimentService(http),
      pump: { dex: this.market, signals: this.signals },
    });
    this.scanner = new Scanner({
      db: this.db, log, market: this.market,
      discovery: [this.market, gecko, { id: 'pump-signals', discover: async () => this.signals.recent(Date.now() - 6 * HOUR) }],
      pumpOnly: () => this.settings.pumpOnly,
      analyzer: this.analyzer, ai: this.ai, news: this.news, paper: this.paper,
      settings: () => this.settings,
      shown: () => this.ranked(),
      watchlist: () => this.watchRows().map((w) => w.address),
      onStatus: (s) => opts.emit('scanner:status', s),
      onData: () => this.changed(),
      onPrices: (m) => {
        for (const [a, v] of m) this.live.set(a, v);
        this.positions?.absorb(m);
      },
    });
    this.positions = new PositionsService({ http, db: this.db, log, market: this.market, paper: this.paper, emit: (b) => opts.emit('positions:changed', b) });
    this.feed = new PumpFeed(http, log, {
      graduated: (mint, at) => {
        this.signals.graduated(mint, at);
        // DEX Screener needs a minute or two to list the new PumpSwap pool.
        this.scanner.fastTrack(mint, 90_000);
      },
      trade: (mint, t) => {
        this.signals.trade(mint, t);
        this.scanner.fastTrack(mint, 0);
      },
    }, opts.socket);
  }

  getSettings() {
    return this.settings;
  }

  setSecrets(secrets: Partial<Record<SecretId, string>>) {
    this.secrets = { ...secrets };
    this.ai.resetCoolDown();
  }

  start() {
    this.db.prune();
    this.scanner.start();
    this.applyFeed();
    this.positions.start(this.settings.myWallet);
    this.saveTimer = setInterval(() => this.signals.save(), 60_000);
  }

  private applyFeed() {
    this.feed.setWallets(this.settings.trackedWallets);
    if (this.settings.pumpLive) this.feed.start(this.settings.trackedWallets);
    else this.feed.stop();
  }

  async stop() {
    if (this.emitTimer) clearTimeout(this.emitTimer);
    this.emitTimer = null;
    this.feed.stop();
    this.positions.stop();
    if (this.saveTimer) clearInterval(this.saveTimer);
    this.signals.save();
    await this.scanner.stop();
    if (this.emitTimer) clearTimeout(this.emitTimer);
    this.db.close();
  }

  /** Several analyses finish close together; the UI needs one update, not five. */
  private changed() {
    this.emitTimer ??= setTimeout(() => {
      this.emitTimer = null;
      this.opts.emit('dashboard:changed', this.dashboard());
    }, 250);
  }

  /** The analysis keeps its own snapshot; only the displayed price and links follow the market. */
  private withLivePrice(a: Analysis): Analysis {
    const m = this.live.get(a.address);
    if (!m || m.fetchedAt <= a.market.fetchedAt || m.priceUsd === null) return a;
    return { ...a, market: { ...a.market, priceUsd: m.priceUsd, priceChange: m.priceChange, links: m.links, fetchedAt: m.fetchedAt } };
  }

  /** Last hour's analyses, the most actionable first. */
  private ranked(): Analysis[] {
    const order = { SELL: 0, BUY: 1, HOLD: 2, AVOID: 3 } as const;
    const held = new Set(this.paper.openAddresses());
    return this.db
      .recentAnalyses(Date.now() - HOUR)
      // A SELL only makes sense while the simulated position still exists.
      .filter((a) => a.recommendation !== 'SELL' || held.has(a.address))
      .sort((a, b) => order[a.recommendation] - order[b.recommendation] || b.score - a.score || b.id - a.id)
      .slice(0, 12)
      .map((a) => this.withLivePrice(a));
  }

  /**
   * pump.fun coins with at least one reason to be here and no failed safety check, the most
   * actionable first. With pumpOnly off, the old list of everything that is not a SELL.
   */
  private opportunities(ranked: Analysis[]): Analysis[] {
    if (!this.settings.pumpOnly) return ranked.filter((a) => a.recommendation !== 'SELL');
    const order = { ready: 0, watch: 1, skip: 2 } as const;
    const signalAt = (a: Analysis) => Math.max(0, ...(a.pump?.triggers ?? []).map((t) => t.at ?? 0));
    return this.db
      .recentAnalyses(Date.now() - 3 * HOUR)
      .filter((a) => isPumpFunMint(a.address) && a.pump && a.pump.triggers.length > 0 && a.pump.verdict !== 'skip' && a.recommendation !== 'AVOID')
      .sort((a, b) => order[a.pump!.verdict] - order[b.pump!.verdict] || b.pump!.triggers.length - a.pump!.triggers.length || signalAt(b) - signalAt(a) || b.score - a.score)
      .slice(0, 12)
      .map((a) => this.withLivePrice(a));
  }

  /** One desktop notification per coin when it first makes the list. */
  private announce(list: Analysis[]) {
    const now = Date.now();
    for (const [k, at] of this.alerted) if (now - at > 6 * HOUR) this.alerted.delete(k);
    for (const a of list) {
      if (!a.pump || this.alerted.has(a.address)) continue;
      this.alerted.set(a.address, now);
      // Coins that were already on the list when the app started are not news.
      if (now - a.createdAt > 10 * 60_000) continue;
      const alert: OpportunityAlert = { address: a.address, symbol: a.market.symbol, name: a.market.name, headline: a.pump.plain[0] ?? a.pump.headline, verdict: a.pump.verdict };
      this.opts.emit('opportunity:alert', alert);
    }
  }

  private dashboard(): Dashboard {
    const ranked = this.ranked();
    const main = ranked[0] ?? null;
    const opportunities = this.opportunities(ranked);
    if (this.settings.pumpOnly) this.announce(opportunities);
    return {
      main,
      pumpFeed: this.feed.status,
      opportunities,
      news: this.news.relevant(main?.market ?? null, 12),
      newsUpdatedAt: this.news.updatedAt,
      scanner: this.scanner.status,
      sources: this.http.sourceHealth(),
      portfolio: this.paper.portfolio(),
    };
  }

  private watchRows() {
    return this.db.sql
      .prepare('SELECT address, symbol, name, logo_url AS logoUrl, added_at AS addedAt FROM watchlist ORDER BY added_at DESC')
      .all() as unknown as Omit<WatchlistItem, 'analysis'>[];
  }

  private watchlist(): WatchlistItem[] {
    return this.watchRows().map((w) => {
      const a = this.db.latestAnalysis(w.address);
      return { ...w, analysis: a && this.withLivePrice(a) };
    });
  }

  private async analyzeInput(input: string, origin: Analysis['origin']): Promise<Analysis> {
    const address = await this.market.resolve(parseTokenInput(input));
    if (this.news.updatedAt === null) await Promise.race([this.news.refresh().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
    const analysis = await this.http.interactive(() => this.analyzer.analyze(address, { origin, useAi: true, settings: this.settings }));
    this.changed();
    return analysis;
  }

  private async freshMarket(address: string): Promise<TokenMarket> {
    const m = await this.market.getToken(address);
    if (!m) throw new Error('No live market was found for this token.');
    this.live.set(address, m);
    return m;
  }

  /** Candles plus the live price folded into the still forming candle, and the chart's own reading. */
  private async liveChart(address: string, timeframe: ChartTimeframe): Promise<LiveChart> {
    return this.http.interactive(async () => {
      const market = await this.freshMarket(address);
      const candles = (await this.gecko.getChartCandles(market, timeframe).catch((err: unknown) => {
        if (err instanceof Error && /404/.test(err.message)) return [];
        throw err;
      })).map((c) => ({ ...c }));
      const now = Date.now();
      const last = candles.at(-1);
      const p = market.priceUsd;
      if (last && p !== null && p > 0 && now / 1000 < last.time + TIMEFRAME_SEC[timeframe]) {
        last.close = p;
        last.high = Math.max(last.high, p);
        last.low = Math.min(last.low, p);
      }
      const a = this.db.latestAnalysis(address);
      const engine = a && { recommendation: a.recommendation, risk: a.risk, createdAt: a.createdAt };
      return {
        address, timeframe, market, candles, engine, fetchedAt: now,
        signal: chartSignal({ candles, timeframe, price: p, engine, now }),
      };
    });
  }

  private handlers: Handlers = {
    'dashboard:get': () => this.dashboard(),
    'token:analyze': ({ input }) => this.analyzeInput(input, 'manual'),
    // Only loaded for the token on screen, so scans never spend quota on it.
    'token:traders': async ({ address }) => {
      const report = await this.http.interactive(async () => this.traders.get(await this.freshMarket(address)));
      const ranked = rankTraders(report.stats, this.db.latestAnalysis(address)?.recommendation ?? null);
      return { address, source: report.source, scope: report.scope, ...ranked };
    },
    'token:history': ({ address }) => this.db.history(address),
    'chart:live': ({ address, timeframe }) => this.liveChart(address, timeframe),
    'chart:tick': async ({ address }) => {
      const m = await this.http.interactive(() => this.freshMarket(address));
      return { priceUsd: m.priceUsd, fetchedAt: m.fetchedAt };
    },
    'chart:explain': async ({ address, timeframe }) => {
      const live = await this.liveChart(address, timeframe);
      if (!live.signal) throw new Error('There are no candles for this token on this timeframe yet.');
      return explainChart(this.ai, this.settings, live.market, live.candles, live.signal);
    },
    'news:list': async () => {
      await this.news.refresh();
      return this.news.all().slice(0, 100);
    },
    'watchlist:list': () => this.watchlist(),
    'watchlist:add': async ({ input }) => {
      if (this.watchRows().length >= MAX_WATCHLIST) throw new Error(`The watchlist is limited to ${MAX_WATCHLIST} tokens.`);
      const address = await this.market.resolve(parseTokenInput(input));
      const m = await this.freshMarket(address);
      this.db.sql
        .prepare('INSERT OR IGNORE INTO watchlist(address, symbol, name, logo_url, added_at) VALUES(?,?,?,?,?)')
        .run(address, m.symbol, m.name, m.logoUrl, Date.now());
      if (!this.db.latestAnalysis(address)) {
        void this.analyzer.analyze(address, { origin: 'watchlist', useAi: false, settings: this.settings })
          .then(() => this.changed())
          .catch((e) => this.opts.log.warn('watchlist analysis failed', e));
      }
      return this.watchlist();
    },
    'watchlist:remove': ({ address }) => {
      this.db.sql.prepare('DELETE FROM watchlist WHERE address = ?').run(address);
      return this.watchlist();
    },
    'paper:get': () => this.paper.portfolio(),
    'paper:buy': async ({ address, usd }) => {
      const m = await this.freshMarket(address);
      const last = this.db.latestAnalysis(address);
      const level = last?.invalidationPrice ?? null;
      // A level above the current price has already failed and cannot protect a new position.
      this.paper.buy(m, usd, level !== null && m.priceUsd !== null && level < m.priceUsd ? level : null);
      this.changed();
      this.positions.push();
      return this.paper.portfolio();
    },
    'paper:sell': async ({ positionId, percent }) => {
      const address = this.paper.positionAddress(positionId);
      if (!address) throw new Error('This position is no longer open.');
      this.paper.sell(positionId, percent, await this.freshMarket(address));
      this.changed();
      this.positions.push();
      return this.paper.portfolio();
    },
    'paper:reset': () => {
      this.paper.reset();
      this.changed();
      this.positions.push();
      return this.paper.portfolio();
    },
    'settings:get': () => this.settings,
    'settings:update': (patch) => {
      const before = this.settings;
      this.db.saveSettings(patch);
      this.settings = this.db.getSettings();
      if (patch.aiProvider || patch.aiModels) this.ai.resetCoolDown();
      if (before.scanIntervalSec !== this.settings.scanIntervalSec || before.scannerEnabled !== this.settings.scannerEnabled) this.scanner.applySettings();
      if (patch.pumpLive !== undefined || patch.trackedWallets) this.applyFeed();
      if (patch.myWallet !== undefined) this.positions.wallet.setAddress(this.settings.myWallet);
      if (patch.pumpOnly !== undefined || patch.pumpMinHolders !== undefined) this.changed();
      this.opts.onSettings?.(this.settings);
      return this.settings;
    },
    'scanner:run': () => {
      void this.scanner.runNow();
      return null;
    },
    'ai:models': ({ provider }) => this.ai.listModels(provider),
    'positions:get': () => this.positions.board(),
  };

  async handle<C extends BackendChannel>(channel: C, payload: RequestMap[C]): Promise<ResponseMap[C]> {
    return this.handlers[channel](payload);
  }
}
