/** Types shared by the backend process, the Electron main process and the renderer. */

export type Recommendation = 'BUY' | 'SELL' | 'HOLD' | 'AVOID';
export type RiskLevel = 'Low' | 'Medium' | 'High' | 'Extreme';
export type Trend = 'Bullish' | 'Bearish' | 'Neutral' | 'Unknown';
export type AuthorityState = 'revoked' | 'active' | 'unknown';
export type ProviderId = 'gemini' | 'groq' | 'openrouter' | 'deepseek';
export type SecretId = ProviderId | 'cryptopanic' | 'solscan' | 'birdeye';

/** `null` always means "the provider did not give us this value" and is never replaced by a guess. */
export type Maybe<T> = T | null;

export interface Windowed {
  m5: Maybe<number>;
  h1: Maybe<number>;
  h6: Maybe<number>;
  h24: Maybe<number>;
}

export interface TxnCount {
  buys: number;
  sells: number;
}

/** Links the project published about itself. They are not verified and say nothing about its quality. */
export interface TokenLinks {
  website: Maybe<string>;
  telegram: Maybe<string>;
  x: Maybe<string>;
}

export interface TokenMarket {
  address: string;
  name: string;
  symbol: string;
  logoUrl: Maybe<string>;
  pairAddress: string;
  pairUrl: string;
  /** Missing in analyses saved before project links were added. */
  links?: TokenLinks;
  dexId: string;
  priceUsd: Maybe<number>;
  priceChange: Windowed;
  volume: Windowed;
  txns: { m5: Maybe<TxnCount>; h1: Maybe<TxnCount>; h6: Maybe<TxnCount>; h24: Maybe<TxnCount> };
  liquidityUsd: Maybe<number>;
  marketCap: Maybe<number>;
  fdv: Maybe<number>;
  pairCreatedAt: Maybe<number>;
  fetchedAt: number;
}

export interface SecurityRisk {
  name: string;
  level: 'danger' | 'warn' | 'info';
  description: string;
}

export interface SecurityReport {
  /** ok: full report. partial: some checks missing. unavailable: nothing could be verified. */
  status: 'ok' | 'partial' | 'unavailable';
  sources: string[];
  mintAuthority: AuthorityState;
  freezeAuthority: AuthorityState;
  top10Pct: Maybe<number>;
  largestHolderPct: Maybe<number>;
  /** True when pool accounts could not be excluded from the concentration figures. */
  concentrationMayIncludePools: boolean;
  holderCount: Maybe<number>;
  lpLockedPct: Maybe<number>;
  transferFeePct: Maybe<number>;
  permanentDelegate: Maybe<boolean>;
  nonTransferable: Maybe<boolean>;
  rugged: Maybe<boolean>;
  insiderWallets: Maybe<number>;
  /** Share of the supply still in the creator's wallet. Missing in reports saved before v1.3. */
  creatorPct?: Maybe<number>;
  risks: SecurityRisk[];
  fetchedAt: number;
}

/** Unix seconds + OHLCV in USD. */
export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface Technicals {
  timeframe: '15m' | '1h';
  candles: number;
  rsi: Maybe<number>;
  smaFast: Maybe<number>;
  smaSlow: Maybe<number>;
  volumeChangePct: Maybe<number>;
  momentumPct: Maybe<number>;
  support: Maybe<number>;
  resistance: Maybe<number>;
  atrPct: Maybe<number>;
  trend: Trend;
  lastCandleAt: Maybe<number>;
}

export interface SentimentReport {
  /** Share of CoinGecko users who voted "good" today. Public votes, not verified facts. */
  communityUpPct: Maybe<number>;
  fearGreed: Maybe<{ value: number; label: string }>;
  mentions: number;
}

export interface Evidence {
  code: string;
  kind: 'bullish' | 'bearish' | 'risk' | 'missing';
  text: string;
}

export interface AiInfo {
  provider: ProviderId;
  model: string;
  /** The AI may only make a recommendation more cautious, never more aggressive. */
  downgraded: boolean;
}

export interface Analysis {
  id: number;
  address: string;
  market: TokenMarket;
  security: SecurityReport;
  technicals: Maybe<Technicals>;
  sentiment: SentimentReport;
  recommendation: Recommendation;
  /** 0-95. Strength and completeness of the evidence. NOT a probability of profit. */
  confidence: number;
  score: number;
  risk: RiskLevel;
  trend: Trend;
  reason: string;
  summary: string;
  evidence: Evidence[];
  entry: string;
  invalidation: string;
  invalidationPrice: Maybe<number>;
  ai: Maybe<AiInfo>;
  /** Set when an AI provider was configured but could not be used. */
  aiNotice: Maybe<string>;
  chart: { time: number; value: number }[];
  chartTimeframe: Maybe<'15m' | '1h'>;
  origin: 'scanner' | 'manual' | 'watchlist' | 'position';
  createdAt: number;
  /** Only for coins launched on pump.fun. Missing in analyses saved before v1.3. */
  pump?: PumpReport;
}

/** Why a pump.fun coin earned a place in Top Opportunities. */
export type PumpTriggerKind = 'graduated' | 'holders' | 'dexPaid' | 'xBuzz' | 'smartMoney';

export interface PumpTrigger {
  kind: PumpTriggerKind;
  text: string;
  at: Maybe<number>;
}

/** One check done before any advice is given. `plain` is written for someone new to memecoins. */
export interface SafetyCheck {
  id: string;
  status: 'pass' | 'warn' | 'fail' | 'unknown';
  title: string;
  plain: string;
}

export interface SmartMoneyTrade {
  name: string;
  wallet: string;
  side: 'buy' | 'sell';
  /** Tokens bought or sold, read from the change in the wallet's balance. */
  tokens: number;
  /** Value at the price seen when the coin was analysed. */
  usd: Maybe<number>;
  at: number;
}

export interface PumpReport {
  triggers: PumpTrigger[];
  checks: SafetyCheck[];
  /** ready: signals and checks line up. watch: safe enough to follow, not a buy yet. skip: a check failed. */
  verdict: 'ready' | 'watch' | 'skip';
  headline: string;
  /** Two to four short sentences in plain language. */
  plain: string[];
  smartMoney: SmartMoneyTrade[];
  graduatedAt: Maybe<number>;
}

export interface TrackedWallet {
  name: string;
  address: string;
}

/** A new entry in Top Opportunities, shown as a desktop notification. */
export interface OpportunityAlert {
  address: string;
  symbol: string;
  name: string;
  headline: string;
  verdict: PumpReport['verdict'];
  /** Set when the user clicked the notification: the renderer opens the coin. */
  open?: boolean;
}

export interface NewsItem {
  id: string;
  title: string;
  url: string;
  source: string;
  publishedAt: number;
  imageUrl: Maybe<string>;
  topics: string[];
  kind: 'news' | 'aggregated';
}

export interface WatchlistItem {
  address: string;
  symbol: string;
  name: string;
  logoUrl: Maybe<string>;
  addedAt: number;
  analysis: Maybe<Analysis>;
}

export interface Trader {
  wallet: string;
  buys: number;
  sells: number;
  buyUsd: number;
  sellUsd: number;
  /** Null when the entry price is unknown. */
  pnlUsd: Maybe<number>;
  roiPct: Maybe<number>;
  lastAt: Maybe<number>;
  verdict: 'follow' | 'avoid' | 'unclear';
  reason: string;
}

export interface TopTraders {
  address: string;
  source: string;
  /** The period or number of trades the figures cover. */
  scope: string;
  traders: Trader[];
  /** The one wallet worth following, if any. */
  pick: Maybe<string>;
  advice: string;
}

export interface Position {
  id: number;
  address: string;
  symbol: string;
  name: string;
  logoUrl: Maybe<string>;
  quantity: number;
  avgEntryPrice: number;
  /** Cost basis still open, fees included. */
  costUsd: number;
  realizedUsd: number;
  openedAt: number;
  closedAt: Maybe<number>;
  invalidationPrice: Maybe<number>;
  lastPrice: Maybe<number>;
  lastPriceAt: Maybe<number>;
  /** Value if sold now, after simulated fees and slippage. */
  valueUsd: Maybe<number>;
  unrealizedUsd: Maybe<number>;
}

export interface Trade {
  id: number;
  positionId: number;
  address: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  marketPrice: number;
  fillPrice: number;
  quantity: number;
  grossUsd: number;
  feeUsd: number;
  slippagePct: number;
  realizedUsd: Maybe<number>;
  createdAt: number;
}

export interface Portfolio {
  startingBalance: number;
  cash: number;
  equity: Maybe<number>;
  realizedUsd: number;
  unrealizedUsd: Maybe<number>;
  feesUsd: number;
  closedPositions: number;
  winRate: Maybe<number>;
  bestTradeUsd: Maybe<number>;
  worstTradeUsd: Maybe<number>;
  open: Position[];
  closed: Position[];
  trades: Trade[];
}

export interface Settings {
  aiProvider: 'auto' | 'none' | ProviderId;
  aiModels: Record<ProviderId, string>;
  scannerEnabled: boolean;
  scanIntervalSec: number;
  minLiquidityUsd: number;
  minVolumeUsd: number;
  riskSensitivity: 'conservative' | 'balanced' | 'aggressive';
  launchOnStartup: boolean;
  minimizeToTray: boolean;
  theme: 'dark' | 'light';
  locale: 'en';
  /** Top Opportunities only lists coins launched on pump.fun. */
  pumpOnly: boolean;
  /** Listen to pump.fun graduations and tracked wallets in real time, even between scans. */
  pumpLive: boolean;
  pumpAlerts: boolean;
  pumpMinHolders: number;
  trackedWallets: TrackedWallet[];
  /** The user's own public wallet address, read-only. Null when not set. */
  myWallet: string | null;
}

export interface ScannerStatus {
  state: 'starting' | 'idle' | 'scanning' | 'paused' | 'error';
  step: Maybe<string>;
  lastScanAt: Maybe<number>;
  nextScanAt: Maybe<number>;
  lastError: Maybe<string>;
  lastResult: Maybe<{ discovered: number; qualified: number; analyzed: number; durationMs: number }>;
  scansTotal: number;
}

export interface SourceHealth {
  id: string;
  label: string;
  ok: Maybe<boolean>;
  lastOkAt: Maybe<number>;
  lastError: Maybe<string>;
}

/** One coin as a position card: what it is worth now, what went in and what came out. */
export interface PositionCard {
  key: string;
  source: 'wallet' | 'paper';
  address: string;
  symbol: string;
  name: string;
  logoUrl: Maybe<string>;
  tokens: number;
  /** Value of the coins still held, at the live price. */
  valueUsd: Maybe<number>;
  /** Everything paid for this coin, fees included. Null when the cost is unknown (coins received by transfer). */
  spentUsd: Maybe<number>;
  /** Everything received from selling it. */
  receivedUsd: number;
  /** Value now plus what was received, minus what was spent. */
  profitUsd: Maybe<number>;
  profitPct: Maybe<number>;
  /** Market cap at the average buy price. */
  avgEntryMc: Maybe<number>;
  priceUsd: Maybe<number>;
  marketCap: Maybe<number>;
  priceAt: Maybe<number>;
  /** Paper positions only: the id to sell with. */
  positionId?: number;
}

export interface PositionsBoard {
  wallet: {
    address: Maybe<string>;
    state: 'off' | 'syncing' | 'live' | 'error';
    progress: Maybe<string>;
    lastError: Maybe<string>;
    cards: PositionCard[];
  };
  paper: PositionCard[];
  updatedAt: number;
}

export interface PumpFeedStatus {
  state: 'off' | 'connecting' | 'live' | 'error';
  graduations: number;
  smartTrades: number;
  lastEventAt: Maybe<number>;
}

export interface Dashboard {
  main: Maybe<Analysis>;
  pumpFeed: PumpFeedStatus;
  opportunities: Analysis[];
  news: NewsItem[];
  newsUpdatedAt: Maybe<number>;
  scanner: ScannerStatus;
  sources: SourceHealth[];
  portfolio: Portfolio;
}

export type SecretStatus = Record<SecretId, boolean>;

export interface AppInfo {
  version: string;
  logPath: string;
  encryptionAvailable: boolean;
}

export type BackendState = 'starting' | 'ready' | 'restarting' | 'failed';

export type Result<T> = { ok: true; data: T } | { ok: false; error: string };

/** Live chart. Timeframes the chart offers; see `shared/ta.ts`. */
export type ChartTimeframe = '1m' | '5m' | '15m' | '1h' | '4h';

/** Deterministic reading of the chart alone, recomputed with every candle refresh. */
export interface ChartSignal {
  timeframe: ChartTimeframe;
  /** AVOID only when the token's last full analysis found a disqualifying risk. */
  signal: Recommendation;
  /** 0-90. Strength of the chart evidence, NOT a probability of profit. */
  confidence: number;
  score: number;
  trend: Trend;
  evidence: Evidence[];
  rsi: Maybe<number>;
  emaFast: Maybe<number>;
  emaSlow: Maybe<number>;
  macdHist: Maybe<number>;
  volumeChangePct: Maybe<number>;
  support: Maybe<number>;
  resistance: Maybe<number>;
  /** Level whose loss would invalidate a BUY, or confirm a SELL. */
  stop: Maybe<number>;
  price: Maybe<number>;
  candles: number;
  lastCandleAt: Maybe<number>;
}

export interface LiveChart {
  address: string;
  timeframe: ChartTimeframe;
  market: TokenMarket;
  candles: Candle[];
  signal: Maybe<ChartSignal>;
  /** Engine decision of the last full analysis, if any. The chart cannot override its safety findings. */
  engine: Maybe<{ recommendation: Recommendation; risk: RiskLevel; createdAt: number }>;
  fetchedAt: number;
}

export interface ChartVerdict {
  address: string;
  timeframe: ChartTimeframe;
  /** Final signal after the AI review. The AI may only make it more cautious. */
  signal: Recommendation;
  ruleSignal: Recommendation;
  confidence: number;
  summary: string;
  points: string[];
  ai: Maybe<AiInfo>;
  aiNotice: Maybe<string>;
  price: Maybe<number>;
  stop: Maybe<number>;
  createdAt: number;
}
