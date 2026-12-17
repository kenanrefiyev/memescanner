import type { TokenLinks, TokenMarket, TxnCount, Windowed } from '../../shared/types';
import { isSolanaAddress, type ParsedInput } from '../address';
import type { HttpClient } from '../http';
import { arr, httpsUrl, nonNeg, num, obj, positive, text, type Json } from '../sanitize';
import type { DiscoverySource, MarketProvider } from './types';

const BASE = 'https://api.dexscreener.com';
const BATCH = 30;

/**
 * Only pools priced in SOL, USDC or USDT are trusted. Liquidity quoted in an arbitrary token can be
 * minted out of thin air and would make a worthless pool look deep.
 */
const TRUSTED_QUOTES = new Set([
  'So11111111111111111111111111111111111111112',
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
]);

const windows = (v: unknown, read: (x: unknown) => number | null): Windowed => {
  const o = obj(v);
  return { m5: read(o.m5), h1: read(o.h1), h6: read(o.h6), h24: read(o.h24) };
};

function txns(v: unknown): TxnCount | null {
  const o = obj(v);
  const buys = nonNeg(o.buys);
  const sells = nonNeg(o.sells);
  return buys === null || sells === null ? null : { buys, sells };
}

const SOCIAL_HOSTS = {
  telegram: /^(www\.)?(t\.me|telegram\.me)$/,
  x: /^(www\.|mobile\.)?(x|twitter)\.com$/,
};

/**
 * Sorted by the real host, not by the label the token creator typed, so a button named "Telegram"
 * can never lead to another site.
 */
export function parseLinks(info: Json): TokenLinks {
  const links: TokenLinks = { website: null, telegram: null, x: null };
  const read = (v: unknown) => {
    const raw = obj(v).url;
    const url = httpsUrl(typeof raw === 'string' ? raw.trim().replace(/^http:/i, 'https:') : null);
    return url ? { url, host: new URL(url).hostname } : null;
  };
  const social = (l: { url: string; host: string }) => {
    const key = SOCIAL_HOSTS.telegram.test(l.host) ? 'telegram' : SOCIAL_HOSTS.x.test(l.host) ? 'x' : null;
    if (key) links[key] ??= l.url;
    return key !== null;
  };
  for (const s of arr(info.socials)) {
    const l = read(s);
    if (l) social(l);
  }
  for (const w of arr(info.websites)) {
    const l = read(w);
    if (l && !social(l)) links.website ??= l.url;
  }
  return links;
}

export function parsePair(raw: unknown, now = Date.now()): TokenMarket | null {
  const p = obj(raw);
  const base = obj(p.baseToken);
  const address = typeof base.address === 'string' ? base.address : '';
  const pairAddress = typeof p.pairAddress === 'string' ? p.pairAddress : '';
  if (p.chainId !== 'solana' || !isSolanaAddress(address) || !isSolanaAddress(pairAddress)) return null;
  if (!TRUSTED_QUOTES.has(String(obj(p.quoteToken).address))) return null;
  const tx = obj(p.txns);
  const symbol = text(base.symbol, 20).replace(/^\$/, '') || 'UNKNOWN';
  return {
    address,
    name: text(base.name, 48) || symbol,
    symbol,
    logoUrl: httpsUrl(obj(p.info).imageUrl),
    pairAddress,
    pairUrl: `https://dexscreener.com/solana/${pairAddress}`,
    links: parseLinks(obj(p.info)),
    dexId: text(p.dexId, 24),
    priceUsd: positive(p.priceUsd),
    priceChange: windows(p.priceChange, num),
    volume: windows(p.volume, nonNeg),
    txns: { m5: txns(tx.m5), h1: txns(tx.h1), h6: txns(tx.h6), h24: txns(tx.h24) },
    liquidityUsd: nonNeg(obj(p.liquidity).usd),
    marketCap: positive(p.marketCap),
    fdv: positive(p.fdv),
    pairCreatedAt: positive(p.pairCreatedAt),
    fetchedAt: now,
  };
}

export interface DexOrders {
  paid: boolean;
  paidAt: number | null;
  boosts: number;
}

const byLiquidity = (a: TokenMarket, b: TokenMarket) => (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0);

export class DexScreener implements MarketProvider, DiscoverySource {
  readonly id = 'dexscreener';
  constructor(private http: HttpClient) {}

  private async pairs(path: string, ttl: number): Promise<TokenMarket[]> {
    const data = await this.http.json(BASE + path, { source: 'dexscreener', ttl });
    const list: unknown[] = Array.isArray(data) ? data : arr(obj(data).pairs);
    return list.map((p) => parsePair(p)).filter((p): p is TokenMarket => p !== null);
  }

  /** Deepest pool in which this token is the base asset. */
  async getToken(address: string): Promise<TokenMarket | null> {
    const pairs = await this.pairs(`/token-pairs/v1/solana/${address}`, 15_000);
    return pairs.filter((p) => p.address === address).sort(byLiquidity)[0] ?? null;
  }

  /** Every DEX this token trades on, e.g. "pumpswap" or "meteora". Served from the same cached answer as getToken. */
  async venues(address: string): Promise<string[]> {
    const pairs = await this.pairs(`/token-pairs/v1/solana/${address}`, 15_000);
    return [...new Set(pairs.filter((p) => p.address === address).map((p) => p.dexId))];
  }

  async getTokens(addresses: string[]): Promise<Map<string, TokenMarket>> {
    const out = new Map<string, TokenMarket>();
    for (let i = 0; i < addresses.length; i += BATCH) {
      const batch = addresses.slice(i, i + BATCH);
      const pairs = await this.pairs(`/tokens/v1/solana/${batch.join(',')}`, 15_000);
      for (const p of pairs.sort(byLiquidity)) if (!out.has(p.address)) out.set(p.address, p);
    }
    return out;
  }

  async resolve(input: ParsedInput): Promise<string> {
    if (input.kind === 'address') return input.address;
    const pairs = await this.pairs(`/latest/dex/pairs/solana/${input.pair}`, 60_000);
    if (pairs[0]) return pairs[0].address;
    // Some links carry the token address instead of the pair address.
    if (isSolanaAddress(input.pair)) return input.pair;
    const found = await this.pairs(`/latest/dex/search?q=${input.pair}`, 60_000);
    const match = found.find((p) => p.address.toLowerCase() === input.pair.toLowerCase());
    if (!match) throw new Error('DEX Screener does not know this link.');
    return match.address;
  }

  /** Whether the team paid DEX Screener for a token profile ("DEX paid") and how many boosts are active. */
  async orders(address: string): Promise<DexOrders> {
    const data = obj(await this.http.json(`${BASE}/orders/v1/solana/${address}`, { source: 'dexscreener', ttl: 300_000, expected: [404] }));
    // Older answers were a bare list of orders.
    const orders = (Array.isArray(data) ? data : arr(data.orders)).map(obj);
    const paid = orders.find((o) => o.type === 'tokenProfile' && o.status === 'approved');
    const boosts = arr(data.boosts).map(obj).reduce((n, b) => n + (nonNeg(b.amount) ?? 0), 0);
    return { paid: Boolean(paid), paidAt: paid ? positive(paid.paymentTimestamp) : null, boosts };
  }

  /** Other Solana tokens using the same ticker, each with its deepest trusted pool. */
  async sameSymbol(symbol: string): Promise<TokenMarket[]> {
    const found = await this.pairs(`/latest/dex/search?q=${encodeURIComponent(symbol)}`, 300_000);
    const out = new Map<string, TokenMarket>();
    for (const p of found.sort(byLiquidity)) if (p.symbol.toLowerCase() === symbol.toLowerCase() && !out.has(p.address)) out.set(p.address, p);
    return [...out.values()];
  }

  /** Promoted and recently updated Solana tokens. Being listed here is paid promotion, not a quality signal. */
  async discover(): Promise<string[]> {
    const results = await Promise.allSettled(
      ['/token-boosts/top/v1', '/token-boosts/latest/v1', '/token-profiles/latest/v1'].map((p) =>
        this.http.json(BASE + p, { source: 'dexscreener', ttl: 55_000 }),
      ),
    );
    const ok = results.filter((r) => r.status === 'fulfilled');
    if (!ok.length) throw (results[0] as PromiseRejectedResult).reason;
    const out = new Set<string>();
    for (const r of ok) {
      for (const item of arr(r.value)) {
        const o: Json = obj(item);
        if (o.chainId === 'solana' && typeof o.tokenAddress === 'string' && isSolanaAddress(o.tokenAddress)) out.add(o.tokenAddress);
      }
    }
    return [...out];
  }
}
