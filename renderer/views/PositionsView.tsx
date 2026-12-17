'use client';
import { ArrowDown, ArrowUp, ExternalLink, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { usd } from '@shared/format';
import type { PositionCard, PositionsBoard, Settings } from '@shared/types';
import { Button, ErrorNote, TokenLogo } from '@/components/ui';
import { call, openLink } from '@/lib/api';
import { t } from '@/lib/i18n';
import { money, useAction, useNow, ago } from '@/lib/use';
import { Page } from './ListViews';

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** 2.6M tokens, 840K tokens, 12.5 tokens. */
function tokens(n: number): string {
  for (const [size, unit] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']] as const) {
    if (n >= size) return `${(n / size).toFixed(n / size >= 100 ? 0 : 1).replace(/\.0$/, '')}${unit}`;
  }
  return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

/** Briefly tints a number when it moves, so live changes are visible. */
function useFlash(value: number | null) {
  const last = useRef(value);
  const [dir, setDir] = useState<'up' | 'down' | null>(null);
  useEffect(() => {
    if (value === null || last.current === null || value === last.current) {
      last.current = value;
      return;
    }
    setDir(value > last.current ? 'up' : 'down');
    last.current = value;
    const id = setTimeout(() => setDir(null), 900);
    return () => clearTimeout(id);
  }, [value]);
  return dir;
}

function Card({ c, onSell, busy, syncing }: { c: PositionCard; onSell?: (percent: number) => void; busy?: boolean; syncing?: boolean }) {
  const flash = useFlash(c.valueUsd);
  const up = (c.profitUsd ?? 0) >= 0;
  const color = c.profitUsd === null ? 'var(--mute)' : up ? 'var(--buy)' : 'var(--avoid)';
  return (
    <article className="rounded-[1.4rem] border border-line bg-raised px-6 py-5">
      <header className="mb-3 flex items-center gap-3">
        <TokenLogo url={c.logoUrl} symbol={c.symbol} className="size-8" />
        <span className="min-w-0 flex-1 truncate text-[1.02rem] font-semibold text-ink" title={c.name}>${c.symbol}</span>
        <button type="button" title={t('openPump')} onClick={() => openLink(`https://pump.fun/coin/${c.address}`)} className="rounded-md p-1 text-mute hover:bg-[var(--page)] hover:text-accent-soft">
          <ExternalLink className="size-4" />
        </button>
      </header>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-[1rem] text-mute">{t('posPosition')}</p>
          <p className={`text-[2.1rem] font-bold leading-tight text-ink transition-colors duration-700 ${flash === 'up' ? 'text-buy!' : flash === 'down' ? 'text-avoid!' : ''}`}>{money(c.valueUsd)}</p>
          <p className="text-[1rem] text-mute">{t('posTokens', { n: tokens(c.tokens) })}</p>
        </div>
        <div className="text-right">
          <p className="text-[1rem] text-mute">{t('posProfit')}</p>
          <p className="text-[2.1rem] font-bold leading-tight" style={{ color }}>{c.profitUsd === null ? '—' : money(c.profitUsd, true)}</p>
          {c.profitPct !== null && (
            <span className="mt-1 inline-flex items-center gap-1 rounded-lg px-2.5 py-0.5 text-[1rem] font-semibold" style={{ color, background: `color-mix(in srgb, ${color} 15%, transparent)` }}>
              {up ? <ArrowUp className="size-4" /> : <ArrowDown className="size-4" />}
              {Math.abs(c.profitPct).toFixed(1)}%
            </span>
          )}
        </div>
      </div>
      <footer className="mt-4 flex items-center justify-between gap-4 text-[1rem]">
        <span className="text-mute">{t('posSpent')} <span className="font-semibold text-ink">{c.spentUsd === null ? t(syncing ? 'posReading' : 'posUnknown') : money(c.spentUsd)}</span></span>
        <span className="text-mute">{t('posAvgEntry')} <span className="font-semibold text-ink">{c.avgEntryMc === null ? '—' : `${usd(c.avgEntryMc)} MC`}</span></span>
      </footer>
      {c.receivedUsd > 0 && <p className="mt-1 text-[0.88rem] text-mute">{t('posReceived', { v: money(c.receivedUsd) })}</p>}
      {onSell && (
        <div className="mt-3 flex gap-2">
          <Button disabled={busy} className="flex-1 py-1.5!" onClick={() => onSell(50)}>{t('sell50')}</Button>
          <Button disabled={busy} className="flex-1 py-1.5!" onClick={() => onSell(100)}>{t('sellAll')}</Button>
        </div>
      )}
    </article>
  );
}

function WalletSetup({ save }: { save: (patch: Partial<Settings>) => Promise<void> }) {
  const [value, setValue] = useState('');
  const { busy, error, run } = useAction();
  const ok = BASE58.test(value.trim());
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ok) void run(() => save({ myWallet: value.trim() }));
  };
  return (
    <form onSubmit={submit} className="space-y-2">
      <p className="text-[0.95rem] text-mute">{t('myWalletHint')}</p>
      <div className="flex gap-2">
        <input aria-label={t('myWalletAddress')} placeholder={t('myWalletAddress')} value={value} onChange={(e) => setValue(e.target.value)} className="field min-w-0 flex-1" />
        <Button type="submit" tone="primary" disabled={!ok || busy}>{t('myWalletConnect')}</Button>
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
    </form>
  );
}

export function PositionsView({ board, save }: { board: PositionsBoard | null; save: (patch: Partial<Settings>) => Promise<void> }) {
  const now = useNow(1_000);
  const { busy, error, run } = useAction();
  if (!board) return <Page title={t('navPositions')}><p className="text-mute">{t('loading')}</p></Page>;
  const w = board.wallet;
  const sell = (positionId: number, percent: number) => void run(() => call('paper:sell', { positionId, percent }));
  const total = (cards: PositionCard[]) => cards.reduce((n, c) => n + (c.valueUsd ?? 0), 0);

  return (
    <Page title={t('navPositions')} intro={t('positionsIntro')}>
      {error && <div className="mb-4"><ErrorNote>{error}</ErrorNote></div>}
      <section className="card mb-5 px-7 py-5">
        <header className="mb-4 flex items-center gap-4">
          <h2 className="text-[1.25rem] font-medium text-ink">{t('myWallet')}</h2>
          {w.address && (
            <span className={`flex items-center gap-2 rounded-full px-3.5 py-0.5 text-[0.9rem] font-medium ${w.state === 'live' ? 'bg-buy/15 text-buy' : w.state === 'error' ? 'bg-avoid/15 text-avoid' : 'bg-raised text-mute'}`} title={w.lastError ?? undefined}>
              {w.state === 'syncing' ? <LoaderCircle className="size-3.5 animate-spin" /> : <span className={`size-2 rounded-full ${w.state === 'live' ? 'breathe bg-buy' : 'bg-current'}`} />}
              {w.state === 'live' ? t('walletLive') : w.state === 'syncing' ? t('walletSyncing', { p: w.progress ?? '' }) : t('walletError')}
            </span>
          )}
          {w.address && <span className="ml-auto text-[0.95rem] text-mute">{t('posTotal', { v: money(total(w.cards)) })} · {t('updatedAgo', { ago: ago(board.updatedAt, now) })}</span>}
        </header>
        {!w.address ? (
          <WalletSetup save={save} />
        ) : (
          <>
            <p className="mb-4 flex items-center gap-3 text-[0.9rem] text-mute">
              <span className="truncate">{w.address}</span>
              <button type="button" className="text-accent-soft hover:underline" onClick={() => void save({ myWallet: null })}>{t('myWalletRemove')}</button>
            </p>
            {w.cards.length === 0 ? (
              <p className="text-mute">{w.state === 'syncing' ? t('walletReading') : t('walletEmpty')}</p>
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(25rem,1fr))] gap-4">{w.cards.map((c) => <Card key={c.key} c={c} syncing={w.state === 'syncing'} />)}</div>
            )}
            {w.state !== 'live' && w.lastError && <p className="mt-3 text-[0.9rem] text-avoid">{w.lastError}</p>}
          </>
        )}
      </section>

      <section className="card px-7 py-5">
        <header className="mb-4 flex items-center gap-4">
          <h2 className="text-[1.25rem] font-medium text-ink">{t('paperPositions')}</h2>
          <span className="ml-auto text-[0.95rem] text-mute">{t('posTotal', { v: money(total(board.paper)) })}</span>
        </header>
        {board.paper.length === 0 ? <p className="text-mute">{t('noPositions')}</p> : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(25rem,1fr))] gap-4">
            {board.paper.map((c) => <Card key={c.key} c={c} busy={busy} onSell={(p) => c.positionId && sell(c.positionId, p)} />)}
          </div>
        )}
      </section>
      <p className="mt-4 px-2 text-[0.88rem] text-mute">{t('positionsNote')}</p>
    </Page>
  );
}
