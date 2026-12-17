import { createHash } from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';
import type { NewsItem, TokenMarket } from '../../shared/types';
import type { Database } from '../db';
import type { HttpClient } from '../http';
import { errorText, type Logger } from '../log';
import { arr, httpsUrl, obj, text, type Json } from '../sanitize';

interface Feed {
  source: string;
  url: string;
  topic?: string;
}

/** Public RSS feeds published by the outlets themselves. */
export const FEEDS: Feed[] = [
  { source: 'Cointelegraph', url: 'https://cointelegraph.com/rss/tag/solana', topic: 'Solana' },
  { source: 'Cointelegraph', url: 'https://cointelegraph.com/rss/tag/memecoin', topic: 'Memecoins' },
  { source: 'Decrypt', url: 'https://decrypt.co/feed' },
  { source: 'The Block', url: 'https://www.theblock.co/rss.xml' },
  { source: 'CryptoSlate', url: 'https://cryptoslate.com/feed/' },
  { source: 'Cryptonews', url: 'https://cryptonews.com/news/feed/' },
  { source: 'The Defiant', url: 'https://thedefiant.io/api/feed' },
];

const TTL = 10 * 60_000;
const MAX_AGE = 14 * 86_400_000;

const TOPICS: [string, RegExp][] = [
  ['Solana', /\bsolana\b|\bSOL\b/i],
  ['Memecoins', /\bmeme\s?-?coins?\b|\bmeme tokens?\b|\bpump\.?fun\b|\bletsbonk\b|\bdogecoin\b|\bshiba inu\b|\bPEPE\b|\bBONK\b|\bdogwifhat\b/i],
  ['Security', /\bhack(ed|s)?\b|\bexploit(ed|s)?\b|\brug ?pull(s|ed)?\b|\bscam(s|med)?\b|\bdrained\b|\bphishing\b/i],
  ['Market', /\bbitcoin\b|\bETFs?\b|\bcrypto market\b|\bliquidat(ed|ions?)\b|\bfed\b/i],
];

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', processEntities: false, cdataPropName: '#cdata' });

function value(v: unknown): unknown {
  const first = Array.isArray(v) ? v[0] : v;
  const o = obj(first);
  return o['#cdata'] ?? o['#text'] ?? first;
}

/** The same article reaches us through several feeds with different tracking parameters. */
export function canonicalUrl(raw: string): string {
  const u = new URL(raw);
  for (const k of [...u.searchParams.keys()]) if (/^(utm_|ref$|source$|fbclid|gclid)/i.test(k)) u.searchParams.delete(k);
  u.hash = '';
  return u.toString();
}

const titleKey = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function image(item: Json): string | null {
  for (const key of ['media:content', 'media:thumbnail', 'enclosure']) {
    for (const entry of [item[key]].flat()) {
      const url = httpsUrl(text(obj(entry)['@url'], 2000));
      if (url && !/\.(mp4|mp3|webm)(\?|$)/i.test(url)) return url;
    }
  }
  const html = String(value(item.description) ?? '');
  return httpsUrl(/<img[^>]+src="(https:[^"]+)"/i.exec(html)?.[1]?.replace(/&amp;/g, '&'));
}

export function topicsOf(title: string, extra?: string): string[] {
  const found = TOPICS.filter(([, re]) => re.test(title)).map(([name]) => name);
  if (extra && !found.includes(extra)) found.unshift(extra);
  return found;
}

const idOf = (url: string) => createHash('sha1').update(url).digest('hex');

export function parseFeed(xml: string, feed: Feed, now = Date.now()): NewsItem[] {
  const items = [obj(obj(obj(parser.parse(xml)).rss).channel).item].flat().filter(Boolean);
  const out: NewsItem[] = [];
  for (const raw of items) {
    const item = obj(raw);
    const title = text(value(item.title), 220);
    const link = httpsUrl(text(value(item.link), 2000)) ?? httpsUrl(text(value(item.guid), 2000));
    const publishedAt = Date.parse(text(value(item.pubDate), 60));
    // No source link or no date: we cannot show where it came from, so it is dropped.
    if (!title || !link || !Number.isFinite(publishedAt) || publishedAt > now + 3_600_000 || now - publishedAt > MAX_AGE) continue;
    const url = canonicalUrl(link);
    out.push({
      id: idOf(url), title, url, source: feed.source, publishedAt: Math.min(publishedAt, now),
      imageUrl: image(item), topics: topicsOf(title, feed.topic), kind: 'news',
    });
  }
  return out;
}

export function parseCryptoPanic(data: unknown, now = Date.now()): NewsItem[] {
  const out: NewsItem[] = [];
  for (const raw of arr(obj(data).results)) {
    const p = obj(raw);
    const title = text(p.title, 220);
    const link = httpsUrl(p.original_url) ?? httpsUrl(p.url);
    const publishedAt = Date.parse(text(p.published_at, 60));
    if (!title || !link || !Number.isFinite(publishedAt) || now - publishedAt > MAX_AGE) continue;
    const url = canonicalUrl(link);
    const outlet = text(obj(p.source).title, 40);
    out.push({
      id: idOf(url), title, url, source: outlet ? `${outlet} via CryptoPanic` : 'CryptoPanic', publishedAt: Math.min(publishedAt, now),
      imageUrl: null, topics: topicsOf(title), kind: 'aggregated',
    });
  }
  return out;
}

export function dedupe(items: NewsItem[]): NewsItem[] {
  const byId = new Map<string, NewsItem>();
  const byTitle = new Map<string, NewsItem>();
  for (const n of [...items].sort((a, b) => a.publishedAt - b.publishedAt)) {
    const seen = byId.get(n.id) ?? byTitle.get(titleKey(n.title));
    if (seen) {
      seen.topics = [...new Set([...seen.topics, ...n.topics])];
      seen.imageUrl ??= n.imageUrl;
      continue;
    }
    const copy = { ...n };
    byId.set(n.id, copy);
    byTitle.set(titleKey(n.title), copy);
  }
  return [...byId.values()].sort((a, b) => b.publishedAt - a.publishedAt);
}

const GENERIC = new Set(
  ('bitcoin btc ethereum eth solana sol crypto coin token meme memecoin market ai usa us the and for new trade bank fed etf nft defi web3 sec ' +
    'cash gold money people world house cat dog moon pump dump bull bear king god baby love ceo fun one real official just not now up down all in on').split(' '),
);
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * News about a *specific* token. Tickers are not unique on Solana: anyone can launch another "BONK".
 * A name therefore only counts for tokens large enough to plausibly be the one in the headline.
 */
export function newsForToken(news: NewsItem[], m: TokenMarket): NewsItem[] {
  if ((m.marketCap ?? 0) < 5_000_000) return [];
  const symbol = m.symbol.trim();
  const name = m.name.trim();
  const tests: RegExp[] = [];
  if (symbol.length >= 2) tests.push(new RegExp(`\\$${escape(symbol)}\\b`, 'i'));
  if (symbol.length >= 3 && !GENERIC.has(symbol.toLowerCase())) tests.push(new RegExp(`(^|[^\\w$])${escape(symbol.toUpperCase())}($|\\W)`));
  if (name.length >= 4 && !GENERIC.has(name.toLowerCase())) {
    const cased = name.includes(' ') ? name : name[0]!.toUpperCase() + name.slice(1).toLowerCase();
    tests.push(new RegExp(`(^|\\W)${escape(cased)}($|\\W)`, name.includes(' ') ? 'i' : ''));
  }
  return news.filter((n) => tests.some((re) => re.test(n.title)));
}

export class NewsService {
  updatedAt: number | null = null;
  private running: Promise<void> | null = null;

  constructor(
    private http: HttpClient,
    private db: Database,
    private log: Logger,
    private cryptoPanicKey: () => string | undefined,
  ) {}

  async refresh(force = false): Promise<void> {
    if (!force && this.updatedAt && Date.now() - this.updatedAt < TTL) return;
    this.running ??= this.load().finally(() => (this.running = null));
    return this.running;
  }

  private async load() {
    const jobs = FEEDS.map(async (f) => parseFeed(await this.http.text(f.url, { source: 'news', ttl: TTL / 2, timeoutMs: 15_000 }), f));
    const key = this.cryptoPanicKey();
    if (key) {
      const url = `https://cryptopanic.com/api/developer/v2/posts/?auth_token=${encodeURIComponent(key)}&public=true&currencies=SOL&kind=news`;
      jobs.push(this.http.json(url, { source: 'cryptopanic', ttl: TTL, retries: 0 }).then((d) => parseCryptoPanic(d)));
    }
    const items: NewsItem[] = [];
    for (const r of await Promise.allSettled(jobs)) {
      if (r.status === 'fulfilled') items.push(...r.value);
      else this.log.warn('news feed failed', errorText(r.reason));
    }
    if (items.length) {
      this.db.upsertNews(dedupe(items));
      this.updatedAt = Date.now();
    }
  }

  all(): NewsItem[] {
    return dedupe(this.db.listNews(300));
  }

  /** Ordered for the dashboard: the selected token first, then memecoins and Solana, then everything else. */
  relevant(market: TokenMarket | null, limit: number): NewsItem[] {
    const all = this.all();
    const own = new Set(market ? newsForToken(all, market).map((n) => n.id) : []);
    const now = Date.now();
    const rank = (n: NewsItem) => {
      const days = (now - n.publishedAt) / 86_400_000;
      const weight = own.has(n.id) ? 6
        : n.topics.includes('Memecoins') ? 3
        : n.topics.includes('Solana') ? 2.5
        : n.topics.includes('Security') ? 1
        : n.topics.length ? 0.5 : 0;
      // "AI predicts PEPE will hit..." pieces are entertainment, not news.
      const clickbait = /\bpredict(s|ion|ions)?\b|\bcould .* (hit|reach)\b/i.test(n.title) ? 3 : 0;
      return weight - days - clickbait;
    };
    return all.sort((a, b) => rank(b) - rank(a)).slice(0, limit);
  }
}
