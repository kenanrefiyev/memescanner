import { DatabaseSync } from 'node:sqlite';
import type { Analysis, NewsItem, Settings } from '../shared/types';
import { DEFAULT_SETTINGS, settingsPatchSchema } from '../shared/ipc';

/** Append-only list. Never edit an entry that has shipped; add a new one. */
const MIGRATIONS = [
  `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE analyses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    address TEXT NOT NULL, symbol TEXT NOT NULL,
    recommendation TEXT NOT NULL, confidence INTEGER NOT NULL, risk TEXT NOT NULL,
    origin TEXT NOT NULL, created_at INTEGER NOT NULL, json TEXT NOT NULL
  );
  CREATE INDEX analyses_address ON analyses(address, id DESC);
  CREATE INDEX analyses_created ON analyses(created_at);
  CREATE TABLE watchlist (
    address TEXT PRIMARY KEY, symbol TEXT NOT NULL, name TEXT NOT NULL,
    logo_url TEXT, added_at INTEGER NOT NULL
  );
  CREATE TABLE positions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    address TEXT NOT NULL, symbol TEXT NOT NULL, name TEXT NOT NULL, logo_url TEXT,
    quantity REAL NOT NULL, cost_usd REAL NOT NULL, avg_entry REAL NOT NULL,
    realized_usd REAL NOT NULL DEFAULT 0, invalidation_price REAL,
    last_price REAL, last_liquidity REAL, last_price_at INTEGER,
    opened_at INTEGER NOT NULL, closed_at INTEGER
  );
  CREATE UNIQUE INDEX positions_open ON positions(address) WHERE closed_at IS NULL;
  CREATE TABLE trades (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    position_id INTEGER NOT NULL REFERENCES positions(id) ON DELETE CASCADE,
    address TEXT NOT NULL, symbol TEXT NOT NULL, side TEXT NOT NULL,
    market_price REAL NOT NULL, fill_price REAL NOT NULL, quantity REAL NOT NULL,
    gross_usd REAL NOT NULL, fee_usd REAL NOT NULL, slippage_pct REAL NOT NULL,
    realized_usd REAL, created_at INTEGER NOT NULL
  );
  CREATE TABLE news (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, url TEXT NOT NULL, source TEXT NOT NULL,
    image_url TEXT, topics TEXT NOT NULL, kind TEXT NOT NULL, published_at INTEGER NOT NULL
  );
  CREATE INDEX news_published ON news(published_at DESC);
  CREATE TABLE ai_cache (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER NOT NULL);
  CREATE TABLE scans (
    id INTEGER PRIMARY KEY AUTOINCREMENT, started_at INTEGER NOT NULL, duration_ms INTEGER,
    discovered INTEGER, qualified INTEGER, analyzed INTEGER, error TEXT
  );
  `,
  // v1.2.1: scanning is manual by default; the user starts each scan with a button.
  `UPDATE settings SET value = 'false' WHERE key = 'scannerEnabled';`,
];

const DAY = 86_400_000;

export class Database {
  readonly sql: DatabaseSync;

  constructor(path: string) {
    this.sql = new DatabaseSync(path);
    this.sql.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
    const { user_version: version } = this.sql.prepare('PRAGMA user_version').get() as { user_version: number };
    for (let v = version; v < MIGRATIONS.length; v++) {
      this.transaction(() => {
        this.sql.exec(MIGRATIONS[v]!);
        this.sql.exec(`PRAGMA user_version = ${v + 1}`);
      });
    }
  }

  transaction<T>(fn: () => T): T {
    this.sql.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      this.sql.exec('COMMIT');
      return out;
    } catch (err) {
      this.sql.exec('ROLLBACK');
      throw err;
    }
  }

  close() {
    this.sql.close();
  }

  getSettings(): Settings {
    const rows = this.sql.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
    const settings: Settings = { ...DEFAULT_SETTINGS };
    for (const row of rows) {
      // A value written by another version that no longer validates falls back to its default.
      try {
        const parsed = settingsPatchSchema.safeParse({ [row.key]: JSON.parse(row.value) });
        if (parsed.success) Object.assign(settings, parsed.data);
      } catch {
        /* unreadable value: keep the default */
      }
    }
    return settings;
  }

  saveSettings(patch: Partial<Settings>) {
    const stmt = this.sql.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    this.transaction(() => {
      for (const [k, v] of Object.entries(patch)) if (v !== undefined) stmt.run(k, JSON.stringify(v));
    });
  }

  getState<T>(key: string): T | null {
    const row = this.sql.prepare('SELECT value FROM state WHERE key = ?').get(key) as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as T) : null;
  }

  setState(key: string, value: unknown) {
    this.sql.prepare('INSERT INTO state(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
  }

  saveAnalysis(a: Analysis): Analysis {
    const { lastInsertRowid } = this.sql
      .prepare('INSERT INTO analyses(address, symbol, recommendation, confidence, risk, origin, created_at, json) VALUES(?,?,?,?,?,?,?,?)')
      .run(a.address, a.market.symbol, a.recommendation, a.confidence, a.risk, a.origin, a.createdAt, JSON.stringify(a));
    return { ...a, id: Number(lastInsertRowid) };
  }

  private static parse(row: unknown): Analysis {
    const r = row as { id: number; json: string };
    return { ...(JSON.parse(r.json) as Analysis), id: r.id };
  }

  latestAnalysis(address: string): Analysis | null {
    const row = this.sql.prepare('SELECT id, json FROM analyses WHERE address = ? ORDER BY id DESC LIMIT 1').get(address);
    return row ? Database.parse(row) : null;
  }

  /** The most recent analysis of every token looked at since `since`. */
  recentAnalyses(since: number): Analysis[] {
    return this.sql
      .prepare('SELECT id, json FROM analyses WHERE id IN (SELECT MAX(id) FROM analyses WHERE created_at >= ? GROUP BY address) ORDER BY id DESC')
      .all(since)
      .map(Database.parse);
  }

  history(address: string) {
    return this.sql
      .prepare('SELECT id, recommendation, confidence, risk, created_at AS createdAt FROM analyses WHERE address = ? ORDER BY id DESC LIMIT 50')
      .all(address)
      .map((r) => ({ ...r })) as unknown as Pick<Analysis, 'id' | 'recommendation' | 'confidence' | 'risk' | 'createdAt'>[];
  }

  upsertNews(items: NewsItem[]) {
    const stmt = this.sql.prepare(
      `INSERT INTO news(id, title, url, source, image_url, topics, kind, published_at) VALUES(?,?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET title = excluded.title, image_url = COALESCE(excluded.image_url, image_url), topics = excluded.topics`,
    );
    this.transaction(() => {
      for (const n of items) stmt.run(n.id, n.title, n.url, n.source, n.imageUrl, JSON.stringify(n.topics), n.kind, n.publishedAt);
    });
  }

  listNews(limit: number): NewsItem[] {
    const rows = this.sql.prepare('SELECT * FROM news ORDER BY published_at DESC LIMIT ?').all(limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: r.id as string,
      title: r.title as string,
      url: r.url as string,
      source: r.source as string,
      imageUrl: r.image_url as string | null,
      topics: JSON.parse(r.topics as string) as string[],
      kind: r.kind as NewsItem['kind'],
      publishedAt: r.published_at as number,
    }));
  }

  aiCacheGet(key: string): string | null {
    const row = this.sql.prepare('SELECT value FROM ai_cache WHERE key = ? AND expires_at > ?').get(key, Date.now()) as { value: string } | undefined;
    return row?.value ?? null;
  }

  aiCacheSet(key: string, value: string, ttl: number) {
    this.sql.prepare('INSERT OR REPLACE INTO ai_cache(key, value, expires_at) VALUES(?,?,?)').run(key, value, Date.now() + ttl);
  }

  recordScan(s: { startedAt: number; durationMs: number; discovered: number; qualified: number; analyzed: number; error: string | null }) {
    this.sql
      .prepare('INSERT INTO scans(started_at, duration_ms, discovered, qualified, analyzed, error) VALUES(?,?,?,?,?,?)')
      .run(s.startedAt, s.durationMs, s.discovered, s.qualified, s.analyzed, s.error);
  }

  scanCount(): number {
    return (this.sql.prepare('SELECT COUNT(*) AS n FROM scans').get() as { n: number }).n;
  }

  /** Keeps the file small. Recommendations stay for 30 days. */
  prune(now = Date.now()) {
    this.sql.prepare('DELETE FROM analyses WHERE created_at < ?').run(now - 30 * DAY);
    this.sql.prepare('DELETE FROM news WHERE published_at < ?').run(now - 14 * DAY);
    this.sql.prepare('DELETE FROM scans WHERE started_at < ?').run(now - 7 * DAY);
    this.sql.prepare('DELETE FROM ai_cache WHERE expires_at < ?').run(now);
  }
}
