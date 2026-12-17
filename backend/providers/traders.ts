import { age } from '../../shared/format';
import type { TokenMarket } from '../../shared/types';
import { isSolanaAddress } from '../address';
import { aggregate, type TradeRow, type TraderStats } from '../engine/traders';
import type { HttpClient } from '../http';
import { errorText, type Logger } from '../log';
import { arr, nonNeg, num, obj, positive, text } from '../sanitize';

export interface TraderReport {
  source: string;
  scope: string;
  stats: TraderStats[];
}

/** Sides are read from the token addresses, because a pool may list the token as its quote. */
export function parseTrades(data: unknown, token: string): TradeRow[] {
  const out: TradeRow[] = [];
  for (const row of arr(obj(data).data)) {
    const a = obj(obj(row).attributes);
    const side = a.to_token_address === token ? 'buy' : a.from_token_address === token ? 'sell' : null;
    const tokens = positive(side === 'buy' ? a.to_token_amount : a.from_token_amount);
    const usd = positive(a.volume_in_usd);
    const at = typeof a.block_timestamp === 'string' ? Date.parse(a.block_timestamp) : NaN;
    const wallet = a.tx_from_address;
    if (!side || !tokens || !usd || !Number.isFinite(at) || typeof wallet !== 'string' || !isSolanaAddress(wallet) || a.is_anomalous === true) continue;
    out.push({ wallet, side, tokens, usd, at });
  }
  return out;
}

export function parseBirdeye(data: unknown): TraderStats[] {
  return arr(obj(obj(data).data).items).map(obj).flatMap((x) => {
    const wallet = x.owner;
    if (typeof wallet !== 'string' || !isSolanaAddress(wallet)) return [];
    const bought = positive(x.volumeBuy);
    const held = nonNeg(x.holdVolume);
    const seconds = (v: unknown) => {
      const s = positive(v);
      return s === null ? null : s * 1000;
    };
    return [{
      wallet,
      buys: nonNeg(x.tradeBuy) ?? 0,
      sells: nonNeg(x.tradeSell) ?? 0,
      buyUsd: nonNeg(x.volumeBuyUSD) ?? 0,
      sellUsd: nonNeg(x.volumeSellUSD) ?? 0,
      pnlUsd: num(x.totalPnl),
      realizedUsd: num(x.realizedPnl),
      heldShare: held === null || bought === null ? null : Math.min(held / bought, 1),
      tags: arr(x.tags).map((t) => text(t, 30)).filter(Boolean),
      firstAt: seconds(x.firstTradeUnixTime),
      lastAt: seconds(x.lastTradeUnixTime),
    }];
  });
}

/** Birdeye when the user added a key, otherwise the public trade list of the main pool. */
export class TraderService {
  constructor(private http: HttpClient, private birdeyeKey: () => string | undefined, private log: Logger) {}

  async get(market: TokenMarket): Promise<TraderReport> {
    const key = this.birdeyeKey();
    if (key) {
      try {
        const data = await this.http.json(
          `https://public-api.birdeye.so/defi/v2/tokens/top_traders?address=${market.address}&time_frame=24h&sort_by=total_pnl&sort_type=desc&offset=0&limit=10`,
          { source: 'birdeye', ttl: 600_000, retries: 0, init: { headers: { 'x-api-key': key, 'x-chain': 'solana' } } },
        );
        const stats = parseBirdeye(data);
        if (stats.length) return { source: 'Birdeye', scope: 'Last 24 hours', stats };
      } catch (err) {
        this.log.warn('birdeye traders unavailable', errorText(err));
      }
    }
    const data = await this.http.json(`https://api.geckoterminal.com/api/v2/networks/solana/pools/${market.pairAddress}/trades`, {
      source: 'geckoterminal', ttl: 180_000, expected: [404],
    });
    const trades = parseTrades(data, market.address);
    const times = trades.map((t) => t.at);
    const scope = trades.length ? `Last ${trades.length} trades, ${age(Math.max(...times) - Math.min(...times))}` : 'No recent trades';
    return { source: 'GeckoTerminal', scope, stats: aggregate(trades, market.priceUsd) };
  }
}
