'use client';
import { BrainCircuit, CircleMinus, LoaderCircle, RefreshCw, Shield, TrendingDown, TrendingUp, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { price } from '@shared/format';
import { CHART_TIMEFRAMES, TIMEFRAME_SEC } from '@shared/ta';
import type { Candle, ChartTimeframe, ChartVerdict, LiveChart, Recommendation, Settings } from '@shared/types';
import { LiveCandleChart, type ChartLevel } from '@/components/LiveCandleChart';
import { Empty, ErrorNote, glow, riskTone, TokenLogo, toneOf, Toggle, trendTone } from '@/components/ui';
import { call } from '@/lib/api';
import { t, type MessageKey } from '@/lib/i18n';
import { ago, clock, useNow } from '@/lib/use';
import { EvidenceRow, PROVIDER_LABEL } from './ScannerView';

export interface ChartToken {
  address: string;
  symbol: string;
  name: string;
  logoUrl: string | null;
}

const REC_ICON = { BUY: TrendingUp, SELL: TrendingDown, HOLD: CircleMinus, AVOID: TriangleAlert } as const;
const MEANS: Record<Recommendation, MessageKey> = { BUY: 'chartBuyMeans', SELL: 'chartSellMeans', HOLD: 'chartHoldMeans', AVOID: 'chartAvoidMeans' };
const TICK_MS = 8_000;
const AI_EVERY_MS = 3 * 60_000;

/** Folds a live price into the candles: updates the forming candle or opens the next one. */
function withTick(candles: Candle[], p: number, tf: ChartTimeframe, nowSec: number): Candle[] {
  const last = candles.at(-1);
  if (!last) return candles;
  const step = TIMEFRAME_SEC[tf];
  if (nowSec < last.time + step) {
    return [...candles.slice(0, -1), { ...last, close: p, high: Math.max(last.high, p), low: Math.min(last.low, p) }];
  }
  const time = Math.floor(nowSec / step) * step;
  return [...candles, { time, open: last.close, high: Math.max(last.close, p), low: Math.min(last.close, p), close: p, volume: 0 }];
}

export function ChartView({ tokens, selected, select, settings }: {
  tokens: ChartToken[];
  selected: string | null;
  select: (address: string) => void;
  settings: Settings;
}) {
  const [tf, setTf] = useState<ChartTimeframe>('5m');
  const [live, setLive] = useState<LiveChart | null>(null);
  const [candles, setCandles] = useState<Candle[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<'up' | 'down' | null>(null);
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || !document.hidden);
  const token = tokens.find((x) => x.address === selected) ?? tokens[0] ?? null;
  const address = token?.address ?? null;
  const viewKey = `${address}-${tf}`;
  const keyRef = useRef(viewKey);
  keyRef.current = viewKey;

  useEffect(() => {
    const onVis = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  // Candles: on open, then every 30 s (1m) or 60 s. GeckoTerminal allows only a few requests a minute.
  useEffect(() => {
    if (!address) return;
    const key = `${address}-${tf}`;
    setLive(null);
    setCandles([]);
    setError(null);
    let stop = false;
    const load = () =>
      call('chart:live', { address, timeframe: tf })
        .then((d) => {
          if (stop || keyRef.current !== key) return;
          setLive(d);
          setCandles(d.candles);
          setError(null);
        })
        .catch((e: Error) => !stop && setError(e.message));
    void load();
    if (!visible) return () => void (stop = true);
    const id = setInterval(load, tf === '1m' ? 30_000 : 60_000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [address, tf, visible]);

  // Price ticks from DEX Screener in between.
  useEffect(() => {
    if (!address || !visible) return;
    const key = `${address}-${tf}`;
    const id = setInterval(() => {
      void call('chart:tick', { address })
        .then(({ priceUsd }) => {
          if (priceUsd === null || keyRef.current !== key) return;
          setCandles((prev) => {
            const before = prev.at(-1)?.close;
            if (before !== undefined && before !== priceUsd) {
              setFlash(priceUsd > before ? 'up' : 'down');
              setTimeout(() => setFlash(null), 700);
            }
            return withTick(prev, priceUsd, tf, Date.now() / 1000);
          });
        })
        .catch(() => {});
    }, TICK_MS);
    return () => clearInterval(id);
  }, [address, tf, visible]);

  const s = live?.signal ?? null;
  const levels = useMemo<ChartLevel[]>(() => {
    if (!s) return [];
    const out: ChartLevel[] = [];
    if (s.support !== null) out.push({ price: s.support, label: t('chartSupport'), tone: '--buy' });
    if (s.resistance !== null) out.push({ price: s.resistance, label: t('chartResistance'), tone: '--avoid' });
    if (s.stop !== null && s.stop !== s.support && s.stop !== s.resistance) out.push({ price: s.stop, label: t('chartStop'), tone: '--hold' });
    return out;
  }, [s]);

  if (!token) return <div className="flex-1"><Empty title={t('liveChart')} hint={t('chartPickToken')} /></div>;

  const last = candles.at(-1);
  const first = candles.find((c) => c.time * 1000 >= Date.now() - 86_400_000);
  const day = last && first ? (last.close / first.open - 1) * 100 : null;

  return (
    <div className="rise flex min-h-0 flex-1 flex-col gap-4 px-6 pb-6">
      <header className="flex items-center gap-4">
        <div className="flex min-w-0 flex-1 gap-2 overflow-x-auto pb-1">
          {tokens.map((x) => (
            <button
              key={x.address}
              type="button"
              aria-pressed={x.address === token.address}
              onClick={() => select(x.address)}
              className={`flex shrink-0 items-center gap-2.5 rounded-full border py-1 pl-1 pr-4 text-[0.98rem] font-medium transition ${x.address === token.address ? 'border-accent bg-accent/15 text-ink' : 'border-line text-mute hover:text-ink'}`}
            >
              <TokenLogo url={x.logoUrl} symbol={x.symbol} className="size-7" />
              {x.symbol}
            </button>
          ))}
        </div>
        <div className="flex shrink-0 rounded-lg border border-line p-0.5" role="group" aria-label="Timeframe">
          {CHART_TIMEFRAMES.map((x) => (
            <button key={x} type="button" aria-pressed={tf === x} onClick={() => setTf(x)} className={`rounded-md px-3 py-1 text-[0.92rem] font-medium ${tf === x ? 'bg-accent text-white' : 'text-mute hover:text-ink'}`}>
              {x}
            </button>
          ))}
        </div>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_25.5rem] gap-5">
        <section className="card flex min-h-0 flex-col overflow-hidden">
          <header className="flex items-center gap-4 border-b border-line px-5 py-3">
            <TokenLogo url={token.logoUrl} symbol={token.symbol} className="size-11" />
            <div className="min-w-0">
              <p className="truncate text-[1.25rem] font-semibold leading-tight text-ink">{token.name} <span className="text-[1rem] font-normal text-mute">${token.symbol}</span></p>
              <p className="flex items-baseline gap-3">
                <span className={`text-[1.5rem] font-semibold tabular-nums transition-colors duration-500 ${flash === 'up' ? 'text-buy' : flash === 'down' ? 'text-avoid' : 'text-ink'}`}>{last ? price(last.close) : '—'}</span>
                {day !== null && <span className={`text-[0.98rem] font-medium ${day >= 0 ? 'text-buy' : 'text-avoid'}`}>{day >= 0 ? '▲ +' : '▼ '}{day.toFixed(1)}% (24h)</span>}
              </p>
            </div>
            <span className="ml-auto flex items-center gap-2 text-[0.85rem] font-semibold tracking-wide" style={{ color: visible ? 'var(--avoid)' : 'var(--mute)' }}>
              <span className={`size-2.5 rounded-full ${visible ? 'breathe' : ''}`} style={{ background: 'currentColor', boxShadow: visible ? glow('var(--avoid)', 0.6) : undefined }} />
              {visible ? t('liveNow') : t('chartPaused')}
            </span>
          </header>
          <div className="relative min-h-0 flex-1">
            {candles.length > 0 ? (
              <LiveCandleChart candles={candles} levels={levels} theme={settings.theme} viewKey={viewKey} />
            ) : error ? (
              <div className="grid h-full place-items-center px-10"><ErrorNote>{error}</ErrorNote></div>
            ) : live ? (
              <p className="grid h-full place-items-center text-mute">{t('chartNoCandles')}</p>
            ) : (
              <p className="flex h-full items-center justify-center gap-3 text-mute"><LoaderCircle className="size-5 animate-spin" />{t('chartLoading')}</p>
            )}
          </div>
          {error && candles.length > 0 && <p className="border-t border-line px-5 py-1.5 text-[0.85rem] text-hold">{error}</p>}
        </section>

        <SignalPanel live={live} viewKey={viewKey} address={token.address} tf={tf} />
      </div>
    </div>
  );
}

function SignalPanel({ live, viewKey, address, tf }: { live: LiveChart | null; viewKey: string; address: string; tf: ChartTimeframe }) {
  const now = useNow(15_000);
  const s = live?.signal ?? null;
  const [verdict, setVerdict] = useState<ChartVerdict | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [auto, setAuto] = useState(false);
  const lastRun = useRef<{ key: string; signal: Recommendation | null; at: number }>({ key: '', signal: null, at: 0 });
  const running = useRef(false);

  useEffect(() => {
    setVerdict(null);
    setError(null);
  }, [viewKey]);

  const run = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      // A reply for another token or timeframe is simply not shown (see `shownVerdict`).
      setVerdict(await call('chart:explain', { address, timeframe: tf }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, [address, tf]);

  // Auto: read the chart when it opens, when the rule signal flips and every few minutes.
  useEffect(() => {
    if (!auto || !s || running.current) return;
    const prev = lastRun.current;
    if (prev.key === viewKey && prev.signal === s.signal && now - prev.at < AI_EVERY_MS) return;
    lastRun.current = { key: viewKey, signal: s.signal, at: Date.now() };
    void run();
  }, [auto, s, now, viewKey, run]);

  if (!live) {
    return <section className="card grid place-items-center text-mute"><LoaderCircle className="size-6 animate-spin" /></section>;
  }
  if (!s) {
    return <section className="card grid place-items-center px-8 text-center text-mute">{t('chartNoCandles')}</section>;
  }

  const rec = verdict?.timeframe === tf && verdict.address === address ? verdict.signal : s.signal;
  const shownVerdict = verdict?.timeframe === tf && verdict.address === address ? verdict : null;
  const tone = toneOf[rec];
  const Icon = REC_ICON[rec];
  const confidence = shownVerdict?.confidence ?? s.confidence;
  const cells: [MessageKey | string, string, string?][] = [
    ['trend', s.trend, trendTone[s.trend]],
    ['RSI 14', s.rsi === null ? '—' : s.rsi.toFixed(0), s.rsi === null ? undefined : s.rsi >= 78 ? 'var(--avoid)' : s.rsi >= 50 ? 'var(--buy)' : s.rsi < 30 ? 'var(--hold)' : undefined],
    ['MACD', s.macdHist === null ? '—' : s.macdHist >= 0 ? '▲ positive' : '▼ negative', s.macdHist === null ? undefined : s.macdHist >= 0 ? 'var(--buy)' : 'var(--avoid)'],
    ['chartVolume', s.volumeChangePct === null ? '—' : `${s.volumeChangePct >= 0 ? '+' : ''}${s.volumeChangePct.toFixed(0)}%`],
    ['chartSupport', price(s.support)],
    ['chartResistance', price(s.resistance)],
  ];
  const label = (k: string) => (k === 'RSI 14' || k === 'MACD' ? k : t(k as MessageKey).replace(/:$/, ''));

  return (
    <section className="card flex min-h-0 flex-col overflow-hidden">
      <div className="border-b border-line px-5 pb-4 pt-3.5 text-center">
        <p className="text-[0.95rem] text-mute">{t('chartSignal')} · {tf}</p>
        <p key={rec + viewKey} className="rise mt-0.5 flex items-center justify-center gap-3 text-[3rem] font-bold leading-tight" style={{ color: tone, textShadow: glow(tone, 1.4) }}>
          <Icon className="size-11" strokeWidth={2.4} aria-hidden />
          {rec}
        </p>
        <p className="text-[1.02rem] font-medium text-ink">{t(MEANS[rec])}</p>
        <div className="mx-auto mt-2.5 flex max-w-[18rem] items-center gap-3">
          <div role="meter" aria-label={t('confidence')} aria-valuenow={confidence} aria-valuemin={0} aria-valuemax={100} className="h-2.5 flex-1 overflow-hidden rounded-full bg-raised" title={t('confidenceHint')}>
            <div className="h-full rounded-full transition-[width] duration-700" style={{ width: `${confidence}%`, background: tone }} />
          </div>
          <span className="text-[0.95rem] font-semibold text-ink">{confidence}%</span>
        </div>
        {shownVerdict?.ai?.downgraded && <p className="mt-2 text-[0.88rem] text-hold">{t('chartAiDowngraded')} ({t('chartRuleWas', { rec: shownVerdict.ruleSignal })})</p>}
        {s.stop !== null && <p className="mt-2 text-[0.92rem] text-soft">{t('chartStop')}: <span className="font-semibold text-ink">{price(s.stop)}</span></p>}
      </div>

      <div className="selectable min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
        <dl className="grid grid-cols-3 gap-x-3 gap-y-2.5">
          {cells.map(([k, v, color]) => (
            <div key={k}>
              <dt className="text-[0.8rem] text-mute">{label(k)}</dt>
              <dd className="truncate text-[1rem] font-semibold text-ink" style={color ? { color } : undefined}>{v}</dd>
            </div>
          ))}
        </dl>

        <div>
          <header className="mb-2 flex items-center gap-2.5">
            <BrainCircuit className="size-5.5 text-[#7a6bff]" />
            <h3 className="text-[1.08rem] font-medium text-ink">AI analizi</h3>
            {shownVerdict && (
              <span className="truncate rounded-full bg-raised px-2.5 py-0.5 text-[0.78rem] text-mute" title={shownVerdict.ai?.model ?? shownVerdict.aiNotice ?? t('builtInHint')}>
                {shownVerdict.ai ? PROVIDER_LABEL[shownVerdict.ai.provider] : t('builtIn')}
              </span>
            )}
            <span className="ml-auto flex items-center gap-2 text-[0.85rem] text-mute" title={t('chartAiAutoHint')}>
              {t('chartAiAuto')}
              <Toggle on={auto} onChange={setAuto} label={t('chartAiAutoHint')} />
            </span>
          </header>
          {shownVerdict ? (
            <div key={shownVerdict.createdAt} className="rise space-y-2.5 text-[0.98rem] leading-[1.5] text-soft">
              <ActionBanner rec={shownVerdict.signal} />
              <p>{shownVerdict.summary}</p>
              {shownVerdict.points.length > 0 && (
                <>
                  <p className="pt-1 text-[0.85rem] font-medium uppercase tracking-wide text-mute">Al / sat şərtləri</p>
                  <ul className="space-y-1.5">
                    {shownVerdict.points.map((p) => <PointRow key={p} text={p} />)}
                  </ul>
                </>
              )}
              {shownVerdict.aiNotice && <p className="text-[0.85rem] text-hold">{shownVerdict.aiNotice}</p>}
              <p className="text-[0.82rem] text-mute">Son analiz: {clock(shownVerdict.createdAt)}</p>
            </div>
          ) : busy ? (
            <p className="flex items-center gap-2.5 text-mute"><LoaderCircle className="size-4.5 animate-spin" />{t('chartAiRunning')}</p>
          ) : null}
          {error && <div className="mt-2"><ErrorNote>{error}</ErrorNote></div>}
          <button
            type="button"
            disabled={busy}
            onClick={() => void run()}
            className="mt-3 flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-[#5b50f0] to-[#3d31b4] text-[0.95rem] font-medium text-white transition hover:brightness-115 disabled:opacity-60"
          >
            {busy ? <LoaderCircle className="size-4.5 animate-spin" /> : <RefreshCw className="size-4.5" />}
            {t(busy ? 'chartAiRunning' : 'chartAiRun')}
          </button>
        </div>

        <div>
          <p className="mb-1.5 text-[0.85rem] font-medium uppercase tracking-wide text-mute">{t('chartWhy')}</p>
          <ul className="space-y-1.5 [&_li]:text-[0.95rem]! [&_svg]:size-5!">
            {s.evidence.map((e) => <EvidenceRow key={e.code + e.text} e={e} />)}
          </ul>
        </div>

        <p className="flex items-center gap-2.5 rounded-lg bg-raised px-3 py-2 text-[0.88rem] text-soft">
          <Shield className="size-5 shrink-0" style={{ color: live.engine ? riskTone[live.engine.risk] : 'var(--mute)' }} />
          {live.engine ? t('chartEngine', { rec: live.engine.recommendation, risk: live.engine.risk }) : t('chartNoEngine')}
        </p>
        <p className="text-[0.8rem] leading-snug text-mute">{t('chartDisclaimer')}</p>
      </div>
    </section>
  );
}

/** The Azerbaijani action, as loud as the signal deserves. */
const ACTION: Record<Recommendation, { title: string; note: string }> = {
  BUY: { title: 'ALMAQ OLAR', note: 'Qrafik indi alışı dəstəkləyir' },
  SELL: { title: 'SATMAQ OLAR', note: 'Əlində varsa, qrafik satışı göstərir' },
  HOLD: { title: 'GÖZLƏ', note: 'Nə almaq, nə satmaq üçün aydın siqnal yoxdur' },
  AVOID: { title: 'ALMA', note: 'Təhlükəsizlik riski tapılıb' },
};

function ActionBanner({ rec }: { rec: Recommendation }) {
  const tone = toneOf[rec];
  const Icon = REC_ICON[rec];
  return (
    <div className="flex items-center gap-3.5 rounded-xl border px-4 py-2.5" style={{ borderColor: `color-mix(in srgb, ${tone} 55%, transparent)`, background: `color-mix(in srgb, ${tone} 14%, transparent)`, boxShadow: glow(tone, 0.8) }}>
      <Icon className="size-8 shrink-0" style={{ color: tone }} strokeWidth={2.4} />
      <div className="leading-tight">
        <p className="text-[1.45rem] font-bold tracking-wide" style={{ color: tone }}>{ACTION[rec].title}</p>
        <p className="text-[0.9rem] text-soft">{ACTION[rec].note}</p>
      </div>
    </div>
  );
}

/** "Almaq üçün:" in green, "Satmaq üçün:" in red, "Diqqət:" in yellow. */
function PointRow({ text }: { text: string }) {
  const m = /^(Almaq üçün|Satmaq üçün|Diqqət):\s*/i.exec(text);
  const label = m?.[1] ?? null;
  const color = !label ? 'var(--mute)' : /^al/i.test(label) ? 'var(--buy)' : /^sat/i.test(label) ? 'var(--avoid)' : 'var(--hold)';
  return (
    <li className="flex gap-2.5 rounded-lg bg-raised px-3 py-1.5">
      <span className="mt-2 size-2 shrink-0 rounded-full" style={{ background: color }} />
      <span>{label && <b className="font-semibold" style={{ color }}>{label}: </b>}{m ? text.slice(m[0].length) : text}</span>
    </li>
  );
}
