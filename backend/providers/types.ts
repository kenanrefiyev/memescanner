import type { AuthorityState, Candle, SecurityRisk, TokenMarket } from '../../shared/types';
import type { ParsedInput } from '../address';

/** Replace a data provider by implementing one of these and swapping it in `backend/service.ts`. */

export interface MarketProvider {
  readonly id: string;
  getToken(address: string): Promise<TokenMarket | null>;
  getTokens(addresses: string[]): Promise<Map<string, TokenMarket>>;
  resolve(input: ParsedInput): Promise<string>;
}

export interface DiscoverySource {
  readonly id: string;
  discover(): Promise<string[]>;
}

export interface CandleProvider {
  readonly id: string;
  getCandles(market: TokenMarket, timeframe: '15m' | '1h'): Promise<Candle[]>;
}

/** A partial answer. Fields a provider cannot verify stay undefined. */
export interface SecurityFacts {
  source: string;
  mintAuthority?: AuthorityState;
  freezeAuthority?: AuthorityState;
  top10Pct?: number;
  largestHolderPct?: number;
  concentrationMayIncludePools?: boolean;
  holderCount?: number;
  lpLockedPct?: number;
  transferFeePct?: number;
  permanentDelegate?: boolean;
  nonTransferable?: boolean;
  rugged?: boolean;
  insiderWallets?: number;
  creatorPct?: number;
  risks?: SecurityRisk[];
}

export interface SecurityProvider {
  readonly id: string;
  /** Returns null when the provider has nothing to say about this token. */
  inspect(address: string): Promise<SecurityFacts | null>;
}
