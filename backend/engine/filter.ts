import type { TokenMarket } from '../../shared/types';

/** Cheap checks on data we already have. Only tokens that pass are worth a security lookup or an AI request. */

export interface FilterLimits {
  minLiquidityUsd: number;
  minVolumeUsd: number;
}

const MIN_AGE_MS = 3_600_000;
const MIN_TRADES = 100;

/** Majors, stablecoins, wrapped and staked assets are not memecoins. */
const NOT_MEME = /^(w?sol|usd[a-z0-9]{0,3}|[a-z]{1,4}usd|eurc|w?btc|cbbtc|w?eth|\w{1,6}sol|jup|ray|orca|pyth|jto|hnt|render)$/i;

export function rejectReason(m: TokenMarket, limits: FilterLimits, now = Date.now()): string | null {
  if (NOT_MEME.test(m.symbol)) return 'not a memecoin';
  if (m.priceUsd === null) return 'no price';
  if (m.liquidityUsd === null || m.liquidityUsd < limits.minLiquidityUsd) return 'low liquidity';
  if (m.volume.h24 === null || m.volume.h24 < limits.minVolumeUsd) return 'low volume';
  if (m.pairCreatedAt !== null && now - m.pairCreatedAt < MIN_AGE_MS) return 'too new';
  if (!m.txns.h24 || m.txns.h24.buys + m.txns.h24.sells < MIN_TRADES) return 'too few trades';
  if (m.priceChange.h24 !== null && m.priceChange.h24 < -60) return 'collapsed';
  return null;
}

/** Orders qualified tokens so the limited number of deep analyses goes to the most promising ones. */
export function interest(m: TokenMarket): number {
  const flow = m.txns.h6;
  const share = flow && flow.buys + flow.sells >= 20 ? flow.buys / (flow.buys + flow.sells) : 0.5;
  const trend = Math.max(-1, Math.min(1, (m.priceChange.h6 ?? 0) / 20));
  const overheated = (m.priceChange.h24 ?? 0) > 300 ? 1 : 0;
  return Math.log10((m.liquidityUsd ?? 0) + 1) + 0.6 * Math.log10((m.volume.h24 ?? 0) + 1) + 3 * (share - 0.5) + trend - overheated;
}
