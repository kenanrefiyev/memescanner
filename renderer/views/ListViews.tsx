'use client';
import { ArrowLeft, ChartCandlestick, LoaderCircle, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { price } from '@shared/format';
import type { Analysis, NewsItem, Portfolio, WatchlistItem } from '@shared/types';
import { Button, Dialog, Empty, ErrorNote, IconButton, RecBadge, riskTone, TokenLogo } from '@/components/ui';
import { call, openLink } from '@/lib/api';
import { t, type MessageKey } from '@/lib/i18n';
import { ago, money, tone, useAction, useNow } from '@/lib/use';
import { NewsThumb } from './ScannerView';

export function Page({ title, intro, action, children }: { title: string; intro?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="rise min-h-0 flex-1 overflow-y-auto px-10 pb-8 pt-4">
      <header className="mb-6 flex items-end justify-between gap-8">
        <div>
          <h1 className="text-[1.9rem] font-semibold text-ink">{title}</h1>
          {intro && <p className="mt-1 max-w-[48rem] text-[1rem] text-mute">{intro}</p>}
        </div>
        {action}
      </header>
      {children}
    </div>
  );
}

export function NewsView({ back }: { back: () => void }) {
  const now = useNow(30_000);
  const [news, setNews] = useState<NewsItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    call('news:list').then(setNews).catch((e: Error) => setError(e.message));
  }, []);
  return (
    <Page title={t('latestNews')} intro={t('newsIntro')} action={<Button onClick={back}><ArrowLeft className="size-4.5" />{t('back')}</Button>}>
      {error && <ErrorNote>{error}</ErrorNote>}
      {!news && !error && <LoaderCircle className="mx-auto mt-20 size-8 animate-spin text-mute" />}
      {news?.length === 0 && <Empty title={t('noNews')} />}
      <ul className="grid grid-cols-2 gap-4">
        {news?.map((n) => (
          <li key={n.id}>
            <button type="button" onClick={() => openLink(n.url)} className="card group flex h-full w-full items-center gap-5 p-4 text-left transition hover:border-accent-soft">
              <NewsThumb n={n} className="h-[5.4rem] w-32" />
              <span className="min-w-0">
                <span className="line-clamp-2 text-[1.06rem] font-medium leading-snug text-ink">{n.title}</span>
                <span className="mt-1.5 block text-[0.9rem] text-mute">
                  {ago(n.publishedAt, now)} &nbsp;•&nbsp; {n.source}{n.topics.length > 0 && <> &nbsp;•&nbsp; {n.topics.join(', ')}</>}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Page>
  );
}

export function WatchlistView({ items, setItems, open, openChart }: { items: WatchlistItem[]; setItems: (w: WatchlistItem[]) => void; open: (a: Analysis) => void; openChart: (address: string) => void }) {
  const now = useNow(15_000);
  const [input, setInput] = useState('');
  const { busy, error, run } = useAction();
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (input.trim() && (await run(async () => setItems(await call('watchlist:add', { input: input.trim() }))))) setInput('');
  };
  return (
    <Page title={t('navWatchlist')} intro={t('watchlistIntro')}>
      <form onSubmit={add} className="mb-4 flex max-w-[46rem] gap-3">
        <input value={input} onChange={(e) => setInput(e.target.value)} maxLength={300} spellCheck={false} aria-label={t('inputPlaceholder')} placeholder={t('inputPlaceholder')} className="field flex-1" />
        <Button type="submit" tone="primary" disabled={busy || !input.trim()}>
          {busy ? <LoaderCircle className="size-4.5 animate-spin" /> : <Plus className="size-4.5" />}
          {t('add')}
        </Button>
      </form>
      {error && <div className="mb-4 max-w-[46rem]"><ErrorNote>{error}</ErrorNote></div>}
      {items.length === 0 ? (
        <div className="card h-64"><Empty title={t('watchlistEmpty')} hint={t('watchlistEmptyHint')} /></div>
      ) : (
        <ul className="card divide-y divide-line px-5">
          {items.map((w) => {
            const a = w.analysis;
            const change = a?.market.priceChange.h24 ?? null;
            return (
              <li key={w.address} className="flex items-center gap-4 py-3">
                <button type="button" disabled={!a} onClick={() => a && open(a)} className="flex min-w-0 flex-1 items-center gap-5 rounded-lg p-1 text-left transition enabled:hover:bg-raised">
                  <TokenLogo url={w.logoUrl} symbol={w.symbol} className="size-12" />
                  <span className="w-48 min-w-0">
                    <span className="block truncate text-[1.1rem] font-semibold text-ink">{w.symbol}</span>
                    <span className="block truncate text-[0.92rem] text-mute">{w.name}</span>
                  </span>
                  {a ? (
                    <>
                      <span className="w-36 text-right">
                        <span className="block font-semibold text-ink">{price(a.market.priceUsd)}</span>
                        <span className={`text-[0.92rem] ${tone(change)}`}>{change === null ? '—' : `${change > 0 ? '+' : ''}${change.toFixed(1)}%`}</span>
                      </span>
                      <span className="min-w-0 flex-1 truncate pl-4 text-[0.98rem]" title={a.reason}>{a.reason}</span>
                      <span className="w-28 text-right text-[0.9rem] text-mute">
                        <span className="block" style={{ color: riskTone[a.risk] }}>{a.risk} risk</span>
                        {ago(a.createdAt, now)}
                      </span>
                      <RecBadge rec={a.recommendation} />
                    </>
                  ) : (
                    <span className="breathe flex-1 text-mute">{t('waiting')}</span>
                  )}
                </button>
                <IconButton label={t('openLiveChart')} onClick={() => openChart(w.address)}>
                  <ChartCandlestick className="size-5" />
                </IconButton>
                <IconButton label={t('remove')} onClick={() => void run(async () => setItems(await call('watchlist:remove', { address: w.address })))}>
                  <Trash2 className="size-5" />
                </IconButton>
              </li>
            );
          })}
        </ul>
      )}
    </Page>
  );
}

const Th = ({ children, left }: { children?: ReactNode; left?: boolean }) => <th className={`pb-2 font-medium ${left ? 'text-left' : 'text-right'}`}>{children}</th>;

export function PaperView({ p }: { p: Portfolio }) {
  const { busy, error, run } = useAction();
  const [resetting, setResetting] = useState(false);
  const stats: [MessageKey, string, string][] = [
    ['equity', money(p.equity), tone(p.equity === null ? null : p.equity - p.startingBalance)],
    ['cash', money(p.cash), 'text-ink'],
    ['unrealized', money(p.unrealizedUsd, true), tone(p.unrealizedUsd)],
    ['realized', money(p.realizedUsd, true), tone(p.realizedUsd)],
    ['winRate', p.winRate === null ? '—' : `${p.winRate.toFixed(0)}%`, 'text-ink'],
    ['fees', money(p.feesUsd), 'text-ink'],
    ['best', p.bestTradeUsd === null ? '—' : `${money(p.bestTradeUsd, true)} / ${money(p.worstTradeUsd, true)}`, 'text-ink'],
  ];
  const sell = (positionId: number, percent: number) => void run(() => call('paper:sell', { positionId, percent }));
  return (
    <Page title={t('navPaper')} intro={t('paperIntro')} action={<Button tone="danger" disabled={!p.trades.length} onClick={() => setResetting(true)}>{t('reset')}</Button>}>
      <dl className="card mb-5 flex justify-between gap-4 px-7 py-5">
        {stats.map(([label, value, color]) => (
          <div key={label}>
            <dt className="text-[0.92rem] text-mute">{t(label)}{label === 'winRate' && p.closedPositions > 0 && ` (${t('closedCount', { n: p.closedPositions })})`}</dt>
            <dd className={`mt-1 whitespace-nowrap text-[1.3rem] font-semibold ${color}`}>{value}</dd>
          </div>
        ))}
      </dl>
      {error && <div className="mb-4"><ErrorNote>{error}</ErrorNote></div>}

      <section className="card mb-5 px-7 py-5">
        <h2 className="mb-3 text-[1.25rem] font-medium text-ink">{t('openPositions')}</h2>
        {p.open.length === 0 ? <p className="text-mute">{t('noPositions')}</p> : (
          <table className="w-full text-right text-[0.98rem]">
            <thead className="text-[0.88rem] text-mute">
              <tr><Th left>{t('colToken')}</Th><Th>{t('colEntry')}</Th><Th>{t('colNow')}</Th><Th>{t('colCost')}</Th><Th>{t('colValue')}</Th><Th>{t('colPl')}</Th><Th /></tr>
            </thead>
            <tbody>
              {p.open.map((x) => (
                <tr key={x.id} className="border-t border-line text-ink">
                  <td className="py-3 text-left"><span className="flex items-center gap-3 font-semibold"><TokenLogo url={x.logoUrl} symbol={x.symbol} className="size-9" />{x.symbol}</span></td>
                  <td>{price(x.avgEntryPrice)}</td>
                  <td>{price(x.lastPrice)}</td>
                  <td>{money(x.costUsd)}</td>
                  <td>{money(x.valueUsd)}</td>
                  <td className={`font-semibold ${tone(x.unrealizedUsd)}`}>{money(x.unrealizedUsd, true)}{x.unrealizedUsd !== null && x.costUsd > 0 && ` (${((x.unrealizedUsd / x.costUsd) * 100).toFixed(1)}%)`}</td>
                  <td>
                    <span className="flex justify-end gap-2 pl-6">
                      <Button disabled={busy} className="px-3! py-1.5!" onClick={() => sell(x.id, 50)}>{t('sell50')}</Button>
                      <Button disabled={busy} className="px-3! py-1.5!" onClick={() => sell(x.id, 100)}>{t('sellAll')}</Button>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="card px-7 py-5">
        <h2 className="mb-3 text-[1.25rem] font-medium text-ink">{t('tradeHistory')}</h2>
        {p.trades.length === 0 ? <p className="text-mute">{t('noTrades')}</p> : (
          <table className="w-full text-right text-[0.95rem]">
            <thead className="text-[0.88rem] text-mute">
              <tr><Th left>{t('colTime')}</Th><Th left>{t('colToken')}</Th><Th left>{t('colSide')}</Th><Th>{t('colExit')}</Th><Th>{t('colAmount')}</Th><Th>{t('colFee')}</Th><Th>{t('colSlippage')}</Th><Th>{t('colPl')}</Th></tr>
            </thead>
            <tbody>
              {p.trades.map((x) => (
                <tr key={x.id} className="border-t border-line">
                  <td className="py-2 text-left text-mute">{new Date(x.createdAt).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</td>
                  <td className="text-left font-medium text-ink">{x.symbol}</td>
                  <td className={`text-left font-semibold ${x.side === 'BUY' ? 'text-buy' : 'text-avoid'}`}>{x.side}</td>
                  <td>{price(x.fillPrice)}</td>
                  <td>{money(x.grossUsd)}</td>
                  <td>{money(x.feeUsd)}</td>
                  <td>{x.slippagePct.toFixed(2)}%</td>
                  <td className={`font-medium ${tone(x.realizedUsd)}`}>{money(x.realizedUsd, true)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {resetting && (
        <Dialog title={t('resetTitle')} onClose={() => setResetting(false)}>
          <p className="leading-relaxed">{t('resetText')}</p>
          <div className="mt-6 flex justify-end gap-3">
            <Button onClick={() => setResetting(false)}>{t('cancel')}</Button>
            <Button tone="danger" disabled={busy} onClick={async () => (await run(() => call('paper:reset'))) && setResetting(false)}>{t('reset')}</Button>
          </div>
        </Dialog>
      )}
    </Page>
  );
}
