import type { Portfolio, Position, TokenMarket, Trade } from '../shared/types';
import type { Database } from './db';

/** Simulation only. Nothing in this file can reach a wallet, sign or send a transaction. */

export const STARTING_BALANCE = 50;
/** Typical DEX swap fee, plus a small network/priority fee per transaction. */
export const FEE_RATE = 0.003;
export const NETWORK_FEE_USD = 0.02;
const BASE_SLIPPAGE = 0.002;
const MAX_PRICE_AGE = 90_000;

/** Constant-product price impact: half of the pool's liquidity sits on each side. */
export function slippage(usd: number, liquidityUsd: number): number {
  return Math.min(BASE_SLIPPAGE + usd / (liquidityUsd / 2 + usd), 0.99);
}

function sellOutcome(quantity: number, price: number, liquidity: number) {
  const marketUsd = quantity * price;
  const slip = slippage(marketUsd, liquidity);
  const gross = marketUsd * (1 - slip);
  const fee = Math.min(gross * FEE_RATE + NETWORK_FEE_USD, gross);
  return { slip, gross, fee, net: gross - fee };
}

function tradable(m: TokenMarket): { price: number; liquidity: number } {
  if (m.priceUsd === null || m.liquidityUsd === null || m.liquidityUsd <= 0) {
    throw new Error('No live price or liquidity is available, so this trade cannot be simulated.');
  }
  if (Date.now() - m.fetchedAt > MAX_PRICE_AGE) throw new Error('The price is out of date. Try again in a moment.');
  return { price: m.priceUsd, liquidity: m.liquidityUsd };
}

type Row = Record<string, number | string | null>;

export class PaperTrading {
  constructor(private db: Database) {}

  private cash(): number {
    return this.db.getState<number>('paper.cash') ?? STARTING_BALANCE;
  }

  buy(m: TokenMarket, usd: number, invalidationPrice: number | null) {
    const { price, liquidity } = tradable(m);
    const cash = this.cash();
    if (usd < 1) throw new Error('The minimum simulated order is $1.');
    if (usd > cash + 1e-9) throw new Error(`Only $${cash.toFixed(2)} of virtual balance is available.`);
    const fee = usd * FEE_RATE + NETWORK_FEE_USD;
    const spend = usd - fee;
    const slip = slippage(spend, liquidity);
    const fill = price / (1 - slip);
    const quantity = spend / fill;
    const now = Date.now();

    this.db.transaction(() => {
      const open = this.openRow(m.address);
      let positionId: number;
      if (open) {
        positionId = Number(open.id);
        const total = Number(open.quantity) + quantity;
        const avg = (Number(open.quantity) * Number(open.avg_entry) + quantity * fill) / total;
        this.db.sql
          .prepare('UPDATE positions SET quantity=?, cost_usd=cost_usd+?, avg_entry=?, invalidation_price=COALESCE(?, invalidation_price) WHERE id=?')
          .run(total, usd, avg, invalidationPrice, positionId);
      } else {
        const r = this.db.sql
          .prepare('INSERT INTO positions(address, symbol, name, logo_url, quantity, cost_usd, avg_entry, invalidation_price, opened_at) VALUES(?,?,?,?,?,?,?,?,?)')
          .run(m.address, m.symbol, m.name, m.logoUrl, quantity, usd, fill, invalidationPrice, now);
        positionId = Number(r.lastInsertRowid);
      }
      this.insertTrade({ positionId, address: m.address, symbol: m.symbol, side: 'BUY', marketPrice: price, fillPrice: fill, quantity, grossUsd: usd, feeUsd: fee, slippagePct: slip * 100, realizedUsd: null, createdAt: now });
      this.db.setState('paper.cash', Math.max(cash - usd, 0));
      this.updatePrices(new Map([[m.address, m]]));
    });
  }

  sell(positionId: number, percent: number, m: TokenMarket) {
    const { price, liquidity } = tradable(m);
    const row = this.db.sql.prepare('SELECT * FROM positions WHERE id=? AND closed_at IS NULL').get(positionId) as Row | undefined;
    if (!row || row.address !== m.address) throw new Error('This position is no longer open.');
    const closing = percent >= 100;
    const share = closing ? 1 : percent / 100;
    const quantity = Number(row.quantity) * share;
    const cost = Number(row.cost_usd) * share;
    const { slip, gross, fee, net } = sellOutcome(quantity, price, liquidity);
    const realized = net - cost;
    const now = Date.now();

    this.db.transaction(() => {
      this.db.sql
        .prepare('UPDATE positions SET quantity=?, cost_usd=?, realized_usd=realized_usd+?, closed_at=? WHERE id=?')
        .run(closing ? 0 : Number(row.quantity) - quantity, closing ? 0 : Number(row.cost_usd) - cost, realized, closing ? now : null, positionId);
      this.insertTrade({ positionId, address: m.address, symbol: String(row.symbol), side: 'SELL', marketPrice: price, fillPrice: price * (1 - slip), quantity, grossUsd: gross, feeUsd: fee, slippagePct: slip * 100, realizedUsd: realized, createdAt: now });
      this.db.setState('paper.cash', this.cash() + net);
      this.updatePrices(new Map([[m.address, m]]));
    });
  }

  reset() {
    this.db.transaction(() => {
      this.db.sql.exec('DELETE FROM trades; DELETE FROM positions;');
      this.db.setState('paper.cash', STARTING_BALANCE);
    });
  }

  updatePrices(markets: Map<string, TokenMarket>) {
    const stmt = this.db.sql.prepare('UPDATE positions SET last_price=?, last_liquidity=?, last_price_at=? WHERE address=? AND closed_at IS NULL');
    for (const [address, m] of markets) {
      if (m.priceUsd !== null && m.liquidityUsd !== null) stmt.run(m.priceUsd, m.liquidityUsd, m.fetchedAt, address);
    }
  }

  openAddresses(): string[] {
    return (this.db.sql.prepare('SELECT address FROM positions WHERE closed_at IS NULL').all() as Row[]).map((r) => String(r.address));
  }

  openPosition(address: string): { invalidationPrice: number | null } | null {
    const r = this.openRow(address);
    return r ? { invalidationPrice: r.invalidation_price as number | null } : null;
  }

  positionAddress(id: number): string | null {
    const r = this.db.sql.prepare('SELECT address FROM positions WHERE id=? AND closed_at IS NULL').get(id) as Row | undefined;
    return r ? String(r.address) : null;
  }

  private openRow(address: string): Row | undefined {
    return this.db.sql.prepare('SELECT * FROM positions WHERE address=? AND closed_at IS NULL').get(address) as Row | undefined;
  }

  private insertTrade(t: Omit<Trade, 'id'>) {
    this.db.sql
      .prepare(
        `INSERT INTO trades(position_id, address, symbol, side, market_price, fill_price, quantity, gross_usd, fee_usd, slippage_pct, realized_usd, created_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(t.positionId, t.address, t.symbol, t.side, t.marketPrice, t.fillPrice, t.quantity, t.grossUsd, t.feeUsd, t.slippagePct, t.realizedUsd, t.createdAt);
  }

  portfolio(): Portfolio {
    const positions = (this.db.sql.prepare('SELECT * FROM positions ORDER BY opened_at DESC').all() as Row[]).map(toPosition);
    const open = positions.filter((p) => p.closedAt === null);
    const closed = positions.filter((p) => p.closedAt !== null).sort((a, b) => b.closedAt! - a.closedAt!);
    const trades = (this.db.sql.prepare('SELECT * FROM trades ORDER BY id DESC LIMIT 200').all() as Row[]).map(toTrade);
    const cash = this.cash();
    const priced = open.every((p) => p.valueUsd !== null);
    const results = closed.map((p) => p.realizedUsd);
    return {
      startingBalance: STARTING_BALANCE,
      cash,
      equity: priced ? cash + open.reduce((a, p) => a + p.valueUsd!, 0) : null,
      realizedUsd: positions.reduce((a, p) => a + p.realizedUsd, 0),
      unrealizedUsd: priced ? open.reduce((a, p) => a + p.unrealizedUsd!, 0) : null,
      feesUsd: (this.db.sql.prepare('SELECT COALESCE(SUM(fee_usd), 0) AS n FROM trades').get() as { n: number }).n,
      closedPositions: closed.length,
      winRate: closed.length ? (results.filter((r) => r > 0).length / closed.length) * 100 : null,
      bestTradeUsd: results.length ? Math.max(...results) : null,
      worstTradeUsd: results.length ? Math.min(...results) : null,
      open,
      closed,
      trades,
    };
  }
}

function toPosition(r: Row): Position {
  const price = r.last_price as number | null;
  const liquidity = r.last_liquidity as number | null;
  const value = r.closed_at === null && price !== null && liquidity ? sellOutcome(Number(r.quantity), price, liquidity).net : null;
  return {
    id: Number(r.id), address: String(r.address), symbol: String(r.symbol), name: String(r.name), logoUrl: r.logo_url as string | null,
    quantity: Number(r.quantity), avgEntryPrice: Number(r.avg_entry), costUsd: Number(r.cost_usd), realizedUsd: Number(r.realized_usd),
    openedAt: Number(r.opened_at), closedAt: r.closed_at as number | null, invalidationPrice: r.invalidation_price as number | null,
    lastPrice: price, lastPriceAt: r.last_price_at as number | null,
    valueUsd: value, unrealizedUsd: value === null ? null : value - Number(r.cost_usd),
  };
}

function toTrade(t: Row): Trade {
  return {
    id: Number(t.id), positionId: Number(t.position_id), address: String(t.address), symbol: String(t.symbol), side: t.side as Trade['side'],
    marketPrice: Number(t.market_price), fillPrice: Number(t.fill_price), quantity: Number(t.quantity), grossUsd: Number(t.gross_usd),
    feeUsd: Number(t.fee_usd), slippagePct: Number(t.slippage_pct), realizedUsd: t.realized_usd as number | null, createdAt: Number(t.created_at),
  };
}
