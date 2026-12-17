import type { PumpReport, PumpTrigger, Recommendation, SafetyCheck, SecurityReport, SmartMoneyTrade, TokenMarket } from '../../shared/types';
import { age, price, usd } from '../../shared/format';
import type { DexOrders } from '../providers/dexscreener';
import { isPumpFunMint } from './feed';

/**
 * Everything the user sees about a pump.fun coin: why it showed up (triggers), the checks done
 * before any advice (safety), and a short verdict in plain words. Pure: same input, same output.
 *
 * The checks always run first. A single failed check turns the verdict into "skip", whatever the
 * triggers or the chart say.
 */

export interface PumpInput {
  market: TokenMarket;
  security: SecurityReport;
  /** DEX ids this coin trades on. Null when the lookup failed. */
  venues: string[] | null;
  orders: DexOrders | null;
  /** Other coins with the same ticker. Null when the lookup failed. */
  sameSymbol: TokenMarket[] | null;
  graduatedAt: number | null;
  trades: SmartMoneyTrade[];
  minHolders: number;
  recommendation: Recommendation;
  /** One line from the rule engine on why it is not a BUY, or what supports it. */
  reason: string;
  invalidationPrice: number | null;
  now: number;
}

const HOUR = 3_600_000;
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

/** Last move of each tracked wallet in this coin, newest first. */
export function lastMoves(trades: SmartMoneyTrade[]): SmartMoneyTrade[] {
  const by = new Map<string, SmartMoneyTrade>();
  for (const t of [...trades].sort((a, b) => a.at - b.at)) by.set(t.wallet, t);
  return [...by.values()].sort((a, b) => b.at - a.at);
}

export function pumpTriggers(x: PumpInput): PumpTrigger[] {
  const { market: m, security: s, now } = x;
  const out: PumpTrigger[] = [];
  const graduated = x.graduatedAt !== null || (x.venues ?? [m.dexId]).includes('pumpswap');
  if (graduated) {
    const when = x.graduatedAt !== null ? ` ${age(now - x.graduatedAt)} ago` : '';
    out.push({ kind: 'graduated', text: `Graduated from pump.fun${when}`, at: x.graduatedAt });
  }
  const buys = lastMoves(x.trades).filter((t) => t.side === 'buy' && now - t.at < 24 * HOUR);
  if (buys.length) {
    const names = buys.slice(0, 2).map((t) => t.name).join(' and ');
    const value = buys.reduce((n, t) => n + (t.usd ?? 0), 0);
    out.unshift({ kind: 'smartMoney', text: `${names} bought${value > 0 ? ` ${usd(value)}` : ''}`, at: buys[0]!.at });
  }
  if (s.holderCount !== null && s.holderCount >= x.minHolders) {
    out.push({ kind: 'holders', text: `${s.holderCount.toLocaleString('en-US')} holders`, at: null });
  }
  if (x.orders?.paid) out.push({ kind: 'dexPaid', text: 'DEX paid', at: x.orders.paidAt });
  const hourTrades = m.txns.h1 ? m.txns.h1.buys + m.txns.h1.sells : 0;
  if (m.links?.x && ((x.orders?.boosts ?? 0) > 0 || hourTrades >= 500)) {
    out.push({ kind: 'xBuzz', text: (x.orders?.boosts ?? 0) > 0 ? 'Being pushed on X and DEX Screener' : 'Busy X community (estimate)', at: null });
  }
  return out;
}

export function safetyChecks(x: PumpInput): SafetyCheck[] {
  const { market: m, security: s } = x;
  const out: SafetyCheck[] = [];
  const add = (id: string, status: SafetyCheck['status'], title: string, plain: string) => out.push({ id, status, title, plain });

  // 1. Is it really a pump.fun coin?
  const onPump = x.venues ? x.venues.some((v) => v === 'pumpfun' || v === 'pumpswap') : null;
  if (!isPumpFunMint(m.address)) add('origin', 'fail', 'Not a pump.fun coin', 'This coin was not launched on pump.fun.');
  else if (onPump || x.graduatedAt !== null) add('origin', 'pass', 'Real pump.fun coin', 'It was launched on pump.fun and trades there.');
  else if (onPump === false) add('origin', 'warn', 'No pump.fun pool', 'The address looks like pump.fun, but it does not trade on pump.fun or PumpSwap.');
  else add('origin', 'unknown', 'Origin not confirmed', 'Could not confirm where this coin trades.');

  // 2. Copycats: same ticker, much bigger coin elsewhere.
  if (x.sameSymbol === null) add('copycat', 'unknown', 'Copycat check failed', `Could not check other coins named $${m.symbol}. Compare the address before buying.`);
  else {
    const others = x.sameSymbol.filter((o) => o.address !== m.address);
    const ours = m.liquidityUsd ?? 0;
    // A pool that is as big as the whole coin, or that nobody trades, is inflated and proves nothing.
    const credible = (o: TokenMarket) => {
      const liq = o.liquidityUsd ?? 0;
      const cap = o.marketCap ?? o.fdv;
      return cap !== null && liq <= cap * 0.8 && (o.volume.h24 ?? 0) >= liq * 0.05;
    };
    const bigger = others.find((o) => credible(o) && (o.liquidityUsd ?? 0) >= 20_000 && (o.liquidityUsd ?? 0) > 3 * ours && (o.volume.h24 ?? 0) > (m.volume.h24 ?? 0));
    if (bigger) add('copycat', 'fail', 'Possible copycat', `A bigger coin also called $${m.symbol} exists (${short(bigger.address)}, ${usd(bigger.liquidityUsd)} in its pool). This one may be a copy.`);
    else if (others.length) add('copycat', 'pass', 'The original', `${others.length} other coin${others.length === 1 ? '' : 's'} use $${m.symbol}, but this is the biggest one. Always buy by address, not by name.`);
    else add('copycat', 'pass', 'No copycats', `No other coin uses the name $${m.symbol}.`);
  }

  // 3. Can the team print coins or freeze wallets?
  if (s.mintAuthority === 'active' || s.freezeAuthority === 'active') {
    add('authorities', 'fail', 'Team still has control', s.mintAuthority === 'active' ? 'The team can create new coins at any time and make yours worth less.' : 'The team can freeze wallets, so you might not be able to sell.');
  } else if (s.mintAuthority === 'revoked' && s.freezeAuthority === 'revoked') add('authorities', 'pass', 'No hidden controls', 'Nobody can create extra coins or freeze your wallet.');
  else add('authorities', 'unknown', 'Controls not verified', 'Could not check whether the team can create coins or freeze wallets.');

  // 4. Can people actually sell?
  const day = m.txns.h24;
  if (day && day.buys >= 100 && day.sells < day.buys * 0.04) add('sells', 'fail', 'Selling may be blocked', `${day.buys} buys but only ${day.sells} sells today. This is how honeypots look.`);
  else if (day && day.sells >= 10) add('sells', 'pass', 'People can sell', `${day.sells.toLocaleString('en-US')} sells today, so selling works.`);
  else add('sells', 'unknown', 'Too few sells to tell', 'Not enough sells yet to prove that selling works.');

  // 5-6. Whales.
  if (s.largestHolderPct === null) add('whale', 'unknown', 'Biggest wallet unknown', 'Could not see who holds the most coins.');
  else if (s.largestHolderPct > 15) add('whale', 'fail', 'One wallet holds too much', `One wallet owns ${s.largestHolderPct.toFixed(1)}%. If it sells, the price can crash.`);
  else if (s.largestHolderPct > 8) add('whale', 'warn', 'A big wallet', `The biggest wallet owns ${s.largestHolderPct.toFixed(1)}%. Keep an eye on it.`);
  else add('whale', 'pass', 'No giant wallet', `The biggest wallet owns only ${s.largestHolderPct.toFixed(1)}%.`);

  if (s.top10Pct === null) add('top10', 'unknown', 'Holder spread unknown', 'Could not see how the coins are spread out.');
  else if (s.top10Pct > 45 && !s.concentrationMayIncludePools) add('top10', 'fail', 'Too few owners', `The top 10 wallets own ${s.top10Pct.toFixed(0)}%. A few people control the price.`);
  else if (s.top10Pct > 30) add('top10', 'warn', 'Top wallets are heavy', `The top 10 wallets own ${s.top10Pct.toFixed(0)}%${s.concentrationMayIncludePools ? ' (may include pools)' : ''}.`);
  else add('top10', 'pass', 'Well spread', `The top 10 wallets own ${s.top10Pct.toFixed(0)}%. Ownership is spread out.`);

  // 7. Developer bag.
  const dev = s.creatorPct ?? null;
  if (dev === null) add('creator', 'unknown', 'Creator bag unknown', 'Could not see how much the creator still holds.');
  else if (dev > 10) add('creator', 'fail', 'Creator holds a lot', `The creator still owns ${dev.toFixed(1)}% and could dump it on buyers.`);
  else if (dev > 3) add('creator', 'warn', 'Creator still holds some', `The creator still owns ${dev.toFixed(1)}%.`);
  else add('creator', 'pass', 'Creator bag is small', dev === 0 ? 'The creator holds none of it, so there is no dev bag to dump.' : `The creator owns only ${dev.toFixed(1)}%.`);

  // 8. Linked wallets (bundles, snipers).
  if (s.insiderWallets === null) add('insiders', 'unknown', 'Insiders not checked', 'Could not check for wallets run by the same person.');
  else if (s.insiderWallets >= 20) add('insiders', 'warn', 'Linked wallets', `${s.insiderWallets} wallets look connected. One person may own many of them.`);
  else add('insiders', 'pass', 'No insider network', 'No large group of linked wallets was found.');

  // 9. Does the pool money make sense next to the coin's value?
  const liq = m.liquidityUsd;
  const cap = m.marketCap ?? m.fdv;
  if (liq === null) add('liquidity', 'unknown', 'Pool size unknown', 'Could not read how much money is in the pool.');
  else if (liq < 10_000) add('liquidity', 'fail', 'Pool too small', `Only ${usd(liq)} in the pool. You may not be able to sell.`);
  else if (cap !== null && liq > cap * 0.8) add('liquidity', 'fail', "Numbers don't add up", `The pool shows ${usd(liq)} but the whole coin is worth ${usd(cap)}. That pool money is probably fake.`);
  else if (cap !== null && liq < cap * 0.03) add('liquidity', 'warn', 'Thin pool', `Only ${usd(liq)} in the pool for a ${usd(cap)} coin. Big sells will move the price a lot.`);
  else add('liquidity', 'pass', 'Healthy pool', `${usd(liq)} in the pool, enough to buy and sell.`);

  // 10. Fake volume.
  if (m.volume.h24 !== null && liq) {
    const turnover = m.volume.h24 / liq;
    if (turnover > 60) add('volume', 'warn', 'Volume looks fake', `Today's trading is ${turnover.toFixed(0)}x the pool. Bots may be trading with themselves.`);
    else add('volume', 'pass', 'Real-looking volume', `${usd(m.volume.h24)} traded today.`);
  } else add('volume', 'unknown', 'Volume unknown', 'Could not read trading volume.');

  // 11. Locked pool.
  if (s.lpLockedPct === null) add('lp', 'unknown', 'Pool lock unknown', 'Could not check whether the pool money is locked.');
  else if (s.lpLockedPct >= 90) add('lp', 'pass', 'Pool is locked', 'The pool money is locked or burned, so it cannot be pulled out.');
  else if (s.lpLockedPct < 50) add('lp', 'warn', 'Pool not locked', `Only ${s.lpLockedPct.toFixed(0)}% of the pool is locked. It could be pulled out.`);
  else add('lp', 'pass', 'Pool mostly locked', `${s.lpLockedPct.toFixed(0)}% of the pool is locked.`);

  // 12. Too late?
  const h1 = m.priceChange.h1;
  const h24 = m.priceChange.h24;
  if (h24 !== null && h24 <= -60) add('timing', 'fail', 'Price crashed', `Down ${Math.abs(h24).toFixed(0)}% today.`);
  else if (h1 !== null && h1 > 150) add('timing', 'warn', 'Already pumped', `Up ${h1.toFixed(0)}% in the last hour. Buying now means buying after the jump.`);
  else add('timing', 'pass', 'Not overheated', h1 === null ? 'No sharp jump in the last hour.' : `Moved ${h1 >= 0 ? '+' : ''}${h1.toFixed(0)}% in the last hour.`);

  // 13. Did the traders you follow already leave?
  const sold = lastMoves(x.trades).filter((t) => t.side === 'sell');
  if (sold.length) add('smart-exit', 'warn', 'Traders are selling', `${sold.map((t) => t.name).join(' and ')} already sold.`);

  // 14. Anything RugCheck calls dangerous.
  const danger = s.risks.find((r) => r.level === 'danger');
  if (s.rugged) add('rugcheck', 'fail', 'Marked as rugged', 'RugCheck says this coin was already rugged.');
  else if (danger) add('rugcheck', 'fail', danger.name, danger.description || 'RugCheck found a serious problem.');
  else if (s.status === 'unavailable') add('rugcheck', 'unknown', 'Safety data missing', 'Safety data could not be loaded. Treat the coin as risky.');
  else add('rugcheck', 'pass', 'No red flags', 'RugCheck found no serious problems.');

  return out;
}

export function buildPumpReport(x: PumpInput): PumpReport {
  const triggers = pumpTriggers(x);
  const checks = safetyChecks(x);
  const fails = checks.filter((c) => c.status === 'fail');
  const warns = checks.filter((c) => c.status === 'warn');
  const passed = checks.filter((c) => c.status === 'pass').length;
  const verdict: PumpReport['verdict'] = fails.length ? 'skip' : x.recommendation === 'BUY' ? 'ready' : 'watch';
  const why = triggers.slice(0, 2).map((t) => t.text).join(' · ');

  const plain: string[] = [];
  if (verdict === 'skip') {
    plain.push(`Skip it. ${fails[0]!.plain}`);
    if (fails.length > 1) plain.push(`Also: ${fails.slice(1, 3).map((f) => f.title.toLowerCase()).join(', ')}.`);
    plain.push('A good chart does not fix this. You could lose everything you put in.');
  } else {
    if (why) plain.push(`Why it is here: ${why}.`);
    plain.push(`Safety: ${passed} of ${checks.length} checks passed.${warns[0] ? ` Watch out: ${warns[0].plain}` : ''}`);
    if (verdict === 'ready') {
      const stop = x.invalidationPrice !== null ? ` Sell if the price falls below ${price(x.invalidationPrice)}.` : '';
      plain.push(`Signals and safety line up. If you buy, use only money you can afford to lose.${stop}`);
    } else plain.push(`Not a buy yet: ${x.reason.replace(/\.$/, '')}. Keep watching it.`);
  }

  return {
    triggers,
    checks,
    verdict,
    headline: why || (verdict === 'skip' ? fails[0]!.title : 'pump.fun coin'),
    plain,
    smartMoney: lastMoves(x.trades),
    graduatedAt: x.graduatedAt,
  };
}
