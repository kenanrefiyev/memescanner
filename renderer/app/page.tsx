'use client';
import { useCallback, useEffect, useState } from 'react';
import type { Analysis, AppInfo, BackendState, Dashboard, PositionsBoard, Settings, WatchlistItem } from '@shared/types';
import { PositionsView } from '@/views/PositionsView';
import { CatMark } from '@/components/art';
import { Sidebar, TopBar, type View } from '@/components/Shell';
import { Empty } from '@/components/ui';
import { call, subscribe } from '@/lib/api';
import { setLocale, t } from '@/lib/i18n';
import { ChartView, type ChartToken } from '@/views/ChartView';
import { NewsView, PaperView, WatchlistView } from '@/views/ListViews';
import { ScannerView } from '@/views/ScannerView';
import { SettingsView } from '@/views/SettingsView';

export default function App() {
  const [mounted, setMounted] = useState(false);
  const [view, setView] = useState<View>('scanner');
  const [backend, setBackend] = useState<BackendState>('starting');
  const [data, setData] = useState<Dashboard | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [watchlist, setWatchlist] = useState<WatchlistItem[]>([]);
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [positions, setPositions] = useState<PositionsBoard | null>(null);
  /** A token the user opened. Without one the scanner's top pick is shown. */
  const [picked, setPicked] = useState<Analysis | null>(null);
  /** The token on the live chart. Without one the token on screen is used. */
  const [chartAddress, setChartAddress] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [d, s, w, p] = await Promise.all([call('dashboard:get'), call('settings:get'), call('watchlist:list'), call('positions:get')]);
    setLocale(s.locale);
    setData(d);
    setPositions(p);
    setSettings(s);
    setWatchlist(w);
  }, []);

  useEffect(() => {
    setMounted(true);
    if (!window.memescanner) return;
    const off = [
      subscribe('backend:state', (s) => {
        setBackend(s);
        if (s === 'ready') void load().catch(() => {});
      }),
      subscribe('scanner:status', (scanner) => setData((d) => d && { ...d, scanner })),
      subscribe('dashboard:changed', (d) => {
        setData(d);
        void call('watchlist:list').then(setWatchlist).catch(() => {});
      }),
      subscribe('positions:changed', setPositions),
      // A click on a desktop notification opens that coin.
      subscribe('opportunity:alert', (alert) => {
        if (!alert.open) return;
        setData((d) => {
          const hit = d?.opportunities.find((o) => o.address === alert.address);
          if (hit) {
            setPicked(hit);
            setView('scanner');
          }
          return d;
        });
      }),
    ];
    void call('app:info').then(setInfo).catch(() => {});
    void call('app:backendState').then((s) => {
      setBackend(s);
      if (s === 'ready') void load().catch(() => {});
    }).catch(() => {});
    return () => off.forEach((fn) => fn());
  }, [load]);

  const theme = settings?.theme;
  useEffect(() => {
    if (!theme) return;
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('theme', theme);
  }, [theme]);

  // Follow newer analyses of the opened token, wherever they come from.
  useEffect(() => {
    if (!picked || !data) return;
    const newer = [...data.opportunities, ...(data.main ? [data.main] : []), ...watchlist.flatMap((w) => (w.analysis ? [w.analysis] : []))]
      .find((a) => a.address === picked.address && (a.id > picked.id || (a.id === picked.id && a.market.fetchedAt > picked.market.fetchedAt)));
    if (newer) setPicked(newer);
  }, [data, watchlist, picked]);

  const save = useCallback(async (patch: Partial<Settings>) => setSettings(await call('settings:update', patch)), []);
  const open = (a: Analysis) => {
    setPicked(a);
    setView('scanner');
  };

  const openChart = (address: string) => {
    setChartAddress(address);
    setView('chart');
  };

  if (!mounted) return null;
  if (!window.memescanner) return <div className="h-screen"><Empty title={t('notInApp')} /></div>;

  const shown = picked ?? data?.main ?? null;
  const watched = shown ? watchlist.some((w) => w.address === shown.address) : false;
  const dex = data?.sources.find((s) => s.id === 'dexscreener');
  const chartTokens: ChartToken[] = [];
  const addToken = (x: ChartToken) => !chartTokens.some((c) => c.address === x.address) && chartTokens.push(x);
  if (chartAddress) {
    const known = watchlist.find((w) => w.address === chartAddress) ?? (shown?.address === chartAddress ? shown.market : null) ?? data?.opportunities.find((o) => o.address === chartAddress)?.market;
    if (known) addToken({ address: chartAddress, symbol: known.symbol, name: known.name, logoUrl: known.logoUrl });
  }
  if (shown) addToken({ address: shown.address, symbol: shown.market.symbol, name: shown.market.name, logoUrl: shown.market.logoUrl });
  for (const w of watchlist) addToken({ address: w.address, symbol: w.symbol, name: w.name, logoUrl: w.logoUrl });

  return (
    <div className="flex h-screen">
      <Sidebar view={view} go={setView} scanner={data?.scanner ?? null} portfolio={data?.portfolio ?? null} main={shown} version={info?.version ?? ''} />
      <main className="flex min-w-0 flex-1 flex-col">
        <TopBar
          backend={backend}
          healthy={dex?.ok ?? null}
          updatedAt={shown?.market.fetchedAt ?? dex?.lastOkAt ?? null}
          scanning={data?.scanner.state === 'scanning'}
          onAnalysis={open}
        />
        {backend === 'restarting' && <p role="status" className="mx-6 mb-3 rounded-lg bg-hold/15 px-4 py-2 text-[0.95rem] text-hold">{t('backendRestarting')}</p>}

        {backend === 'failed' ? (
          <Empty title={t('backendFailed')} hint={t('backendFailedHint')} />
        ) : !data || !settings ? (
          <Loading />
        ) : view === 'settings' ? (
          <SettingsView settings={settings} save={save} sources={data.sources} info={info} />
        ) : view === 'chart' ? (
          <ChartView tokens={chartTokens} selected={chartAddress ?? shown?.address ?? null} select={setChartAddress} settings={settings} />
        ) : view === 'watchlist' ? (
          <WatchlistView items={watchlist} setItems={setWatchlist} open={open} openChart={openChart} />
        ) : view === 'positions' ? (
          <PositionsView board={positions} save={async (patch) => { await save(patch); setPositions(await call('positions:get')); }} />
        ) : view === 'paper' ? (
          <PaperView p={data.portfolio} />
        ) : view === 'news' ? (
          <NewsView back={() => setView('scanner')} />
        ) : shown ? (
          <ScannerView
            a={shown}
            pinned={picked !== null && picked.address !== data.main?.address}
            unpin={() => setPicked(null)}
            opportunities={data.opportunities}
            feed={data.pumpFeed}
            news={data.news}
            portfolio={data.portfolio}
            settings={settings}
            watched={watched}
            toggleWatch={() => void (watched ? call('watchlist:remove', { address: shown.address }) : call('watchlist:add', { input: shown.address })).then(setWatchlist).catch(() => {})}
            select={setPicked}
            openNews={() => setView('news')}
            openChart={() => openChart(shown.address)}
            setTheme={(next) => void save({ theme: next }).catch(() => {})}
          />
        ) : data.scanner.state === 'scanning' || data.scanner.state === 'starting' ? (
          <Loading step={data.scanner.step} />
        ) : (
          <Empty title={t('noResult')} hint={data.scanner.lastError ?? t('noResultHint')} />
        )}
      </main>
    </div>
  );
}

function Loading({ step }: { step?: string | null }) {
  return (
    <div className="grid flex-1 place-items-center pb-20 text-center" role="status">
      <div>
        <CatMark className="breathe mx-auto size-24" />
        <p className="mt-5 text-[1.4rem] font-medium text-ink">{t('firstScan')}</p>
        <p className="mt-1.5 text-mute">{step ?? t('firstScanHint')}</p>
      </div>
    </div>
  );
}
