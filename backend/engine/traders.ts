import { age, pct, usd } from '../../shared/format';
import type { Maybe, Recommendation, Trader } from '../../shared/types';

/** What a source knows about one wallet and one token. */
export interface TraderStats {
  wallet: string;
  buys: number;
  sells: number;
  buyUsd: number;
  sellUsd: number;
  /** Realized plus unrealized, only for purchases the source has seen. */
  pnlUsd: Maybe<number>;
  realizedUsd: Maybe<number>;
  /** Share of the purchases still held, 0 to 1. */
  heldShare: Maybe<number>;
  tags: string[];
  firstAt: Maybe<number>;
  lastAt: Maybe<number>;
}

export interface TradeRow {
  wallet: string;
  side: 'buy' | 'sell';
  tokens: number;
  usd: number;
  at: number;
}

const HOUR = 3_600_000;
const MIN_VOLUME = 50;
const MAX_TRADERS = 10;
const UNFAIR = /sniper|bundler|insider|dev|creator/i;
const ROBOT = /bot|arb|mev|sandwich/i;

/**
 * Average-cost profit per wallet. Tokens sold beyond what was bought inside the window came from
 * earlier purchases at an unknown price, so they are left out instead of being counted as profit.
 */
export function aggregate(trades: TradeRow[], priceUsd: Maybe<number>): TraderStats[] {
  const wallets = new Map<string, TraderStats & { held: number; cost: number; bought: number }>();
  for (const t of [...trades].sort((a, b) => a.at - b.at)) {
    let w = wallets.get(t.wallet);
    if (!w) {
      w = {
        wallet: t.wallet, buys: 0, sells: 0, buyUsd: 0, sellUsd: 0, pnlUsd: null, realizedUsd: 0, heldShare: null, tags: [],
        firstAt: t.at, lastAt: t.at, held: 0, cost: 0, bought: 0,
      };
      wallets.set(t.wallet, w);
    }
    w.lastAt = t.at;
    if (t.side === 'buy') {
      w.buys++;
      w.buyUsd += t.usd;
      w.held += t.tokens;
      w.bought += t.tokens;
      w.cost += t.usd;
    } else {
      w.sells++;
      w.sellUsd += t.usd;
      const matched = Math.min(t.tokens, w.held);
      if (matched > 0) {
        const cost = w.cost * (matched / w.held);
        w.realizedUsd = (w.realizedUsd ?? 0) + t.usd * (matched / t.tokens) - cost;
        w.cost -= cost;
        w.held -= matched;
      }
    }
  }
  return [...wallets.values()].map(({ held, cost, bought, ...w }) => {
    if (!bought) return { ...w, realizedUsd: null };
    const heldShare = held / bought;
    const open = heldShare < 1e-6 ? 0 : priceUsd === null ? null : held * priceUsd - cost;
    return { ...w, heldShare, pnlUsd: open === null ? null : (w.realizedUsd ?? 0) + open };
  });
}

const signed = (n: number) => `${n < 0 ? '-' : '+'}${usd(Math.abs(n))}`;

function isRobot(s: TraderStats): boolean {
  const total = s.buys + s.sells;
  const hours = s.firstAt !== null && s.lastAt !== null ? Math.max((s.lastAt - s.firstAt) / HOUR, 0.25) : 24;
  return s.tags.some((t) => ROBOT.test(t)) || total >= 100 || (total >= 10 && total / hours >= 12);
}

/** "follow" needs a realized profit and an open position; everything we cannot see counts against it. */
export function judge(s: TraderStats): Pick<Trader, 'verdict' | 'reason' | 'roiPct'> {
  const total = s.buys + s.sells;
  const roiPct = s.pnlUsd !== null && s.buyUsd > 0 ? (s.pnlUsd / s.buyUsd) * 100 : null;
  const is = (verdict: Trader['verdict'], reason: string) => ({ verdict, reason, roiPct });
  const unfair = s.tags.find((t) => UNFAIR.test(t));

  if (unfair) return is('avoid', `Tagged as ${unfair}: you cannot get the same entry`);
  if (isRobot(s)) return is('avoid', `Looks like a bot (${total} trades): too fast to copy`);
  if (!s.buys) return is('unclear', 'Only sold here, entry price unknown');
  if (s.pnlUsd === null || roiPct === null) return is('unclear', 'Result could not be calculated');
  if (s.buyUsd < 250) return is('unclear', `Only ${usd(s.buyUsd)} bought, too small to judge`);
  // Fees and spread alone put every fresh purchase slightly in the red.
  if (roiPct <= -3) return is('avoid', 'Losing money on this token');
  if (roiPct < 1) return is('unclear', 'About break-even so far');
  if (!s.sells || s.realizedUsd === null || s.realizedUsd <= 0) return is('unclear', 'Profit is only on paper, none taken yet');
  if (s.heldShare === null) return is('unclear', 'Unknown whether they still hold');
  if (s.heldShare < 0.25) return is('unclear', 'Already sold most of it, too late to follow');
  if (roiPct < 5) return is('unclear', 'Profit is too small to mean much');
  if (total < 4) return is('unclear', `Only ${total} trades, could be luck`);
  return is('follow', `Took profit and still holds ${Math.round(s.heldShare * 100)}% of the buys`);
}

const RANK = { follow: 0, unclear: 1, avoid: 1 } as const;
const gain = (t: Trader) => (t.pnlUsd !== null && t.pnlUsd >= 10 ? t.pnlUsd : 0);
export const shortWallet = (w: string) => `${w.slice(0, 4)}…${w.slice(-4)}`;

/** The token comes first: nobody is worth following into a token the engine rates AVOID or SELL. */
export function rankTraders(stats: TraderStats[], rec: Maybe<Recommendation>, now = Date.now()) {
  const badToken = rec === 'AVOID' || rec === 'SELL';
  const traders = stats
    .filter((s) => s.buyUsd + s.sellUsd >= MIN_VOLUME)
    .map((s): Trader => {
      const j = judge(s);
      const verdict = j.verdict === 'follow' && badToken ? 'unclear' : j.verdict;
      return {
        wallet: s.wallet, buys: s.buys, sells: s.sells, buyUsd: s.buyUsd, sellUsd: s.sellUsd, pnlUsd: s.pnlUsd, lastAt: s.lastAt,
        roiPct: j.roiPct, verdict, reason: verdict === j.verdict ? j.reason : `Profitable, but this token is rated ${rec}`,
      };
    })
    // Real winners first, then whoever moved the most money.
    .sort((a, b) => RANK[a.verdict] - RANK[b.verdict] || gain(b) - gain(a) || b.buyUsd + b.sellUsd - a.buyUsd - a.sellUsd)
    .slice(0, MAX_TRADERS);

  const best = traders[0]?.verdict === 'follow' ? traders[0] : null;
  const count = (v: Trader['verdict']) => traders.filter((t) => t.verdict === v).length;
  const advice = !traders.length
    ? 'No trader moved enough money in this period to be judged.'
    : badToken
      ? `Do not follow anyone into this token. MemeScanner rates it ${rec}.`
      : best
        ? `Best candidate: ${shortWallet(best.wallet)}, ${signed(best.pnlUsd!)} (${pct(best.roiPct!, 0)})${best.lastAt ? `, last trade ${age(Math.max(now - best.lastAt, 0))} ago` : ''}. One good token does not prove skill, so try it as a simulated buy first.`
        : `Nobody here is worth following now. ${count('avoid')} of ${traders.length} look like bots, insiders or losing wallets, ${count('unclear')} gave too little evidence.`;
  return { traders, pick: best?.wallet ?? null, advice };
}
