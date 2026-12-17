import type { NewsItem, SentimentReport, TokenMarket } from '../../shared/types';
import type { HttpClient } from '../http';
import { arr, nonNeg, obj, text } from '../sanitize';
import { newsForToken } from './news';

/** Public, documented sentiment sources only. No private groups and no scraping. */
export class SentimentService {
  constructor(private http: HttpClient) {}

  async get(market: TokenMarket, news: NewsItem[]): Promise<SentimentReport> {
    const [fearGreed, communityUpPct] = await Promise.all([this.fearGreed(), this.community(market)]);
    return { fearGreed, communityUpPct, mentions: newsForToken(news, market).length };
  }

  private async fearGreed(): Promise<SentimentReport['fearGreed']> {
    try {
      const data = obj(await this.http.json('https://api.alternative.me/fng/', { source: 'feargreed', ttl: 3_600_000 }));
      const row = obj(arr(data.data)[0]);
      const value = nonNeg(row.value);
      return value === null || value > 100 ? null : { value, label: text(row.value_classification, 30) };
    } catch {
      return null;
    }
  }

  private async community(market: TokenMarket): Promise<number | null> {
    // CoinGecko only tracks established tokens; asking about every new mint would burn the free quota.
    if ((market.marketCap ?? 0) < 5_000_000) return null;
    try {
      const data = await this.http.json(`https://api.coingecko.com/api/v3/coins/solana/contract/${market.address}`, {
        source: 'coingecko', ttl: 6 * 3_600_000, retries: 0, expected: [404],
      });
      const v = nonNeg(obj(data).sentiment_votes_up_percentage);
      // 0, 50 and 100 mean only one or two people voted today, which says nothing.
      return v !== null && v > 0 && v < 100 && v !== 50 ? v : null;
    } catch {
      return null;
    }
  }
}
