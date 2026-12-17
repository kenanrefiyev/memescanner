import type { Evidence, SecurityReport, SentimentReport, Technicals, TokenMarket } from '../../shared/types';
import type { Decision } from './decide';
import { pct } from '../../shared/format';

/**
 * Every sentence the built-in engine can say. Kept in one file so a second
 * language only needs a translated copy of it.
 */

const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) && !/^(RugCheck|DEX)/.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s);

export function shortReason(d: Decision): string {
  const first = (...kinds: Evidence['kind'][]) => d.evidence.find((e) => kinds.includes(e.kind))?.text;
  // Price behaviour says more about a BUY than "authorities revoked".
  const market = (kind: Evidence['kind']) => d.evidence.find((e) => e.kind === kind && ['trend', 'volume', 'buyers', 'sellers', 'rsi', 'stop'].includes(e.code))?.text;
  switch (d.recommendation) {
    case 'BUY':
      return market('bullish') ?? 'Entry conditions are satisfied';
    case 'AVOID':
      return first('risk') ?? 'Significant risks were found';
    case 'SELL':
      return (d.blocked ? first('risk') : d.evidence.find((e) => e.code === 'stop')?.text ?? market('bearish')) ?? 'The setup has broken down';
    case 'HOLD':
      return market('bearish') ?? first('missing') ?? first('risk') ?? 'No strong signal in either direction';
  }
}

export function describe(m: TokenMarket, s: SecurityReport, t: Technicals | null, sentiment: SentimentReport, d: Decision): string {
  const out: string[] = [];
  const day = m.priceChange.h24;
  const move = day === null ? 'has no 24h price change available' : Math.abs(day) < 1 ? 'is flat over 24 hours' : `is ${day > 0 ? 'up' : 'down'} ${pct(Math.abs(day)).replace('+', '')} over 24 hours`;
  const trend = { Bullish: 'in an uptrend', Bearish: 'in a downtrend', Neutral: 'moving sideways', Unknown: 'without a confirmed trend' }[d.trend];
  out.push(`${m.symbol} ${move} and ${trend}.`);

  const flow = d.evidence.find((e) => e.code === 'buyers' || e.code === 'sellers');
  const vol = d.evidence.find((e) => e.code === 'volume');
  if (flow) out.push(`${flow.text}${vol ? `, and ${lowerFirst(vol.text)}` : ''}.`);
  else if (vol) out.push(`${vol.text}.`);

  if (sentiment.communityUpPct !== null) out.push(`${sentiment.communityUpPct.toFixed(0)}% of CoinGecko community votes are positive.`);
  else if (sentiment.mentions === 0) out.push('No recent news mentions it.');

  const risk = d.evidence.find((e) => e.kind === 'risk') ?? d.evidence.find((e) => e.kind === 'missing');
  if (risk) out.push(`Biggest concern: ${lowerFirst(risk.text)}.`);

  out.push(
    {
      BUY: 'Entry conditions are met, but nothing is guaranteed.',
      SELL: 'The reasons to stay in the position no longer hold.',
      HOLD: 'There is no signal strong enough to justify a new action.',
      AVOID: 'The risks outweigh any potential setup.',
    }[d.recommendation],
  );
  return out.join(' ');
}
