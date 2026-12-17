import type { Analysis, Candle, PumpReport, Settings, TokenMarket } from '../shared/types';
import type { AiAnalyst } from './ai/analyst';
import type { Database } from './db';
import { decide, levels } from './engine/decide';
import { computeTechnicals } from './engine/indicators';
import { describe, shortReason } from './engine/narrative';
import { errorText, type Logger } from './log';
import { newsForToken, type NewsService } from './news/news';
import type { SentimentService } from './news/sentiment';
import type { PaperTrading } from './paper';
import { isPumpFunMint } from './pump/feed';
import { buildPumpReport } from './pump/report';
import type { PumpSignals } from './pump/signals';
import type { DexScreener } from './providers/dexscreener';
import type { SecurityService } from './providers/security';
import type { CandleProvider, MarketProvider } from './providers/types';

const TWO_DAYS = 2 * 86_400_000;
const CANDLE_FALLBACK_MS = 3_600_000;

export interface AnalyzeOptions {
  origin: Analysis['origin'];
  useAi: boolean;
  settings: Settings;
}

/** Turns one contract address into one saved recommendation. */
export class Analyzer {
  private lastCandles = new Map<string, { at: number; candles: Candle[] }>();

  constructor(
    private deps: {
      market: MarketProvider;
      candles: CandleProvider;
      security: SecurityService;
      sentiment: SentimentService;
      news: NewsService;
      ai: AiAnalyst;
      paper: PaperTrading;
      db: Database;
      log: Logger;
      /** Extra lookups for pump.fun coins. */
      pump?: { dex: DexScreener; signals: PumpSignals };
    },
  ) {}

  async analyze(address: string, opts: AnalyzeOptions): Promise<Analysis> {
    const { market: provider, security, sentiment, news, ai, paper, db } = this.deps;
    const market = await provider.getToken(address);
    if (!market) throw new Error('No SOL, USDC or USDT pool was found for this token on Solana.');

    const allNews = news.all();
    const timeframe = market.pairCreatedAt && Date.now() - market.pairCreatedAt < TWO_DAYS ? '15m' : '1h';
    const [candles, report, mood] = await Promise.all([
      this.candles(market, timeframe),
      security.inspect(address),
      sentiment.get(market, allNews),
    ]);

    const now = Date.now();
    const technicals = computeTechnicals(candles, timeframe, market.priceUsd);
    const decision = decide({
      market, security: report, technicals, sentiment: mood, now,
      sensitivity: opts.settings.riskSensitivity,
      minLiquidityUsd: opts.settings.minLiquidityUsd,
      position: paper.openPosition(address),
    });

    // pump.fun coins: every safety check runs before any advice. One failed check means AVOID.
    const pump = await this.pumpReport(market, report, decision, opts.settings, now);
    if (pump?.verdict === 'skip' && (decision.recommendation === 'BUY' || decision.recommendation === 'HOLD')) {
      const failed = pump.checks.find((c) => c.status === 'fail')!;
      decision.recommendation = 'AVOID';
      decision.blocked = true;
      decision.risk = 'Extreme';
      Object.assign(decision, levels('AVOID', null, null, true));
      decision.evidence = [{ kind: 'risk', code: 'pump-check', text: `${failed.title}: ${failed.plain}` }, ...decision.evidence];
    }

    const outcome = opts.useAi
      ? await ai.analyze({ market, security: report, technicals, sentiment: mood, news: newsForToken(allNews, market), decision }, opts.settings)
      : { result: null, notice: null };

    const final = { ...decision };
    if (outcome.result?.info.downgraded) {
      final.recommendation = outcome.result.recommendation;
      final.confidence = Math.min(final.confidence, 60);
      Object.assign(final, levels(final.recommendation, technicals?.support ?? null, technicals?.resistance ?? null, false));
      final.evidence = [...final.evidence, { kind: 'risk', code: 'ai-caution', text: 'The AI review asked for more caution than the rules did' }];
    }

    const analysis = db.saveAnalysis({
      id: 0, address, market, security: report, technicals, sentiment: mood,
      recommendation: final.recommendation, confidence: final.confidence, score: final.score, risk: final.risk, trend: final.trend,
      reason: outcome.result?.info.downgraded ? 'The AI review asked for more caution' : shortReason(final),
      summary: outcome.result?.summary ?? describe(market, report, technicals, mood, final),
      evidence: final.evidence, entry: final.entry, invalidation: final.invalidation, invalidationPrice: final.invalidationPrice,
      ai: outcome.result?.info ?? null, aiNotice: outcome.notice,
      chart: candles.map((c) => ({ time: c.time, value: c.close })),
      chartTimeframe: candles.length ? timeframe : null,
      origin: opts.origin, createdAt: now,
      ...(pump ? { pump } : {}),
    });
    paper.updatePrices(new Map([[address, market]]));
    return analysis;
  }

  private async pumpReport(market: TokenMarket, security: Analysis['security'], decision: ReturnType<typeof decide>, settings: Settings, now: number): Promise<PumpReport | null> {
    const deps = this.deps.pump;
    if (!deps || !isPumpFunMint(market.address)) return null;
    const soft = <T>(p: Promise<T>, what: string) => p.catch((err: unknown) => {
      this.deps.log.warn(`pump: ${what} unavailable`, errorText(err));
      return null;
    });
    const [venues, orders, sameSymbol] = await Promise.all([
      soft(deps.dex.venues(market.address), 'venues'),
      soft(deps.dex.orders(market.address), 'DEX orders'),
      soft(deps.dex.sameSymbol(market.symbol), 'copycat search'),
    ]);
    const signals = deps.signals.get(market.address);
    const trades = signals.trades.map((t) => ({ ...t, usd: market.priceUsd !== null ? t.tokens * market.priceUsd : null }));
    return buildPumpReport({
      market, security, venues, orders, sameSymbol, trades,
      graduatedAt: signals.graduatedAt,
      minHolders: settings.pumpMinHolders,
      recommendation: decision.recommendation,
      reason: shortReason(decision),
      invalidationPrice: decision.invalidationPrice,
      now,
    });
  }

  /** A failed chart request falls back to the last good candles; the engine still checks how old they are. */
  private async candles(market: TokenMarket, timeframe: '15m' | '1h'): Promise<Candle[]> {
    const key = `${market.pairAddress}:${timeframe}`;
    try {
      const candles = await this.deps.candles.getCandles(market, timeframe);
      this.lastCandles.set(key, { at: Date.now(), candles });
      if (this.lastCandles.size > 200) this.lastCandles.delete(this.lastCandles.keys().next().value as string);
      return candles;
    } catch (err) {
      this.deps.log.warn('candles unavailable', errorText(err));
      const old = this.lastCandles.get(key);
      return old && Date.now() - old.at < CANDLE_FALLBACK_MS ? old.candles : [];
    }
  }
}
