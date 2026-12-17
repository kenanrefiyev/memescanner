'use client';
import { Activity, ChartCandlestick, ChartNoAxesColumn, Copy, WalletCards, LoaderCircle, Minus, RefreshCw, Search, Settings as Cog, Square, Star, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import type { Analysis, BackendState, Portfolio, ScannerStatus } from '@shared/types';
import { call } from '@/lib/api';
import { t } from '@/lib/i18n';
import { clock, money, useAction, useNow } from '@/lib/use';
import { CatMark, Sparkline } from './art';
import { glow, trendTone } from './ui';

export type View = 'scanner' | 'chart' | 'watchlist' | 'positions' | 'paper' | 'settings' | 'news';

const NAV = [
  { id: 'scanner', label: 'navScanner', icon: Activity },
  { id: 'chart', label: 'navChart', icon: ChartCandlestick },
  { id: 'watchlist', label: 'navWatchlist', icon: Star },
  { id: 'positions', label: 'navPositions', icon: WalletCards },
  { id: 'paper', label: 'navPaper', icon: ChartNoAxesColumn },
  { id: 'settings', label: 'navSettings', icon: Cog },
] as const;

const STATE_LABEL = {
  starting: 'scannerStarting', idle: 'scannerActive', scanning: 'scannerScanning', paused: 'scannerPaused', error: 'scannerError',
} as const;

export function Sidebar({ view, go, scanner, portfolio, main, version }: {
  view: View;
  go: (v: View) => void;
  scanner: ScannerStatus | null;
  portfolio: Portfolio | null;
  main: Analysis | null;
  version: string;
}) {
  return (
    <aside className="drag flex w-[14.7rem] shrink-0 flex-col border-r border-line px-5 pb-3">
      <div className="pt-8 text-center">
        <CatMark className="mx-auto size-[4.6rem]" />
        <p className="mt-2 text-[1.5rem] font-semibold tracking-tight text-ink">MemeScanner</p>
        <p className="mt-0.5 text-[1rem] text-mute">{t('tagline')}</p>
      </div>

      <nav className="-ml-5 mt-10 space-y-1">
        {NAV.map(({ id, label, icon: Icon }) => {
          const active = view === id || (id === 'scanner' && view === 'news');
          return (
            <button
              key={id}
              type="button"
              onClick={() => go(id)}
              aria-current={active ? 'page' : undefined}
              className={`relative flex h-[3.7rem] w-full items-center gap-6 overflow-hidden rounded-r-xl pl-9 text-[1.12rem] transition ${active ? 'text-white' : 'text-mute hover:bg-raised hover:text-ink'}`}
              style={active ? { background: 'var(--side-active)', boxShadow: glow('var(--accent)', 1) } : undefined}
            >
              {active && <span className="absolute inset-y-0 left-0 w-2 bg-[#8f7dff]" />}
              <Icon className="size-6.5" strokeWidth={2.2} fill={id === 'watchlist' ? 'currentColor' : 'none'} />
              {t(label)}
            </button>
          );
        })}
      </nav>

      <div className="no-drag mt-auto space-y-5">
        <ScannerBox scanner={scanner} main={main} />
        <div className="card px-3 py-5 text-center">
          <p className="text-[0.98rem] text-soft">{t('virtualBalance')}</p>
          <p className="mt-1.5 text-[2.1rem] font-semibold leading-tight text-ink">{money(portfolio ? portfolio.equity ?? portfolio.cash : null)}</p>
          <button
            type="button"
            onClick={() => go('paper')}
            className="mt-4 h-9 w-full rounded-lg bg-gradient-to-r from-[#5b50f0] to-[#3d31b4] text-[0.95rem] font-medium text-white transition hover:brightness-115"
          >
            {t('openPortfolio')}
          </button>
        </div>
        <p className="text-center text-[0.9rem] text-mute">{version && `v${version}`}</p>
      </div>
    </aside>
  );
}

function ScannerBox({ scanner, main }: { scanner: ScannerStatus | null; main: Analysis | null }) {
  const now = useNow();
  const state = scanner?.state ?? 'starting';
  const busy = state === 'scanning' || state === 'starting';
  const seconds = scanner?.nextScanAt ? Math.max(0, Math.ceil((scanner.nextScanAt - now) / 1000)) : null;
  const color = state === 'paused' ? 'var(--mute)' : state === 'error' ? 'var(--avoid)' : 'var(--buy)';
  const detail = state === 'paused' ? t('pausedHint') : seconds !== null ? t('nextScan', { s: seconds }) : scanner?.step ?? ' ';
  return (
    <div className="card overflow-hidden px-4 pb-3 pt-3.5" title={scanner?.lastError ?? undefined}>
      <p className="flex items-center gap-2.5 text-[0.98rem] font-medium text-ink">
        <span className={`size-3 rounded-full ${state === 'scanning' || state === 'starting' ? 'breathe' : ''}`} style={{ background: color, boxShadow: glow(color, 0.6) }} />
        {t(STATE_LABEL[state])}
      </p>
      <p className="mt-1 truncate text-[0.92rem] text-mute">{detail}</p>
      <div className="-mx-1 mt-1.5 h-10">
        {main && <Sparkline points={main.chart.slice(-48)} color={trendTone[main.trend]} className="size-full" label={`${main.market.symbol} price`} />}
      </div>
      <button
        type="button"
        disabled={busy}
        onClick={() => void call('scanner:run').catch(() => {})}
        className="mt-2 flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-[#1fb56a] to-[#138a4f] text-[0.95rem] font-medium text-white transition hover:brightness-115 disabled:opacity-60"
      >
        {busy ? <LoaderCircle className="size-4.5 animate-spin" /> : <Search className="size-4.5" />}
        {t(busy ? 'scanningButton' : 'scanNowButton')}
      </button>
    </div>
  );
}

export function TopBar({ updatedAt, healthy, backend, scanning, onAnalysis }: {
  updatedAt: number | null;
  healthy: boolean | null;
  backend: BackendState;
  scanning: boolean;
  onAnalysis: (a: Analysis) => void;
}) {
  const [input, setInput] = useState('');
  const { busy, error, run, setError } = useAction();

  useEffect(() => {
    if (!error) return;
    const id = setTimeout(() => setError(null), 8000);
    return () => clearTimeout(id);
  }, [error, setError]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!input.trim()) return;
    if (await run(async () => onAnalysis(await call('token:analyze', { input: input.trim() })))) setInput('');
  };

  const color = healthy === false || backend === 'failed' ? 'var(--avoid)' : healthy ? 'var(--buy)' : 'var(--hold)';
  return (
    <header className="drag flex h-[4.1rem] shrink-0 items-center gap-5 pl-10 pr-5">
      <p className="flex items-center gap-3.5 text-[0.98rem] font-medium text-ink">
        <span className="size-3.5 rounded-full" style={{ background: color, boxShadow: glow(color, 0.6) }} />
        {t(healthy === false || backend === 'failed' ? 'offline' : healthy ? 'live' : 'connecting')}
      </p>
      <p className="flex items-center gap-2 text-[0.92rem] text-mute">
        <button
          type="button"
          aria-label={t('scanNow')}
          title={t('scanNow')}
          disabled={scanning || backend !== 'ready'}
          onClick={() => void call('scanner:run').catch(() => {})}
          className="grid size-8 place-items-center rounded-lg transition hover:bg-raised hover:text-ink"
        >
          <RefreshCw className={`size-4.5 ${scanning ? 'animate-spin' : ''}`} />
        </button>
        {updatedAt && t('updated', { time: clock(updatedAt) })}
      </p>

      <form onSubmit={submit} className="relative ml-auto flex w-full max-w-[33rem] items-center">
        <Search className="pointer-events-none absolute left-3.5 size-4.5 text-mute" />
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          maxLength={300}
          spellCheck={false}
          aria-label={t('inputPlaceholder')}
          placeholder={t('inputPlaceholder')}
          className="field h-10 w-full pl-10! pr-28!"
        />
        <button
          type="submit"
          disabled={busy || !input.trim()}
          className="absolute right-1 flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[0.9rem] font-medium text-white transition hover:brightness-115 disabled:bg-raised disabled:text-mute"
        >
          {busy && <LoaderCircle className="size-4 animate-spin" />}
          {t(busy ? 'analyzing' : 'analyze')}
        </button>
        {error && (
          <p role="alert" className="rise absolute inset-x-0 top-12 z-30 rounded-lg border border-avoid/50 bg-[var(--page)] px-3.5 py-2.5 text-[0.92rem] text-avoid shadow-xl">
            {error}
          </p>
        )}
      </form>

      <div className="flex items-center gap-1">
        {(
          [
            ['window:minimize', 'minimize', Minus],
            ['window:toggleMaximize', 'maximize', Square],
            ['window:close', 'close', X],
          ] as const
        ).map(([channel, label, Icon]) => (
          <button
            key={channel}
            type="button"
            aria-label={t(label)}
            title={t(label)}
            onClick={() => void call(channel).catch(() => {})}
            className={`grid size-10 place-items-center rounded-lg text-mute transition ${channel === 'window:close' ? 'hover:bg-avoid hover:text-white' : 'hover:bg-raised hover:text-ink'}`}
          >
            <Icon className={channel === 'window:toggleMaximize' ? 'size-4.5' : 'size-6'} strokeWidth={1.9} />
          </button>
        ))}
      </div>
    </header>
  );
}

export function CopyButton({ value }: { value: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={() =>
        void navigator.clipboard.writeText(value).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        }).catch(() => {})
      }
      className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[0.85rem] text-accent-soft hover:bg-raised"
    >
      <Copy className="size-3.5" />
      {t(done ? 'copied' : 'copy')}
    </button>
  );
}
