import { describe, expect, it } from 'vitest';
import { paperCard, walletCard } from '../backend/positions/board';
import { applyTrade, parseAccounts, parseWalletTx, type Ledger } from '../backend/positions/wallet';
import { market } from './fixtures';

const ME = 'AyqYyCtMmkWzsSqpYdTyeCKrW3HMnvXVtmm8vHvUJWAy';
const COIN = '7jHGjfwer6d7eMjvPuHJdxpRxsQk7TDZ7BxVyHEFpump';
const WSOL = 'So11111111111111111111111111111111111111112';

const tx = (o: { signer?: string; pre: number; post: number; tokens?: [string, number, number][]; err?: unknown }) => ({
  result: {
    blockTime: 1_797_000_000,
    meta: {
      err: o.err ?? null,
      preBalances: [o.pre * 1e9, 5],
      postBalances: [o.post * 1e9, 5],
      preTokenBalances: (o.tokens ?? []).map(([mint, a]) => ({ owner: ME, mint, uiTokenAmount: { uiAmountString: String(a) } })),
      postTokenBalances: (o.tokens ?? []).map(([mint, , b]) => ({ owner: ME, mint, uiTokenAmount: { uiAmountString: String(b) } })),
    },
    transaction: { message: { accountKeys: [{ pubkey: o.signer ?? ME }, { pubkey: 'x' }] } },
  },
});

describe('my wallet transactions', () => {
  it('reads a pump.fun buy and a sell, fees included', () => {
    expect(parseWalletTx(tx({ pre: 10, post: 8.5, tokens: [[COIN, 0, 2_000_000]] }), ME)).toEqual([{ mint: COIN, side: 'buy', tokens: 2_000_000, sol: 1.5, at: 1_797_000_000_000 }]);
    expect(parseWalletTx(tx({ pre: 8.5, post: 12, tokens: [[COIN, 2_000_000, 500_000]] }), ME)).toEqual([{ mint: COIN, side: 'sell', tokens: 1_500_000, sol: 3.5, at: 1_797_000_000_000 }]);
  });
  it('reads the plain json encoding too (account keys as strings, no wrapper)', () => {
    const raw = tx({ pre: 10, post: 9, tokens: [[COIN, 0, 50]] }).result;
    raw.transaction.message.accountKeys = [ME, 'x'] as never;
    expect(parseWalletTx(raw, ME)).toMatchObject([{ side: 'buy', tokens: 50, sol: 1 }]);
  });
  it('counts wrapped SOL as SOL', () => {
    const r = parseWalletTx(tx({ pre: 10, post: 9.99, tokens: [[WSOL, 2, 0], [COIN, 0, 100]] }), ME);
    expect(r[0]!.side).toBe('buy');
    expect(r[0]!.sol).toBeCloseTo(2.01);
  });
  it('ignores spam, failed transactions, plain transfers and multi-coin routes', () => {
    expect(parseWalletTx(tx({ signer: 'someoneElse', pre: 10, post: 10, tokens: [[COIN, 0, 5]] }), ME)).toEqual([]);
    expect(parseWalletTx(tx({ pre: 10, post: 8, tokens: [[COIN, 0, 5]], err: { x: 1 } }), ME)).toEqual([]);
    expect(parseWalletTx(tx({ pre: 10, post: 9.99999, tokens: [[COIN, 5, 0]] }), ME)).toEqual([]);
    expect(parseWalletTx(tx({ pre: 10, post: 9, tokens: [[COIN, 0, 5], ['2qEHjDLDLbuBgRYvsxhc5D6uDWAivNFZGan56P1tpump', 0, 5]] }), ME)).toEqual([]);
  });
  it('keeps a ledger in SOL and in dollars of the day', () => {
    const l: Record<string, Ledger> = {};
    applyTrade(l, { mint: COIN, side: 'buy', tokens: 100, sol: 2, at: 1 }, 152);
    applyTrade(l, { mint: COIN, side: 'sell', tokens: 40, sol: 3, at: 2 }, 160);
    expect(l[COIN]).toMatchObject({ boughtTokens: 100, soldTokens: 40, spentSol: 2, receivedSol: 3, spentUsd: 304, receivedUsd: 480, lastTradeAt: 2 });
  });
});

describe('my wallet token accounts', () => {
  const acc = (pubkey: string, mint: string, ui: string) => ({ pubkey, account: { data: { parsed: { info: { mint, tokenAmount: { uiAmountString: ui } } } } } });
  it('maps each pump.fun coin to its token account and adds balances up', () => {
    const r = parseAccounts([{ result: { value: [acc('A1', COIN, '5'), acc('A2', COIN, '100'), acc('B', WSOL, '3'), { junk: 1 }] } }]);
    expect([...r]).toEqual([[COIN, { account: 'A2', balance: 105 }]]);
  });
});

describe('position cards', () => {
  // The numbers from the pump.fun card the user shared: $304 spent, $37.91 left, +$633.58 profit.
  const m = market({ address: COIN, symbol: 'TWO', priceUsd: 37.91 / 2_600_000, marketCap: (37.91 / 2_600_000) * 1e9, fdv: null });

  it('matches the pump.fun card', () => {
    const ledger: Ledger = { boughtTokens: 46_000_000, soldTokens: 43_400_000, spentSol: 2, receivedSol: 6, spentUsd: 304, receivedUsd: 899.67, lastTradeAt: 1 };
    const c = walletCard(COIN, 2_600_000, ledger, m);
    expect(c.valueUsd).toBeCloseTo(37.91, 2);
    expect(c.profitUsd).toBeCloseTo(633.58, 2);
    expect(c.profitPct).toBeCloseTo(208.4, 1);
    // $304 for 46M of a 1B supply is an entry at a $6.6K market cap.
    expect(c.avgEntryMc).toBeCloseTo(6_608.7, 0);
  });
  it('does not invent a cost for coins it never saw being bought', () => {
    const c = walletCard(COIN, 1000, undefined, m);
    expect(c).toMatchObject({ spentUsd: null, profitUsd: null, profitPct: null, avgEntryMc: null });
    expect(walletCard(COIN, 1000, undefined, undefined).valueUsd).toBeNull();
  });
  it('builds paper cards from trades', () => {
    const c = paperCard({ id: 3, address: COIN, symbol: 'TWO', name: 'Two', logoUrl: null, quantity: 1000, avgEntryPrice: 0.002, valueUsd: 30, spentUsd: 20, receivedUsd: 5 }, market({ address: COIN, priceUsd: 0.003, marketCap: 3_000_000 }));
    expect(c).toMatchObject({ source: 'paper', positionId: 3, profitUsd: 15, profitPct: 75, avgEntryMc: 2_000_000 });
  });
});
