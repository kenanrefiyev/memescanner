import { z } from 'zod';
import type {
  OpportunityAlert, PositionsBoard,
  Analysis, AppInfo, BackendState, ChartVerdict, Dashboard, LiveChart, NewsItem, Portfolio, Result, ScannerStatus,
  SecretStatus, Settings, TopTraders, WatchlistItem,
} from './types';

/**
 * The complete list of things the renderer is allowed to ask for.
 * Every payload is validated in the main process before it goes anywhere.
 */

/** Base58, 32-44 chars. The backend additionally checks that it decodes to 32 bytes. */
export const addressSchema = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, 'Not a valid Solana address');
export const providerSchema = z.enum(['gemini', 'groq', 'openrouter', 'deepseek']);
export const timeframeSchema = z.enum(['1m', '5m', '15m', '1h', '4h']);
export const secretSchema = z.enum(['gemini', 'groq', 'openrouter', 'deepseek', 'cryptopanic', 'solscan', 'birdeye']);

const modelName = z.string().trim().max(120).regex(/^[\w./:~@-]*$/, 'Invalid model name');

export const settingsSchema = z.object({
  aiProvider: z.enum(['auto', 'none', 'gemini', 'groq', 'openrouter', 'deepseek']),
  aiModels: z.object({ gemini: modelName, groq: modelName, openrouter: modelName, deepseek: modelName }),
  scannerEnabled: z.boolean(),
  scanIntervalSec: z.number().int().min(30).max(3600),
  minLiquidityUsd: z.number().min(5_000).max(100_000_000),
  minVolumeUsd: z.number().min(1_000).max(1_000_000_000),
  riskSensitivity: z.enum(['conservative', 'balanced', 'aggressive']),
  launchOnStartup: z.boolean(),
  minimizeToTray: z.boolean(),
  theme: z.enum(['dark', 'light']),
  locale: z.literal('en'),
  pumpOnly: z.boolean(),
  pumpLive: z.boolean(),
  pumpAlerts: z.boolean(),
  pumpMinHolders: z.number().int().min(50).max(100_000),
  trackedWallets: z.array(z.object({ name: z.string().trim().min(1).max(40), address: addressSchema })).max(50),
  myWallet: addressSchema.nullable(),
});

export const settingsPatchSchema = settingsSchema.partial().strict();

export const DEFAULT_SETTINGS: Settings = {
  aiProvider: 'auto',
  aiModels: {
    gemini: 'gemini-3.8-flash',
    groq: 'openai/gpt-oss-120b',
    openrouter: 'openrouter/free',
    deepseek: 'deepseek-flash',
  },
  scannerEnabled: false,
  scanIntervalSec: 60,
  minLiquidityUsd: 50_000,
  minVolumeUsd: 25_000,
  riskSensitivity: 'balanced',
  launchOnStartup: false,
  minimizeToTray: false,
  theme: 'dark',
  locale: 'en',
  pumpOnly: true,
  pumpLive: true,
  pumpAlerts: true,
  pumpMinHolders: 500,
  // Public profile on kolscan.io. Other traders are added by the user in Settings.
  trackedWallets: [{ name: 'slingoor', address: '5YRgrP3mjGzrzirYYN5HAQH19cTYREYwGxW6XRJQUzij' }],
  myWallet: null,
};

const none = z.undefined();

/** Handled by the backend process. */
export const backendRequests = {
  'dashboard:get': none,
  'token:analyze': z.object({ input: z.string().trim().min(1).max(300) }),
  'token:traders': z.object({ address: addressSchema }),
  'token:history': z.object({ address: addressSchema }),
  'chart:live': z.object({ address: addressSchema, timeframe: timeframeSchema }),
  'chart:tick': z.object({ address: addressSchema }),
  'chart:explain': z.object({ address: addressSchema, timeframe: timeframeSchema }),
  'news:list': none,
  'watchlist:list': none,
  'watchlist:add': z.object({ input: z.string().trim().min(1).max(300) }),
  'watchlist:remove': z.object({ address: addressSchema }),
  'paper:get': none,
  'paper:buy': z.object({ address: addressSchema, usd: z.number().positive().max(1_000_000) }),
  'paper:sell': z.object({ positionId: z.number().int().positive(), percent: z.number().min(1).max(100) }),
  'paper:reset': none,
  'settings:get': none,
  'settings:update': settingsPatchSchema,
  'scanner:run': none,
  'ai:models': z.object({ provider: providerSchema }),
  'positions:get': none,
} as const;

/** Handled by the Electron main process itself. */
export const mainRequests = {
  'app:info': none,
  'app:backendState': none,
  'app:openLogs': none,
  'app:openExternal': z.object({ url: z.string().url().max(2000) }),
  'secrets:status': none,
  'secrets:set': z.object({ id: secretSchema, value: z.string().trim().min(8).max(400).regex(/^[\x21-\x7e]+$/, 'Invalid key') }),
  'secrets:clear': z.object({ id: secretSchema }),
  'window:minimize': none,
  'window:toggleMaximize': none,
  'window:close': none,
} as const;

export type BackendChannel = keyof typeof backendRequests;
export type MainChannel = keyof typeof mainRequests;
export type Channel = BackendChannel | MainChannel;

export interface ResponseMap {
  'dashboard:get': Dashboard;
  'token:analyze': Analysis;
  'token:traders': TopTraders;
  'token:history': Pick<Analysis, 'id' | 'recommendation' | 'confidence' | 'risk' | 'createdAt'>[];
  'chart:live': LiveChart;
  'chart:tick': { priceUsd: number | null; fetchedAt: number };
  'chart:explain': ChartVerdict;
  'news:list': NewsItem[];
  'watchlist:list': WatchlistItem[];
  'watchlist:add': WatchlistItem[];
  'watchlist:remove': WatchlistItem[];
  'paper:get': Portfolio;
  'paper:buy': Portfolio;
  'paper:sell': Portfolio;
  'paper:reset': Portfolio;
  'settings:get': Settings;
  'settings:update': Settings;
  'scanner:run': null;
  'ai:models': string[];
  'positions:get': PositionsBoard;
  'app:info': AppInfo;
  'app:backendState': BackendState;
  'app:openLogs': null;
  'app:openExternal': null;
  'secrets:status': SecretStatus;
  'secrets:set': SecretStatus;
  'secrets:clear': SecretStatus;
  'window:minimize': null;
  'window:toggleMaximize': null;
  'window:close': null;
}

type AllRequests = typeof backendRequests & typeof mainRequests;
export type RequestMap = { [K in Channel]: z.infer<AllRequests[K]> };

export interface EventMap {
  'dashboard:changed': Dashboard;
  'scanner:status': ScannerStatus;
  'backend:state': BackendState;
  'opportunity:alert': OpportunityAlert;
  'positions:changed': PositionsBoard;
}
export type EventName = keyof EventMap;
export const EVENT_NAMES: EventName[] = ['dashboard:changed', 'scanner:status', 'backend:state', 'opportunity:alert', 'positions:changed'];

/** What the preload script exposes as `window.memescanner`. */
export interface MemeScannerApi {
  invoke<C extends Channel>(
    channel: C,
    ...args: undefined extends RequestMap[C] ? [] : [RequestMap[C]]
  ): Promise<Result<ResponseMap[C]>>;
  on<E extends EventName>(event: E, listener: (data: EventMap[E]) => void): () => void;
}

/** Messages between the main process and the backend utility process. */
export type ToBackend =
  | { type: 'init'; dataDir: string; logDir: string; secrets: Partial<Record<z.infer<typeof secretSchema>, string>> }
  | { type: 'secrets'; secrets: Partial<Record<z.infer<typeof secretSchema>, string>> }
  | { type: 'request'; id: number; channel: BackendChannel; payload: unknown }
  | { type: 'shutdown' };

export type FromBackend =
  | { type: 'ready'; settings: Settings }
  | { type: 'response'; id: number; result: Result<unknown> }
  | { type: 'event'; event: EventName; data: unknown }
  | { type: 'settings'; settings: Settings };
