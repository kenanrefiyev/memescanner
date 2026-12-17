import type { Candle, ChartTimeframe, TokenMarket } from '../../shared/types';
import { isSolanaAddress } from '../address';
import type { HttpClient } from '../http';
import { arr, nonNeg, num, obj, positive } from '../sanitize';
import type { CandleProvider, DiscoverySource, SecurityFacts, SecurityProvider } from './types';

const BASE = 'https://api.geckoterminal.com/api/v2/networks/solana';

const authority = (v: unknown) => (v === 'no' ? 'revoked' : v === 'yes' ? 'active' : 'unknown') as 'revoked' | 'active' | 'unknown';

export function parseCandles(data: unknown): Candle[] {
  const list = arr(obj(obj(obj(data).data).attributes).ohlcv_list);
  const seen = new Set<number>();
  const out: Candle[] = [];
  for (const row of list) {
    const [time, open, high, low, close, volume] = arr(row).map(num);
    if (!time || !open || !high || !low || !close || open <= 0 || low <= 0 || close <= 0 || high < low || seen.has(time)) continue;
    seen.add(time);
    out.push({ time, open, high, low, close, volume: volume ?? 0 });
  }
  return out.sort((a, b) => a.time - b.time);
}

export class GeckoTerminal implements CandleProvider, DiscoverySource, SecurityProvider {
  readonly id = 'geckoterminal';
  constructor(private http: HttpClient) {}

  async getCandles(market: TokenMarket, timeframe: '15m' | '1h'): Promise<Candle[]> {
    const path = timeframe === '15m' ? 'minute?aggregate=15' : 'hour?aggregate=1';
    const data = await this.http.json(
      `${BASE}/pools/${market.pairAddress}/ohlcv/${path}&limit=120&currency=usd&token=${market.address}`,
      { source: 'geckoterminal', ttl: timeframe === '15m' ? 180_000 : 420_000, expected: [404] },
    );
    return parseCandles(data);
  }

  /** Candles for the live chart. Kept short-lived; the chart merges live prices into the newest one. */
  async getChartCandles(market: TokenMarket, timeframe: ChartTimeframe): Promise<Candle[]> {
    const path = { '1m': 'minute?aggregate=1', '5m': 'minute?aggregate=5', '15m': 'minute?aggregate=15', '1h': 'hour?aggregate=1', '4h': 'hour?aggregate=4' }[timeframe];
    const data = await this.http.json(
      `${BASE}/pools/${market.pairAddress}/ohlcv/${path}&limit=300&currency=usd&token=${market.address}`,
      { source: 'geckoterminal', ttl: timeframe === '1m' ? 25_000 : 45_000, expected: [404] },
    );
    return parseCandles(data);
  }

  async discover(): Promise<string[]> {
    const data = await this.http.json(`${BASE}/trending_pools?page=1`, { source: 'geckoterminal', ttl: 170_000 });
    const out = new Set<string>();
    for (const pool of arr(obj(data).data)) {
      const id = obj(obj(obj(obj(pool).relationships).base_token).data).id;
      const address = typeof id === 'string' ? id.replace(/^solana_/, '') : '';
      if (isSolanaAddress(address)) out.add(address);
    }
    return [...out];
  }

  async inspect(address: string): Promise<SecurityFacts | null> {
    const data = await this.http.json(`${BASE}/tokens/${address}/info`, { source: 'geckoterminal', ttl: 1_800_000, expected: [404] });
    const a = obj(obj(obj(data).data).attributes);
    if (!a.address) return null;
    const holders = obj(a.holders);
    const top10 = nonNeg(obj(holders.distribution_percentage).top_10);
    return {
      source: 'GeckoTerminal',
      mintAuthority: authority(a.mint_authority),
      freezeAuthority: authority(a.freeze_authority),
      top10Pct: top10 ?? undefined,
      concentrationMayIncludePools: top10 === null ? undefined : true,
      holderCount: positive(holders.count) ?? undefined,
    };
  }
}
