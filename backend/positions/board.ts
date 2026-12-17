import type { PositionCard, PositionsBoard, TokenMarket } from '../../shared/types';
import type { Database } from '../db';
import type { HttpClient } from '../http';
import { errorText, type Logger } from '../log';
import type { PaperTrading } from '../paper';
import type { MarketProvider } from '../providers/types';
import { SolPrice, WalletTracker, type Ledger } from './wallet';

/** Live prices for open positions this often. One batched DEX Screener request per tick. */
const TICK_MS = 5_000;
/** Balances below this many tokens are dust left after a sell, not a position. */
const DUST = 1;
const MIN_VALUE = 0.5;

const supplyOf = (m: TokenMarket | undefined) => {
  const cap = m?.marketCap ?? m?.fdv ?? null;
  return m && cap !== null && m.priceUsd ? cap / m.priceUsd : null;
};

function finish(c: Omit<PositionCard, 'profitUsd' | 'profitPct'>): PositionCard {
  const profit = c.spentUsd === null || c.valueUsd === null ? null : c.valueUsd + c.receivedUsd - c.spentUsd;
  return { ...c, profitUsd: profit, profitPct: profit !== null && c.spentUsd ? (profit / c.spentUsd) * 100 : null };
}

/** A card for a coin in the user's wallet. Cost is only known for coins bought in a trade the app has read. */
export function walletCard(address: string, held: number, ledger: Ledger | undefined, m: TokenMarket | undefined): PositionCard {
  const bought = ledger && ledger.boughtTokens > 0 && ledger.spentUsd > 0;
  const supply = supplyOf(m);
  return finish({
    key: `wallet:${address}`, source: 'wallet', address,
    symbol: m?.symbol ?? address.slice(0, 4), name: m?.name ?? 'Unknown coin', logoUrl: m?.logoUrl ?? null,
    tokens: held,
    valueUsd: m?.priceUsd != null ? held * m.priceUsd : null,
    spentUsd: bought ? ledger.spentUsd : null,
    receivedUsd: ledger?.receivedUsd ?? 0,
    avgEntryMc: bought && supply !== null ? (ledger.spentUsd / ledger.boughtTokens) * supply : null,
    priceUsd: m?.priceUsd ?? null, marketCap: m?.marketCap ?? m?.fdv ?? null, priceAt: m?.fetchedAt ?? null,
  });
}

export interface PaperInput {
  id: number;
  address: string;
  symbol: string;
  name: string;
  logoUrl: string | null;
  quantity: number;
  avgEntryPrice: number;
  valueUsd: number | null;
  spentUsd: number;
  receivedUsd: number;
}

/** Paper value already includes simulated exit costs and follows each price tick (see PaperTrading.updatePrices). */
export function paperCard(p: PaperInput, m: TokenMarket | undefined): PositionCard {
  const supply = supplyOf(m);
  return finish({
    key: `paper:${p.id}`, source: 'paper', address: p.address, symbol: p.symbol, name: p.name, logoUrl: p.logoUrl,
    tokens: p.quantity,
    valueUsd: p.valueUsd,
    spentUsd: p.spentUsd,
    receivedUsd: p.receivedUsd,
    avgEntryMc: supply !== null ? p.avgEntryPrice * supply : null,
    priceUsd: m?.priceUsd ?? null, marketCap: m?.marketCap ?? m?.fdv ?? null, priceAt: m?.fetchedAt ?? null,
    positionId: p.id,
  });
}

/** Builds both lists of position cards and pushes them to the screen every few seconds. */
export class PositionsService {
  readonly wallet: WalletTracker;
  private markets = new Map<string, TokenMarket>();
  private ticker: NodeJS.Timeout | null = null;
  private ticking = false;

  constructor(
    private deps: { http: HttpClient; db: Database; log: Logger; market: MarketProvider; paper: PaperTrading; emit: (b: PositionsBoard) => void },
  ) {
    this.wallet = new WalletTracker(deps.http, deps.db, deps.log, new SolPrice(deps.http), () => this.push());
    this.wallet.rank = (mints) => [...mints].sort((a, b) => this.valueOf(b) - this.valueOf(a));
  }

  private valueOf(mint: string) {
    return (this.markets.get(mint)?.priceUsd ?? 0) * (this.wallet.holdings.get(mint) ?? 0);
  }

  start(myWallet: string | null) {
    this.wallet.setAddress(myWallet);
    this.ticker ??= setInterval(() => void this.tick(), TICK_MS);
  }

  stop() {
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
    this.wallet.stop();
  }

  /** Prices any source already fetched (scanner, chart) are reused. */
  absorb(markets: Map<string, TokenMarket>) {
    for (const [a, m] of markets) {
      const old = this.markets.get(a);
      if (!old || m.fetchedAt >= old.fetchedAt) this.markets.set(a, m);
    }
  }

  /** Held coins, minus dust: worth under $0.50 once priced. */
  private walletMints(): string[] {
    return [...this.wallet.holdings]
      .filter(([mint, n]) => n >= DUST && !(this.markets.get(mint)?.priceUsd != null && this.valueOf(mint) < MIN_VALUE))
      .map(([mint]) => mint);
  }

  private async tick() {
    if (this.ticking) return;
    const addresses = [...new Set([...this.walletMints(), ...this.deps.paper.openAddresses()])];
    if (!addresses.length) return;
    this.ticking = true;
    try {
      const fresh = await this.deps.market.getTokens(addresses.slice(0, 90));
      this.absorb(fresh);
      this.deps.paper.updatePrices(fresh);
      this.push();
    } catch (err) {
      this.deps.log.warn('position prices unavailable', errorText(err));
    } finally {
      this.ticking = false;
    }
  }

  private paperInputs(): PaperInput[] {
    const sums = this.deps.db.sql
      .prepare(`SELECT position_id AS id,
          SUM(CASE WHEN side = 'BUY' THEN gross_usd ELSE 0 END) AS spent,
          SUM(CASE WHEN side = 'SELL' THEN gross_usd - fee_usd ELSE 0 END) AS received
        FROM trades GROUP BY position_id`)
      .all() as { id: number; spent: number; received: number }[];
    const by = new Map(sums.map((s) => [Number(s.id), s]));
    return this.deps.paper.portfolio().open.map((p) => ({
      id: p.id, address: p.address, symbol: p.symbol, name: p.name, logoUrl: p.logoUrl, quantity: p.quantity, avgEntryPrice: p.avgEntryPrice,
      valueUsd: p.valueUsd, spentUsd: by.get(p.id)?.spent ?? p.costUsd, receivedUsd: by.get(p.id)?.received ?? 0,
    }));
  }

  board(): PositionsBoard {
    const ledgers = this.wallet.ledgers;
    const walletCards = this.walletMints()
      .map((mint) => walletCard(mint, this.wallet.holdings.get(mint) ?? 0, ledgers[mint], this.markets.get(mint)))
      .sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0));
    const paper = this.paperInputs().map((p) => paperCard(p, this.markets.get(p.address)));
    const s = this.wallet.status;
    return {
      wallet: { address: this.wallet.address, state: s.state, progress: s.progress, lastError: s.lastError, cards: walletCards },
      paper,
      updatedAt: Date.now(),
    };
  }

  push() {
    this.deps.emit(this.board());
  }
}
