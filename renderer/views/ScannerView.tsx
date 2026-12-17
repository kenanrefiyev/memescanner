'use client';
import {
  ArrowRight, ChartCandlestick, ChartNoAxesColumn, CircleAlert, CircleCheck, CircleHelp, CircleMinus, CircleX, Globe, Lightbulb, Moon, Newspaper, Rocket, Shield,
  Sparkles, Star, Sun, TrendingDown, TrendingUp, TriangleAlert, Undo2, Users, WalletCards,
} from 'lucide-react';
import { useState } from 'react';
import { price, usd } from '@shared/format';
import type { Analysis, Evidence, NewsItem, Portfolio, PumpFeedStatus, Settings } from '@shared/types';
import { passedOf, PumpVerdict, VERDICT_TONE, verdictLabel } from '@/components/PumpPanel';
import { Sparkline, SolanaMark, TelegramMark, XMark } from '@/components/art';
import { BuyDialog, DetailsDialog } from '@/components/dialogs';
import { TopTraders } from '@/components/TopTraders';
import { PriceChart } from '@/components/PriceChart';
import { glow, IconButton, RecBadge, riskTone, TokenLogo, toneOf, trendTone } from '@/components/ui';
import { openLink } from '@/lib/api';
import { t } from '@/lib/i18n';
import { ago, useNow } from '@/lib/use';

const REC_ICON = { BUY: TrendingUp, SELL: TrendingDown, HOLD: CircleMinus, AVOID: TriangleAlert } as const;
export const PROVIDER_LABEL = { gemini: 'Gemini', groq: 'Groq', openrouter: 'OpenRouter', deepseek: 'DeepSeek' } as const;

const KIND = {
  bullish: { icon: CircleCheck, color: 'var(--buy)' },
  bearish: { icon: CircleX, color: 'var(--avoid)' },
  risk: { icon: CircleAlert, color: 'var(--hold)' },
  missing: { icon: CircleHelp, color: 'var(--mute)' },
} as const;

export function EvidenceRow({ e }: { e: Evidence }) {
  const { icon: Icon, color } = KIND[e.kind];
  return (
    <li className="flex items-center gap-4 text-[1.08rem] text-soft">
      <Icon className="size-6 shrink-0" style={{ color }} strokeWidth={2.2} />
      <span className="truncate" title={e.text}>{e.text}</span>
    </li>
  );
}

/** Three lines that justify the decision. At least one always shows what speaks against it. */
function highlights(a: Analysis): Evidence[] {
  const of = (...kinds: Evidence['kind'][]) => a.evidence.filter((e) => kinds.includes(e.kind));
  const market = ['trend', 'volume', 'buyers', 'rsi', 'liquidity'];
  const good = of('bullish').sort((x, y) => (market.indexOf(x.code) + 1 || 9) - (market.indexOf(y.code) + 1 || 9));
  const bad = a.recommendation === 'AVOID' ? of('risk', 'bearish', 'missing') : of('bearish', 'risk', 'missing');
  const wantBad = { BUY: 1, HOLD: 2, SELL: 3, AVOID: 3 }[a.recommendation];
  const picked = [...good.slice(0, 3 - Math.min(wantBad, bad.length)), ...bad.slice(0, wantBad)];
  return [...picked, ...a.evidence.filter((e) => !picked.includes(e))].slice(0, 3);
}

export function ScannerView({ a, pinned, unpin, opportunities, feed, news, portfolio, settings, watched, toggleWatch, select, openNews, openChart, setTheme }: {
  a: Analysis;
  pinned: boolean;
  unpin: () => void;
  opportunities: Analysis[];
  feed: PumpFeedStatus;
  news: NewsItem[];
  portfolio: Portfolio;
  settings: Settings;
  watched: boolean;
  toggleWatch: () => void;
  select: (a: Analysis) => void;
  openNews: () => void;
  openChart: () => void;
  setTheme: (theme: Settings['theme']) => void;
}) {
  const [dialog, setDialog] = useState<'details' | 'buy' | null>(null);
  return (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,684fr)_minmax(0,512fr)] grid-rows-[minmax(0,236fr)_minmax(0,386fr)_minmax(0,219fr)] gap-x-5 gap-y-[1.4rem] px-6 pb-6">
      <Hero a={a} pinned={pinned} unpin={unpin} theme={settings.theme} setTheme={setTheme} />
      <AnalysisCard a={a} watched={watched} toggleWatch={toggleWatch} openBuy={() => setDialog('buy')} openDetails={() => setDialog('details')} />
      <SideCard a={a} pinned={pinned} news={news} openNews={openNews} />
      <Opportunities list={opportunities} current={a.address} select={select} feed={feed} pumpOnly={settings.pumpOnly} />
      <Overview a={a} theme={settings.theme} openChart={openChart} />
      {dialog === 'details' && <DetailsDialog a={a} onClose={() => setDialog(null)} />}
      {dialog === 'buy' && <BuyDialog a={a} cash={portfolio.cash} onClose={() => setDialog(null)} />}
    </div>
  );
}

function Hero({ a, pinned, unpin, theme, setTheme }: { a: Analysis; pinned: boolean; unpin: () => void; theme: Settings['theme']; setTheme: (t: Settings['theme']) => void }) {
  const now = useNow(15_000);
  const { market: m, recommendation: rec } = a;
  const tone = toneOf[rec];
  const Icon = REC_ICON[rec];
  const change = m.priceChange.h24;
  const day = a.chart.slice(a.chartTimeframe === '15m' ? -96 : -24);
  return (
    <section className="card relative col-span-2 grid min-h-0 grid-cols-[minmax(0,478fr)_minmax(0,377fr)_minmax(0,360fr)] overflow-hidden">
      <div key={a.address} className="rise flex min-w-0 items-center gap-10 pl-6 pr-4">
        <TokenLogo url={m.logoUrl} symbol={m.symbol} className="size-[10.2rem] shadow-[0_0_calc(1.6rem*var(--glow))_rgb(247_180_46/0.18)]" />
        <div className="min-w-0">
          <h1 className={`truncate font-semibold leading-tight text-ink ${m.name.length > 9 ? 'text-[1.7rem]' : 'text-[2.35rem]'}`} title={m.name}>{m.name}</h1>
          <p className="mt-0.5 flex items-center gap-3.5 text-[1.45rem] text-mute">
            <span className="truncate">${m.symbol}</span>
            <SolanaMark className="h-4.5 shrink-0" />
          </p>
          <p className={`mt-1.5 font-semibold text-ink ${m.priceUsd === null ? 'text-[1.2rem]' : 'text-[2.05rem]'}`}>{m.priceUsd === null ? t('priceUnavailable') : price(m.priceUsd)}</p>
          <p className="mt-0.5 text-[1.25rem] font-medium" style={{ color: change === null ? 'var(--mute)' : change >= 0 ? 'var(--buy)' : 'var(--avoid)' }}>
            {change === null ? <span className="text-[1rem]">{t('changeUnavailable')}</span> : `${change >= 0 ? '▲ +' : '▼ '}${change.toFixed(1)}% (24h)`}
          </p>
        </div>
      </div>

      <div className="relative my-8 flex flex-col items-center justify-center border-x border-line px-8">
        <span className="rounded-full border px-4.5 py-1 text-[1.05rem] font-medium" style={{ color: tone, borderColor: `color-mix(in srgb, ${tone} 45%, transparent)`, background: `color-mix(in srgb, ${tone} 18%, transparent)`, boxShadow: glow(tone, 1) }}>
          {t('recommendation')}
        </span>
        <p key={rec + a.address} className="rise flex items-center gap-5 font-bold leading-[1.25]" style={{ color: tone, fontSize: rec === 'AVOID' ? '4.1rem' : '5rem', textShadow: glow(tone, 1.6) }}>
          <Icon className="size-[4.2rem]" strokeWidth={2.4} aria-hidden />
          {rec}
        </p>
        <p className="text-[1.25rem] text-soft" title={t('confidenceHint')}>
          {t('confidence')} <span className="font-semibold text-ink">{a.confidence}%</span>
        </p>
        <div role="meter" aria-label={t('confidence')} aria-valuenow={a.confidence} aria-valuemin={0} aria-valuemax={100} className="mt-2 h-3.5 w-full overflow-hidden rounded-full bg-raised">
          <div className="h-full rounded-full transition-[width] duration-700" style={{ width: `${a.confidence}%`, background: tone, boxShadow: glow(tone, 0.7) }} />
        </div>
      </div>

      <div className="relative min-w-0">
        <div className="relative z-10 flex items-center gap-4 pl-6 pt-9">
          <Shield className="size-8 shrink-0" style={{ color: riskTone[a.risk] }} strokeWidth={2.2} />
          <div>
            <p className="text-[0.98rem] text-soft">{t('riskLevel')}</p>
            <p className="text-[1.25rem] font-semibold leading-snug" style={{ color: riskTone[a.risk] }}>{a.risk}</p>
          </div>
        </div>
        <div className="relative z-10 flex items-center gap-4 pl-6 pt-4">
          {a.trend === 'Bearish' ? <TrendingDown className="size-8 shrink-0" style={{ color: trendTone[a.trend] }} /> : <TrendingUp className="size-8 shrink-0" style={{ color: trendTone[a.trend] }} />}
          <div>
            <p className="text-[0.98rem] text-soft">{t('trend')}</p>
            <p className="text-[1.25rem] font-semibold leading-snug" style={{ color: trendTone[a.trend] }}>{a.trend}</p>
          </div>
        </div>
        <Sparkline points={day} color={trendTone[a.trend]} className="absolute bottom-0 right-0 h-[58%] w-[92%]" label={`${m.symbol}, 24h`} />
        <button
          type="button"
          aria-label={t('switchTheme')}
          title={t('switchTheme')}
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          className="absolute right-3 top-3 z-10 flex rounded-full border border-line bg-[var(--page)] p-0.5"
        >
          {([['light', Sun], ['dark', Moon]] as const).map(([name, I]) => (
            <span key={name} className={`grid size-7 place-items-center rounded-full ${theme === name ? 'bg-accent text-white' : 'text-mute'}`}>
              <I className="size-4" />
            </span>
          ))}
        </button>
      </div>

      <div className="absolute left-6 top-3 flex items-center gap-3 text-[0.85rem] text-mute">
        <span>{t('analyzedAt', { ago: ago(a.createdAt, now) })}</span>
        {pinned && (
          <button type="button" onClick={unpin} className="flex items-center gap-1.5 rounded-md px-1.5 text-accent-soft hover:bg-raised">
            <Undo2 className="size-3.5" />
            {t('backToTop')}
          </button>
        )}
      </div>
    </section>
  );
}

const LINKS = [['website', Globe], ['telegram', TelegramMark], ['x', XMark]] as const;

/** Only the links the project really has; nothing is shown when there are none. */
function ProjectLinks({ links }: { links: Analysis['market']['links'] }) {
  const found = LINKS.flatMap(([key, Icon]) => (links?.[key] ? [{ key, Icon, url: links[key] }] : []));
  if (!found.length) return null;
  return (
    <div className="-ml-2 flex shrink-0 items-center gap-1 pt-1">
      {found.map(({ key, Icon, url }) => (
        <button key={key} type="button" onClick={() => openLink(url)} title={`${url}\n${t('linksHint')}`} className="flex items-center gap-1.5 rounded-md px-2 text-[0.95rem] leading-[1.5] text-accent-soft hover:bg-raised">
          <Icon className="size-4 shrink-0" />
          {t(key)}
        </button>
      ))}
    </div>
  );
}

function AnalysisCard({ a, watched, toggleWatch, openBuy, openDetails }: { a: Analysis; watched: boolean; toggleWatch: () => void; openBuy: () => void; openDetails: () => void }) {
  return (
    <section className="card flex min-h-0 flex-col px-6 pb-3 pt-3.5">
      <header className="flex items-center gap-5">
        <Sparkles className="size-8 text-[#7a6bff]" strokeWidth={2} />
        <h2 className="text-[1.6rem] font-medium text-ink">{t('aiAnalysis')}</h2>
        <span className="truncate rounded-full bg-raised px-3 py-1 text-[0.85rem] text-mute" title={a.ai ? a.ai.model : a.aiNotice ?? t('builtInHint')}>
          {a.ai ? PROVIDER_LABEL[a.ai.provider] : t('builtIn')}
        </span>
        <div className="ml-auto flex items-center gap-1">
          <button type="button" onClick={openBuy} className="flex items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-[0.95rem] text-accent-soft hover:bg-raised">
            <WalletCards className="size-4.5" />
            {t('simulateBuy')}
          </button>
          <IconButton label={t(watched ? 'unwatch' : 'watch')} aria-pressed={watched} onClick={toggleWatch}>
            <Star className="size-5.5" fill={watched ? 'var(--hold)' : 'none'} stroke={watched ? 'var(--hold)' : 'currentColor'} />
          </IconButton>
        </div>
      </header>
      <div key={a.id} className="selectable rise mt-1 min-h-0 flex-1 overflow-y-auto text-[1.06rem] leading-[1.45] text-soft">
        {a.pump && <PumpVerdict p={a.pump} address={a.address} />}
        {a.summary}
      </div>
      <ProjectLinks links={a.market.links} />
      <div className="mt-1.5 flex items-end gap-4 border-t border-line py-2">
        <ul className="min-w-0 flex-1 space-y-1">
          {highlights(a).map((e) => (
            <EvidenceRow key={e.code + e.text} e={e} />
          ))}
        </ul>
        <button type="button" onClick={openDetails} className="flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-[0.95rem] text-accent-soft hover:bg-raised">
          {t('details', { n: a.evidence.length })}
          <ArrowRight className="size-4" />
        </button>
      </div>
      <div className="-mx-1.5 flex items-center gap-4 rounded-xl border border-line bg-raised px-3.5 py-2 text-[1rem] leading-[1.4]">
        <Lightbulb className="size-7 shrink-0 text-hold" />
        <div className="selectable min-w-0">
          <p><span className="font-medium text-ink">{t('entry')}</span> {a.entry}</p>
          <p><span className="font-medium text-ink">{t('invalidation')}</span> {a.invalidation}</p>
        </div>
      </div>
    </section>
  );
}

export function NewsThumb({ n, className }: { n: NewsItem; className: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className={`grid shrink-0 place-items-center overflow-hidden rounded-xl bg-black ${className}`}>
      {n.imageUrl && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={n.imageUrl} alt="" referrerPolicy="no-referrer" loading="lazy" draggable={false} onError={() => setFailed(true)} className="size-full object-cover" />
      ) : (
        <SolanaMark className="w-1/2" />
      )}
    </span>
  );
}

/** Opens on the traders when the user picked a token, and on the news otherwise. A click decides for good. */
function SideCard({ a, pinned, news, openNews }: { a: Analysis; pinned: boolean; news: NewsItem[]; openNews: () => void }) {
  const [chosen, choose] = useState<'traders' | 'news' | null>(null);
  const now = useNow(30_000);
  const tab = chosen ?? (pinned ? 'traders' : 'news');
  return (
    <section className="card flex min-h-0 flex-col px-5 pb-3 pt-4">
      <header className="flex items-center gap-5 border-b border-line">
        {([['news', 'latestNews', Newspaper], ['traders', 'topTraders', Users]] as const).map(([id, label, Icon]) => (
          <button key={id} type="button" aria-pressed={tab === id} onClick={() => choose(id)} className={`-mb-px flex items-center gap-2.5 whitespace-nowrap border-b-2 pb-2.5 text-[1.3rem] font-medium ${tab === id ? 'border-accent text-ink' : 'border-transparent text-mute hover:text-soft'}`}>
            <Icon className="size-6 text-[#7a6bff]" strokeWidth={2} />
            {t(label)}
          </button>
        ))}
        {tab === 'news' && (
          <button type="button" onClick={openNews} className="mb-2 ml-auto flex items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 py-1 text-[1rem] text-accent-soft hover:bg-raised">
            {t('viewAll')} <ArrowRight className="size-4.5" />
          </button>
        )}
      </header>
      {tab === 'traders' ? (
        <TopTraders a={a} />
      ) : news.length ? (
        <ul className="flex min-h-0 flex-1 flex-col divide-y divide-line">
          {news.slice(0, 3).map((n) => (
            <li key={n.id} className="min-h-0 flex-1">
              <button type="button" onClick={() => openLink(n.url)} title={n.title} className="group flex size-full items-center gap-6 text-left">
                <NewsThumb n={n} className="h-[86%] w-[8.2rem]" />
                <span className="min-w-0">
                  <span className="line-clamp-2 text-[1.14rem] font-medium leading-[1.35] text-ink group-hover:text-accent-soft">{n.title}</span>
                  <span className="mt-1 block truncate text-[0.95rem] text-mute">{ago(n.publishedAt, now)} &nbsp;•&nbsp; {n.source}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="grid flex-1 place-items-center px-8 text-center text-mute">{t('noNews')}</p>
      )}
    </section>
  );
}

function Opportunities({ list, current, select, feed, pumpOnly }: { list: Analysis[]; current: string; select: (a: Analysis) => void; feed: PumpFeedStatus; pumpOnly: boolean }) {
  const now = useNow(15_000);
  const live = feed.state === 'live';
  return (
    <section className="card flex min-h-0 flex-col pb-2 pl-6 pr-3 pt-3">
      <header className="flex items-center gap-5 pb-1.5">
        <Rocket className="size-7 text-[#8fc07a]" />
        <h2 className="text-[1.25rem] font-medium text-ink">{t('opportunities')}</h2>
        {pumpOnly ? (
          <span
            className={`flex items-center gap-2 rounded-full px-4 py-1 text-[0.95rem] font-medium ${live ? 'bg-buy/15 text-buy' : 'bg-raised text-mute'}`}
            title={t('pumpFeedHint', { g: feed.graduations, w: feed.smartTrades })}
          >
            <span className={`size-2 rounded-full ${live ? 'breathe bg-buy' : 'bg-mute'}`} />
            {t(live ? 'pumpLive' : feed.state === 'off' ? 'pumpOff' : 'pumpConnecting')}
          </span>
        ) : (
          <span className="rounded-full bg-buy/15 px-4 py-1 text-[0.95rem] font-medium text-buy">{t('realtime')}</span>
        )}
      </header>
      {list.length ? (
        <ul className="min-h-0 flex-1 snap-y overflow-y-auto pr-3">
          {list.map((o) => (
            <li key={o.address} className="h-1/3 min-h-[3.3rem] snap-start border-b border-line last:border-0">
              <button type="button" onClick={() => select(o)} aria-current={o.address === current} className="flex size-full items-center gap-5 rounded-lg px-1 text-left transition hover:bg-raised">
                <TokenLogo url={o.market.logoUrl} symbol={o.market.symbol} className="size-[2.9rem]" />
                <span className="min-w-0 flex-1 leading-tight">
                  <span className="block truncate text-[1.12rem] font-semibold text-ink">{o.market.symbol}</span>
                  <span className="mt-0.5 block truncate text-[0.95rem] text-mute" title={o.pump?.plain.join('\n') ?? o.reason}>{o.pump?.headline ?? o.reason}</span>
                </span>
                <span className="shrink-0 whitespace-nowrap text-right text-[0.88rem] leading-tight text-mute">
                  {o.pump ? (
                    <>
                      <span className="block font-medium" style={{ color: VERDICT_TONE[o.pump.verdict] }}>{verdictLabel(o.pump.verdict)}</span>
                      {t('checksShort', { n: passedOf(o.pump) })} · {ago(o.createdAt, now)}
                    </>
                  ) : (
                    <>
                      <span className="block" style={{ color: riskTone[o.risk] }}>{o.risk} risk</span>
                      {ago(o.createdAt, now)}
                    </>
                  )}
                </span>
                <RecBadge rec={o.recommendation} />
                <span className="w-11 shrink-0 text-right text-[1.12rem] font-semibold text-ink" title={t('confidenceHint')}>{o.confidence}%</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="grid flex-1 place-items-center px-6 text-center text-mute">{t(pumpOnly ? 'noPumpOpportunities' : 'noOpportunities')}</p>
      )}
    </section>
  );
}

function Overview({ a, theme, openChart }: { a: Analysis; theme: string; openChart: () => void }) {
  const { market: m, chart } = a;
  const up = chart.length > 1 && chart.at(-1)!.value >= chart[0]!.value;
  const cells = [
    [m.marketCap !== null || m.fdv === null ? t('marketCap') : t('fdv'), m.marketCap ?? m.fdv],
    [t('volume24'), m.volume.h24],
    [t('liquidity'), m.liquidityUsd],
  ] as const;
  return (
    <section className="card relative flex min-h-0 flex-col overflow-hidden">
      <header className="pointer-events-none absolute inset-x-5 top-3.5 z-10 flex items-center gap-3.5">
        <ChartNoAxesColumn className="size-7 text-[#6fb3d9]" strokeWidth={2.4} />
        <h2 className="text-[1.25rem] font-medium text-ink">{t('marketOverview')}</h2>
        <span className="truncate text-[0.9rem] text-mute">
          {m.symbol}
          {a.chartTimeframe && `, ${t(a.chartTimeframe === '1h' ? 'chart1h' : 'chart15m')}`}
        </span>
        <button type="button" onClick={openChart} className="pointer-events-auto ml-auto flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-[0.95rem] text-accent-soft hover:bg-raised">
          <ChartCandlestick className="size-4.5" />
          {t('openLiveChart')}
        </button>
      </header>
      <div className="min-h-0 flex-1 pt-6">
        {chart.length > 1 ? <PriceChart points={chart} tone={up ? '--buy' : '--avoid'} theme={theme} /> : <p className="grid h-full place-items-center text-mute">{t('noChart')}</p>}
      </div>
      <dl className="grid grid-cols-3 divide-x divide-line py-3.5 text-center">
        {cells.map(([label, value]) => (
          <div key={label} className="flex flex-col-reverse">
            <dt className="text-[0.98rem] text-mute">{label}</dt>
            <dd className={value === null ? 'text-[1rem] leading-8 text-mute' : 'text-[1.28rem] font-semibold text-ink'}>{value === null ? t('unavailable') : usd(value)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
