import type {
  Evidence, Recommendation, RiskLevel, SecurityReport, SentimentReport, Settings, Technicals, TokenMarket, Trend,
} from '../../shared/types';
import { age, pct, price, usd } from '../../shared/format';

/**
 * Deterministic decision engine. Same inputs, same answer; no AI involved.
 *
 *  1. `flags`   - disqualifying findings. Any single one means AVOID (or SELL when a position is open).
 *  2. `score`   - 0-100, starts at 50 and moves with trend, momentum, volume, order flow and liquidity.
 *  3. BUY gates - a high score is not enough: the security checks must have actually been answered.
 */

export interface DecisionInput {
  market: TokenMarket;
  security: SecurityReport;
  technicals: Technicals | null;
  sentiment: SentimentReport;
  sensitivity: Settings['riskSensitivity'];
  minLiquidityUsd: number;
  /** Present when the user holds a simulated position in this token. */
  position: { invalidationPrice: number | null } | null;
  now: number;
}

export interface Decision {
  recommendation: Recommendation;
  confidence: number;
  score: number;
  risk: RiskLevel;
  trend: Trend;
  evidence: Evidence[];
  entry: string;
  invalidation: string;
  invalidationPrice: number | null;
  /** True when a disqualifying finding decided the outcome. */
  blocked: boolean;
}

const PROFILE = {
  conservative: { buy: 76, top10: 35, largest: 12, maxRisk: 'Medium' },
  balanced: { buy: 70, top10: 45, largest: 18, maxRisk: 'High' },
  aggressive: { buy: 64, top10: 55, largest: 25, maxRisk: 'High' },
} as const;

const RISK_ORDER: RiskLevel[] = ['Low', 'Medium', 'High', 'Extreme'];
const SELL_SCORE = 36;
const FLOOR_LIQUIDITY = 5_000;
const STALE_MARKET_MS = 5 * 60_000;
const HOUR = 3_600_000;

export function decide(input: DecisionInput): Decision {
  const { market: m, security: s, technicals: t, sentiment, position, now } = input;
  const profile = PROFILE[input.sensitivity];
  const evidence: Evidence[] = [];
  const add = (kind: Evidence['kind'], code: string, text: string) => evidence.push({ kind, code, text });

  let flags = 0;
  const flag = (code: string, text: string) => {
    flags++;
    add('risk', code, text);
  };
  let score = 50;
  let riskPoints = 0;
  const ageMs = m.pairCreatedAt ? now - m.pairCreatedAt : null;

  // --- Security ---------------------------------------------------------------------------------
  if (s.rugged) flag('rugged', 'RugCheck marks this token as rugged');
  if (s.mintAuthority === 'active') flag('mint', 'Mint authority is active: new supply can be created at any time');
  if (s.freezeAuthority === 'active') flag('freeze', 'Freeze authority is active: holders can be blocked from selling');
  if (s.nonTransferable) flag('nontransferable', 'The token cannot be transferred');
  if (s.permanentDelegate) flag('delegate', 'A permanent delegate can move tokens out of any wallet');
  if (s.transferFeePct !== null && s.transferFeePct > 5) flag('fee', `Every transfer is taxed ${s.transferFeePct.toFixed(1)}%`);
  for (const r of s.risks.filter((r) => r.level === 'danger').slice(0, 3)) flag('rugcheck', `RugCheck: ${r.name}`);
  for (const r of s.risks.filter((r) => r.level === 'warn').slice(0, 2)) {
    add('risk', 'rugcheck-warn', `RugCheck warning: ${r.name}`);
    riskPoints++;
  }

  if (s.mintAuthority === 'revoked' && s.freezeAuthority === 'revoked') {
    add('bullish', 'authorities', 'Mint and freeze authority are revoked');
  }
  if (s.mintAuthority === 'unknown') add('missing', 'mint-unknown', 'Mint authority could not be verified');
  if (s.freezeAuthority === 'unknown') add('missing', 'freeze-unknown', 'Freeze authority could not be verified');

  if (s.top10Pct === null) {
    add('missing', 'holders-unknown', 'Holder concentration is unavailable');
    riskPoints++;
  } else {
    const note = s.concentrationMayIncludePools ? ' (may include pools)' : '';
    const text = `Top 10 wallets hold ${s.top10Pct.toFixed(0)}%${note}`;
    // A figure that includes pools or exchanges overstates concentration, so it never disqualifies alone.
    if (s.top10Pct > profile.top10 && !s.concentrationMayIncludePools) flag('top10', text);
    else if (s.top10Pct > profile.top10 * 0.65) {
      add('risk', 'top10', text);
      riskPoints += s.top10Pct > profile.top10 ? 2 : 1;
    } else add('bullish', 'distribution', text);
  }
  if (s.largestHolderPct !== null && s.largestHolderPct > profile.largest) {
    flag('whale', `One unlabelled wallet holds ${s.largestHolderPct.toFixed(0)}% of the supply`);
  }
  // On older tokens years of ordinary transfers look like linked wallets, so the figure means nothing there.
  if (s.insiderWallets !== null && s.insiderWallets >= 20 && (ageMs === null || ageMs < 30 * 24 * HOUR)) {
    add('risk', 'insiders', `${s.insiderWallets} linked insider wallets were detected`);
    riskPoints++;
    score -= 5;
  }

  if (s.lpLockedPct === null) {
    add('missing', 'lp-unknown', 'Liquidity lock could not be verified');
    if ((m.liquidityUsd ?? 0) < 500_000) riskPoints++;
  } else if (s.lpLockedPct < 50) {
    const text = `Only ${s.lpLockedPct.toFixed(0)}% of pool liquidity is locked`;
    if (ageMs !== null && ageMs < 14 * 24 * HOUR) flag('lp', text);
    else {
      add('risk', 'lp', text);
      riskPoints++;
    }
  }

  // --- Liquidity and activity -------------------------------------------------------------------
  if (m.liquidityUsd === null) {
    add('missing', 'liquidity-unknown', 'Liquidity is unavailable');
    riskPoints += 2;
  } else if (m.liquidityUsd < FLOOR_LIQUIDITY) flag('liquidity', `Liquidity is only ${usd(m.liquidityUsd)}: selling may be impossible`);
  else if (m.liquidityUsd < input.minLiquidityUsd) {
    add('risk', 'liquidity', `Thin liquidity: ${usd(m.liquidityUsd)}`);
    score -= 10;
    riskPoints += 2;
  } else if (m.liquidityUsd >= 250_000) {
    add('bullish', 'liquidity', `Healthy liquidity: ${usd(m.liquidityUsd)}`);
    score += 5;
  }

  const vol = m.volume.h24;
  if (vol !== null && m.liquidityUsd) {
    const turnover = vol / m.liquidityUsd;
    if (turnover > 60) {
      add('risk', 'wash', `24h volume is ${turnover.toFixed(0)}x liquidity, a pattern typical of wash trading`);
      score -= 10;
      riskPoints += 2;
    }
  }
  if (vol === null) add('missing', 'volume-unknown', 'Trading volume is unavailable');

  const day = m.txns.h24;
  if (day && day.buys >= 100 && day.sells < day.buys * 0.04) {
    flag('honeypot', `${day.buys} buys but only ${day.sells} sells in 24h: selling may be blocked`);
  }
  const flow = m.txns.h1 && m.txns.h1.buys + m.txns.h1.sells >= 20 ? m.txns.h1 : m.txns.h6;
  if (flow && flow.buys + flow.sells >= 20) {
    const share = (flow.buys / (flow.buys + flow.sells)) * 100;
    if (share >= 55) {
      add('bullish', 'buyers', `Buyers are more active: ${share.toFixed(0)}% of recent trades are buys`);
      score += 8;
    } else if (share <= 45) {
      add('bearish', 'sellers', `Sellers are more active: ${(100 - share).toFixed(0)}% of recent trades are sells`);
      score -= share <= 38 ? 10 : 6;
    }
  } else add('missing', 'flow-unknown', 'Too few recent trades to judge buying pressure');

  // --- Price behaviour --------------------------------------------------------------------------
  const d1 = m.priceChange.h24;
  if (d1 !== null && d1 <= -60) flag('crash', `The price collapsed ${pct(d1, 0)} in 24 hours`);

  const fresh = t !== null && t.lastCandleAt !== null && now - t.lastCandleAt < 3 * HOUR;
  const usable = t !== null && fresh && t.candles >= 31;
  let trend: Trend = 'Unknown';
  let distribution = false;
  if (!t || t.candles < 31) add('missing', 'history', 'Not enough price history for a trend analysis');
  else if (!fresh) add('missing', 'stale-candles', 'The latest chart data is stale');
  if (t && usable) {
    trend = t.trend;
    if (trend === 'Bullish') {
      add('bullish', 'trend', 'Uptrend confirmed by moving averages');
      score += 12;
    } else if (trend === 'Bearish') {
      add('bearish', 'trend', 'Downtrend: price is below its moving averages');
      score -= 14;
    }
    if (t.rsi !== null) {
      const r = t.rsi.toFixed(0);
      if (t.rsi >= 80) {
        add('risk', 'rsi', `Heavily overbought (RSI ${r}): a pullback is likely`);
        score -= 14;
      } else if (t.rsi >= 70) {
        add('bearish', 'rsi', `Overbought (RSI ${r})`);
        score -= 6;
      } else if (t.rsi >= 50) {
        add('bullish', 'rsi', `Momentum is healthy (RSI ${r})`);
        score += 6;
      } else if (t.rsi <= 30) {
        add('bearish', 'rsi', `Oversold (RSI ${r}) with no confirmed reversal`);
        score -= 4;
      }
    }
    if (t.volumeChangePct !== null) {
      const falling = (t.momentumPct ?? 0) < -1;
      if (t.volumeChangePct >= 25) {
        add(falling ? 'bearish' : 'bullish', 'volume', `${falling ? 'Volume is rising while the price falls' : 'Volume is increasing'} (${pct(t.volumeChangePct, 0)})`);
        score += falling ? -8 : 8;
        distribution = falling;
      } else if (t.volumeChangePct <= -40) {
        add('bearish', 'volume', `Volume is fading (${pct(t.volumeChangePct, 0)})`);
        score -= 5;
      }
    }
    if (t.momentumPct !== null) {
      if (t.momentumPct >= 2 && t.momentumPct <= 40) score += 6;
      else if (t.momentumPct > 40) {
        add('risk', 'parabolic', `Price jumped ${pct(t.momentumPct, 0)} within six candles: high chance of buying the top`);
        score -= 8;
        riskPoints++;
      } else if (t.momentumPct <= -4) score -= 7;
    }
    if (t.atrPct !== null && t.atrPct > 12) {
      add('risk', 'volatility', `Extreme volatility: ${t.atrPct.toFixed(0)}% average range per candle`);
      riskPoints++;
    }
  }

  if (ageMs === null) {
    add('missing', 'age-unknown', 'Token age is unavailable');
    riskPoints++;
  } else if (ageMs < 24 * HOUR) {
    add('risk', 'age', `Very new: trading for ${age(ageMs)}`);
    riskPoints += 2;
    score -= 6;
  } else if (ageMs < 7 * 24 * HOUR) {
    add('risk', 'age', `New token: trading for ${age(ageMs)}`);
    riskPoints++;
  }

  if (sentiment.fearGreed && sentiment.fearGreed.value <= 20) {
    add('bearish', 'market-fear', `The wider crypto market is in extreme fear (${sentiment.fearGreed.value}/100)`);
    score -= 3;
  }

  const marketStale = now - m.fetchedAt > STALE_MARKET_MS;
  if (m.priceUsd === null) add('missing', 'price-unknown', 'The current price is unavailable');
  if (marketStale) add('missing', 'stale-market', 'Market data is stale');
  if (s.status === 'unavailable') riskPoints += 2;

  score = Math.max(0, Math.min(100, Math.round(score)));

  // Memecoins never get "Low" unless they are deep, old and fully verified.
  let risk: RiskLevel = flags ? 'Extreme' : riskPoints >= 3 ? 'High' : 'Medium';
  if (risk === 'Medium' && riskPoints === 0 && s.status === 'ok' && (m.liquidityUsd ?? 0) > 2_000_000 && (ageMs ?? 0) > 180 * 24 * HOUR) risk = 'Low';

  // --- Decision ---------------------------------------------------------------------------------
  const securityAnswered =
    s.mintAuthority === 'revoked' && s.freezeAuthority === 'revoked' && s.top10Pct !== null && s.top10Pct <= profile.top10 && s.status !== 'unavailable';
  const canBuy =
    flags === 0 && usable && trend === 'Bullish' && !distribution && securityAnswered && !marketStale && m.priceUsd !== null &&
    m.liquidityUsd !== null && m.liquidityUsd >= input.minLiquidityUsd &&
    RISK_ORDER.indexOf(risk) <= RISK_ORDER.indexOf(profile.maxRisk);
  const stopHit = Boolean(position?.invalidationPrice && m.priceUsd !== null && !marketStale && m.priceUsd < position.invalidationPrice);

  let recommendation: Recommendation;
  if (position && (flags > 0 || stopHit || (usable && score <= SELL_SCORE))) {
    recommendation = 'SELL';
    if (stopHit) add('bearish', 'stop', `Price fell below your invalidation level of ${price(position.invalidationPrice)}`);
  } else if (flags > 0) recommendation = 'AVOID';
  else if (canBuy && score >= profile.buy) recommendation = 'BUY';
  else recommendation = 'HOLD';

  // --- Levels: only ever taken from observed candles --------------------------------------------
  const support = usable ? t!.support : null;
  const resistance = usable ? t!.resistance : null;
  const { entry, invalidation, invalidationPrice } = levels(recommendation, support, resistance, flags > 0);

  return {
    recommendation, score, risk, trend, evidence, entry, invalidation, invalidationPrice,
    blocked: flags > 0,
    confidence: confidence({ recommendation, score, flags, buyAt: profile.buy, stopHit, completeness: completeness(input, usable, marketStale) }),
  };
}

export function levels(rec: Recommendation, support: number | null, resistance: number | null, blocked: boolean) {
  const none = null as number | null;
  if (rec === 'AVOID') {
    return { entry: 'No entry. The risks listed here outweigh any price action.', invalidation: 'Reassess only if the flagged risks are verifiably resolved.', invalidationPrice: none };
  }
  if (rec === 'SELL') {
    return {
      entry: 'No new entry. Consider closing or reducing the simulated position.',
      invalidation: blocked ? 'Reassess only if the flagged risks are verifiably resolved.' : resistance ? `A close back above ${price(resistance)} would weaken this signal.` : 'A confirmed return to an uptrend would weaken this signal.',
      invalidationPrice: none,
    };
  }
  const breakout = resistance ? `a close above ${price(resistance)}` : null;
  const pullback = support ? `a pullback that holds ${price(support)}` : null;
  const setups = [pullback, breakout].filter(Boolean).join(' or ');
  if (rec === 'BUY') {
    return {
      entry: setups ? `Look for ${setups}.` : 'No clear price level was found. Wait for a small pullback or breakout confirmation.',
      invalidation: support ? `If the price drops below ${price(support)}.` : 'If the uptrend breaks. No reliable support level was found.',
      invalidationPrice: support,
    };
  }
  return {
    entry: setups ? `No action yet. Watch for ${setups}.` : 'No action yet. Wait for a clearer setup.',
    invalidation: support ? `The neutral view fails if the price drops below ${price(support)}.` : 'No reliable support level was found.',
    invalidationPrice: support,
  };
}

/** Share of the checks that were actually answered, 0-1. */
function completeness({ market: m, security: s, technicals: t, sentiment }: DecisionInput, usable: boolean, stale: boolean): number {
  const checks = [
    m.priceUsd !== null && !stale, m.liquidityUsd !== null, m.volume.h24 !== null, m.txns.h1 !== null, m.pairCreatedAt !== null,
    s.mintAuthority !== 'unknown', s.freezeAuthority !== 'unknown', s.top10Pct !== null, s.lpLockedPct !== null, s.rugged !== null,
    usable, usable && t!.support !== null, sentiment.communityUpPct !== null || sentiment.mentions > 0,
  ];
  return checks.filter(Boolean).length / checks.length;
}

/**
 * How strong and complete the evidence behind the recommendation is. It is shown as "confidence"
 * but must never be read, or worded, as a chance of making money. Capped at 95.
 */
function confidence(x: { recommendation: Recommendation; score: number; flags: number; buyAt: number; stopHit: boolean; completeness: number }): number {
  let strength: number;
  if (x.flags > 0) strength = Math.min(0.6 + x.flags * 0.15, 1);
  else if (x.recommendation === 'BUY') strength = 0.6 + (0.4 * (x.score - x.buyAt)) / Math.max(100 - x.buyAt, 1);
  else if (x.recommendation === 'SELL') strength = x.stopHit ? 0.85 : 0.6 + (0.4 * (SELL_SCORE - x.score)) / SELL_SCORE;
  // HOLD is strongest in the middle of the range and weakest right next to a BUY or SELL.
  else strength = 0.75 - 0.35 * Math.min(Math.abs(x.score - 50) / 25, 1);
  const value = (x.flags > 0 ? 0.8 : 0.6) * strength + (x.flags > 0 ? 0.2 : 0.4) * x.completeness;
  return Math.round(Math.min(value * 100, 95));
}
