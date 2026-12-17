'use client';
import { ExternalLink } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { age, price } from '@shared/format';
import type { ResponseMap } from '@shared/ipc';
import type { Analysis, Evidence } from '@shared/types';
import { call, openLink } from '@/lib/api';
import { t, type MessageKey } from '@/lib/i18n';
import { ago, money, useAction } from '@/lib/use';
import { CopyButton } from './Shell';
import { CheckList } from './PumpPanel';
import { Button, Dialog, ErrorNote, RecBadge } from './ui';

const GROUPS: [Evidence['kind'], MessageKey, string][] = [
  ['bullish', 'kindBullish', 'var(--buy)'],
  ['bearish', 'kindBearish', 'var(--avoid)'],
  ['risk', 'kindRisk', 'var(--hold)'],
  ['missing', 'kindMissing', 'var(--mute)'],
];

export function DetailsDialog({ a, onClose }: { a: Analysis; onClose: () => void }) {
  const [history, setHistory] = useState<ResponseMap['token:history']>([]);
  useEffect(() => {
    void call('token:history', { address: a.address }).then(setHistory).catch(() => {});
  }, [a.address, a.id]);

  const { security: s, technicals: tech, market: m } = a;
  const pct = (n: number | null) => (n === null ? null : `${n.toFixed(1)}%`);
  const known = (v: string) => (v === 'unknown' ? null : v[0]!.toUpperCase() + v.slice(1));
  const facts: [MessageKey, string | null][] = [
    ['mintAuthority', known(s.mintAuthority)],
    ['freezeAuthority', known(s.freezeAuthority)],
    ['top10', s.top10Pct === null ? null : `${pct(s.top10Pct)}${s.concentrationMayIncludePools ? ` (${t('inclPools')})` : ''}`],
    ['holders', s.holderCount?.toLocaleString('en-US') ?? null],
    ['lpLocked', pct(s.lpLockedPct)],
    ['poolAge', m.pairCreatedAt ? age(a.createdAt - m.pairCreatedAt) : null],
    ['rsi', tech?.rsi != null ? tech.rsi.toFixed(0) : null],
    ['support', tech?.support != null ? price(tech.support) : null],
    ['resistance', tech?.resistance != null ? price(tech.resistance) : null],
    ['securitySources', s.sources.join(', ') || null],
  ];

  return (
    <Dialog title={t('allChecks', { symbol: m.symbol })} onClose={onClose} wide>
      <div className="grid grid-cols-2 gap-x-10 gap-y-6">
        <div className="space-y-5">
          {a.pump && (
            <section>
              <h3 className="font-semibold text-ink">{t('checksTitle')}</h3>
              <p className="text-[0.88rem] text-mute">{t('checksHint')}</p>
              <CheckList checks={a.pump.checks} />
            </section>
          )}
          {GROUPS.map(([kind, label, color]) => {
            const items = a.evidence.filter((e) => e.kind === kind);
            if (!items.length) return null;
            return (
              <section key={kind}>
                <h3 className="font-semibold" style={{ color }}>{t(label)}</h3>
                {kind === 'missing' && <p className="text-[0.88rem] text-mute">{t('kindMissingHint')}</p>}
                <ul className="mt-1.5 space-y-1.5 text-[0.98rem]">
                  {items.map((e) => <li key={e.code + e.text}>{e.text}</li>)}
                </ul>
              </section>
            );
          })}
        </div>
        <div className="space-y-6">
          <section>
            <h3 className="font-semibold text-ink">{t('tokenFacts')}</h3>
            <dl className="mt-1.5 text-[0.96rem]">
              {facts.map(([label, value]) => (
                <div key={label} className="flex justify-between gap-6 border-b border-line py-1.5">
                  <dt className="text-mute">{t(label)}</dt>
                  <dd className={`text-right ${value === null ? 'text-mute' : 'text-ink'}`}>{value ?? t('unavailable')}</dd>
                </div>
              ))}
            </dl>
          </section>
          <section>
            <h3 className="flex items-center justify-between font-semibold text-ink">{t('contract')} <CopyButton value={a.address} /></h3>
            <p className="selectable break-all text-[0.9rem] text-mute">{a.address}</p>
            <button type="button" onClick={() => openLink(m.pairUrl)} className="mt-2 inline-flex items-center gap-1.5 text-[0.95rem] text-accent-soft hover:underline">
              {t('openDex')} <ExternalLink className="size-4" />
            </button>
          </section>
          {history.length > 1 && (
            <section>
              <h3 className="font-semibold text-ink">{t('history')}</h3>
              <ul className="mt-2 max-h-44 space-y-1.5 overflow-y-auto pr-2 text-[0.92rem]">
                {history.slice(1, 20).map((h) => (
                  <li key={h.id} className="flex items-center gap-3">
                    <RecBadge rec={h.recommendation} small />
                    <span className="text-ink">{h.confidence}%</span>
                    <span className="ml-auto text-mute">{ago(h.createdAt, Date.now())}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
      <p className="mt-6 border-t border-line pt-4 text-[0.88rem] text-mute">{t('confidenceHint')} {t('disclaimer')}</p>
    </Dialog>
  );
}

export function BuyDialog({ a, cash, onClose }: { a: Analysis; cash: number; onClose: () => void }) {
  const max = Math.floor(cash * 100) / 100;
  const [amount, setAmount] = useState(String(Math.min(10, max)));
  const { busy, error, run } = useAction();
  const value = Number(amount);
  const valid = Number.isFinite(value) && value >= 1 && value <= max;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (valid && (await run(() => call('paper:buy', { address: a.address, usd: value })))) onClose();
  };

  return (
    <Dialog title={t('buyTitle', { symbol: a.market.symbol })} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {a.recommendation !== 'BUY' && (
          <p className="rounded-[0.6rem] border border-hold/40 bg-hold/10 px-3.5 py-2 text-[0.95rem] text-hold">{t('buyWarn', { rec: a.recommendation })}</p>
        )}
        <label className="block">
          <span className="flex justify-between text-[0.95rem]">
            {t('buyAmount')} <span className="text-mute">{t('buyAvailable', { amount: money(cash) })}</span>
          </span>
          <input autoFocus type="number" min={1} max={max} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} className="field mt-2 w-full text-[1.3rem]!" />
        </label>
        <div className="grid grid-cols-4 gap-2">
          {[0.1, 0.25, 0.5, 1].map((f) => (
            <Button key={f} className="px-2!" onClick={() => setAmount((Math.floor(max * f * 100) / 100).toFixed(2))}>{f * 100}%</Button>
          ))}
        </div>
        <p className="text-[0.9rem] leading-relaxed text-mute">{t('buyNote')}</p>
        {error && <ErrorNote>{error}</ErrorNote>}
        <Button type="submit" tone="primary" disabled={!valid || busy} className="w-full py-2.5!">{t('buyConfirm')}</Button>
      </form>
    </Dialog>
  );
}
