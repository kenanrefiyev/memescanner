import type { SecurityReport, SecurityRisk } from '../../shared/types';
import { HttpError, type HttpClient } from '../http';
import type { Logger } from '../log';
import { errorText } from '../log';
import { arr, nonNeg, num, obj, positive, text } from '../sanitize';
import type { SecurityFacts, SecurityProvider } from './types';

/** Accounts that hold tokens on behalf of many people; they are not "whales". */
const NOT_A_WALLET = /AMM|LOCKER|EXCHANGE|CEX|BURN|VAULT/i;
const BURN_ADDRESSES = new Set(['1nc1nerator11111111111111111111111111111111', '11111111111111111111111111111111']);
/** Concentrated-liquidity pools use position NFTs, so an "LP locked" share says nothing about them. */
const NO_LP_TOKEN = /clmm|whirlpool|dlmm/i;

const auth = (v: unknown): 'revoked' | 'active' =>
  typeof v === 'string' && v !== '' && v !== '11111111111111111111111111111111' ? 'active' : 'revoked';

/** Both figures are raw token units, so their ratio needs no decimals. */
function creatorShare(balance: unknown, supply: unknown): number | undefined {
  const b = nonNeg(balance);
  const s = positive(supply);
  return b === null || s === null ? undefined : Math.min((b / s) * 100, 100);
}

export function parseRugCheck(data: unknown): SecurityFacts | null {
  const r = obj(data);
  if (typeof r.mint !== 'string') return null;
  const token = obj(r.token);
  const ext = obj(r.token_extensions);
  const known = obj(r.knownAccounts);
  const markets = arr(r.markets).map(obj);
  const pools = new Set<string>();
  for (const m of markets) for (const k of ['pubkey', 'liquidityA', 'liquidityB']) if (typeof m[k] === 'string') pools.add(m[k] as string);

  const isPool = (id: unknown) =>
    typeof id === 'string' && (pools.has(id) || BURN_ADDRESSES.has(id) || NOT_A_WALLET.test(text(obj(known[id]).type)));
  const holders = arr(r.topHolders).map(obj);
  const wallets = holders
    .filter((h) => !isPool(h.address) && !isPool(h.owner))
    .map((h) => nonNeg(h.pct))
    .filter((p): p is number => p !== null && p <= 100)
    .sort((a, b) => b - a);

  let locked = 0;
  let totalLp = 0;
  for (const m of markets) {
    if (NO_LP_TOKEN.test(text(m.marketType))) continue;
    const lp = obj(m.lp);
    const pct = nonNeg(lp.lpLockedPct);
    const usd = (nonNeg(lp.baseUSD) ?? 0) + (nonNeg(lp.quoteUSD) ?? 0);
    if (pct === null || usd <= 0) continue;
    locked += (Math.min(pct, 100) / 100) * usd;
    totalLp += usd;
  }

  const hasToken = 'mintAuthority' in token || 'mintAuthority' in r;
  const insiders = arr(r.insiderNetworks).reduce<number>((n, net) => n + (positive(obj(net).activeAccounts) ?? 0), 0);
  const risks: SecurityRisk[] = arr(r.risks).map(obj).map((x) => ({
    name: text(x.name, 80),
    description: text(x.description, 200),
    level: x.level === 'danger' ? 'danger' : x.level === 'warn' ? 'warn' : 'info',
  }));

  return {
    source: 'RugCheck',
    mintAuthority: hasToken ? auth(token.mintAuthority ?? r.mintAuthority) : 'unknown',
    freezeAuthority: hasToken ? auth(token.freezeAuthority ?? r.freezeAuthority) : 'unknown',
    top10Pct: holders.length ? wallets.slice(0, 10).reduce((a, b) => a + b, 0) : undefined,
    largestHolderPct: holders.length ? wallets[0] ?? 0 : undefined,
    concentrationMayIncludePools: holders.length ? false : undefined,
    holderCount: positive(r.totalHolders) ?? undefined,
    lpLockedPct: totalLp > 0 ? (locked / totalLp) * 100 : undefined,
    transferFeePct: num(obj(r.transferFee).pct) ?? undefined,
    permanentDelegate: r.token_extensions ? ext.permanentDelegate != null : undefined,
    nonTransferable: r.token_extensions ? ext.nonTransferable === true : undefined,
    rugged: typeof r.rugged === 'boolean' ? r.rugged : undefined,
    insiderWallets: Array.isArray(r.insiderNetworks) ? insiders : undefined,
    creatorPct: creatorShare(r.creatorBalance, token.supply),
    risks,
  };
}

export class RugCheck implements SecurityProvider {
  readonly id = 'rugcheck';
  constructor(private http: HttpClient) {}
  /**
   * A report that exists arrives in well under a second. Otherwise RugCheck tries to build one for up to 30
   * seconds and then usually gives up, so waiting longer gains nothing. Asking again later is cheap.
   */
  private failed = new Map<string, number>();

  async inspect(address: string) {
    if ((this.failed.get(address) ?? 0) > Date.now()) return null;
    try {
      const data = await this.http.json(`https://api.rugcheck.xyz/v1/tokens/${address}/report`, {
        source: 'rugcheck', ttl: 600_000, timeoutMs: 5_000, retries: 0, expected: [400, 404],
      });
      return parseRugCheck(data);
    } catch (err) {
      if (this.failed.size > 500) this.failed.clear();
      this.failed.set(address, Date.now() + 5 * 60_000);
      throw err;
    }
  }
}

/** Reads the mint account directly from the chain: the authoritative answer for both authorities. */
export class SolanaRpc implements SecurityProvider {
  readonly id = 'solana';
  constructor(private http: HttpClient, private endpoint = 'https://api.mainnet-beta.solana.com') {}
  async inspect(address: string): Promise<SecurityFacts | null> {
    const data = await this.http.json(this.endpoint, {
      source: 'solana',
      ttl: 600_000,
      init: {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getAccountInfo', params: [address, { encoding: 'jsonParsed' }] }),
      },
    });
    const parsed = obj(obj(obj(obj(obj(data).result).value).data).parsed);
    if (parsed.type !== 'mint') return null;
    const info = obj(parsed.info);
    if (!('mintAuthority' in info) || !('freezeAuthority' in info)) return null;
    return { source: 'Solana RPC', mintAuthority: auth(info.mintAuthority), freezeAuthority: auth(info.freezeAuthority) };
  }
}

/** Solscan has no open endpoint any more. Only used when the user supplies a Pro API key. */
export class Solscan implements SecurityProvider {
  readonly id = 'solscan';
  constructor(private http: HttpClient, private key: () => string | undefined) {}
  async inspect(address: string): Promise<SecurityFacts | null> {
    const key = this.key();
    if (!key) return null;
    const data = await this.http.json(`https://pro-api.solscan.io/v2.0/token/meta?address=${address}`, {
      source: 'solscan', ttl: 1_800_000, retries: 0, init: { headers: { token: key } },
    });
    const holder = positive(obj(obj(data).data).holder);
    return holder === null ? null : { source: 'Solscan', holderCount: holder };
  }
}

/** First provider in the list wins for each field. */
export function mergeSecurity(facts: SecurityFacts[], now = Date.now()): SecurityReport {
  const pick = <K extends keyof SecurityFacts>(key: K): NonNullable<SecurityFacts[K]> | null => {
    for (const f of facts) if (f[key] !== undefined && f[key] !== null) return f[key] as NonNullable<SecurityFacts[K]>;
    return null;
  };
  // One provider reporting an active authority outweighs another calling it revoked.
  const authorityOf = (key: 'mintAuthority' | 'freezeAuthority') => {
    const states = facts.map((f) => f[key]);
    return states.includes('active') ? 'active' : states.includes('revoked') ? 'revoked' : 'unknown';
  };
  const concentration = facts.find((f) => f.top10Pct !== undefined);
  const report: SecurityReport = {
    status: 'unavailable',
    sources: facts.map((f) => f.source),
    mintAuthority: authorityOf('mintAuthority'),
    freezeAuthority: authorityOf('freezeAuthority'),
    top10Pct: concentration?.top10Pct ?? null,
    largestHolderPct: pick('largestHolderPct'),
    concentrationMayIncludePools: concentration?.concentrationMayIncludePools ?? false,
    holderCount: pick('holderCount'),
    lpLockedPct: pick('lpLockedPct'),
    transferFeePct: pick('transferFeePct'),
    permanentDelegate: pick('permanentDelegate'),
    nonTransferable: pick('nonTransferable'),
    rugged: pick('rugged'),
    insiderWallets: pick('insiderWallets'),
    creatorPct: pick('creatorPct'),
    risks: facts.flatMap((f) => f.risks ?? []),
    fetchedAt: now,
  };
  const authoritiesKnown = report.mintAuthority !== 'unknown' && report.freezeAuthority !== 'unknown';
  const complete = authoritiesKnown && report.top10Pct !== null && report.lpLockedPct !== null && report.rugged !== null;
  report.status = complete ? 'ok' : authoritiesKnown || report.top10Pct !== null ? 'partial' : 'unavailable';
  return report;
}

export class SecurityService {
  constructor(
    private primary: SecurityProvider[],
    /** Only asked when the primary providers leave gaps, to save its rate limit. */
    private fallback: SecurityProvider,
    private log: Logger,
  ) {}

  async inspect(address: string): Promise<SecurityReport> {
    const facts = (await Promise.all(this.primary.map((p) => this.ask(p, address)))).filter((f): f is SecurityFacts => f !== null);
    if (!facts.some((f) => f.top10Pct !== undefined)) {
      const extra = await this.ask(this.fallback, address);
      if (extra) facts.push(extra);
    }
    return mergeSecurity(facts);
  }

  private async ask(p: SecurityProvider, address: string): Promise<SecurityFacts | null> {
    try {
      return await p.inspect(address);
    } catch (err) {
      if (!(err instanceof HttpError && [400, 404].includes(err.status))) this.log.warn(`security: ${p.id} failed`, errorText(err));
      return null;
    }
  }
}
