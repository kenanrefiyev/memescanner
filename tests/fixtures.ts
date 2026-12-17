import type { SecurityReport, TokenMarket } from '../shared/types';

export const NOW = Date.UTC(2026, 11, 13, 12);
export const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';

export const market = (over: Partial<TokenMarket> = {}): TokenMarket => ({
  address: BONK, name: 'Test', symbol: 'TEST', logoUrl: null, pairAddress: BONK, pairUrl: '', dexId: 'orca', priceUsd: 1,
  priceChange: { m5: 0, h1: 1, h6: 4, h24: 10 },
  volume: { m5: 1, h1: 100, h6: 50_000, h24: 400_000 },
  txns: { m5: null, h1: { buys: 60, sells: 40 }, h6: { buys: 300, sells: 200 }, h24: { buys: 1000, sells: 800 } },
  liquidityUsd: 600_000, marketCap: 20_000_000, fdv: 20_000_000, pairCreatedAt: NOW - 90 * 86_400_000, fetchedAt: NOW, ...over,
});

export const security = (over: Partial<SecurityReport> = {}): SecurityReport => ({
  status: 'ok', sources: ['RugCheck'], mintAuthority: 'revoked', freezeAuthority: 'revoked', top10Pct: 18, largestHolderPct: 4,
  concentrationMayIncludePools: false, holderCount: 9000, lpLockedPct: 99, transferFeePct: 0, permanentDelegate: false, nonTransferable: false,
  rugged: false, insiderWallets: 0, risks: [], fetchedAt: NOW, ...over,
});
