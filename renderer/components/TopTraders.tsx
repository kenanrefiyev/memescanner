'use client';
import { Lightbulb } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Analysis, TopTraders as Report, Trader } from '@shared/types';
import { call, openLink } from '@/lib/api';
import { t } from '@/lib/i18n';
import { ErrorNote } from './ui';
import { CopyButton } from './Shell';

const VERDICT = {
  follow: ['verdictFollow', 'var(--buy)'],
  avoid: ['verdictAvoid', 'var(--avoid)'],
  unclear: ['verdictUnclear', 'var(--mute)'],
} as const;

const compact = (n: number) => `${n < 0 ? '-' : '+'}$${Math.abs(n).toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 })}`;

function Row({ x, best }: { x: Trader; best: boolean }) {
  const [label, color] = VERDICT[x.verdict];
  return (
    <li className={`flex items-center gap-3 py-1.5 ${best ? '-mx-2 rounded-lg bg-raised px-2' : ''}`}>
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5 text-[0.98rem]">
          <button type="button" title={`${x.wallet}\n${t('openSolscan')}`} onClick={() => openLink(`https://solscan.io/account/${x.wallet}`)} className="font-medium text-ink hover:underline">
            {x.wallet.slice(0, 4)}…{x.wallet.slice(-4)}
          </button>
          <CopyButton value={x.wallet} />
          <span className="text-[0.85rem] text-mute">{t('buysSells', { b: x.buys, s: x.sells })}</span>
        </p>
        <p className="truncate text-[0.88rem] text-mute" title={x.reason}>{x.reason}</p>
      </div>
      <div className="shrink-0 text-right">
        <p className="text-[0.98rem] font-semibold" style={{ color: x.pnlUsd === null ? 'var(--mute)' : x.pnlUsd >= 0 ? 'var(--buy)' : 'var(--avoid)' }}>
          {x.pnlUsd === null ? '—' : compact(x.pnlUsd)}
        </p>
        <p className="text-[0.85rem] font-medium" style={{ color }}>{t(label)}</p>
      </div>
    </li>
  );
}

export function TopTraders({ a }: { a: Analysis }) {
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    setError(null);
    // Usually a short rate limit, so the card recovers on its own.
    const load = () =>
      call('token:traders', { address: a.address })
        .then((r) => {
          if (!current) return;
          setReport(r);
          setError(null);
        })
        .catch((e: Error) => {
          if (!current) return;
          setError(e.message);
          retry = setTimeout(load, 30_000);
        });
    void load();
    return () => {
      current = false;
      clearTimeout(retry);
    };
  }, [a.address, a.id]);

  const r = report?.address === a.address ? report : null;
  if (!r) return <div className="grid flex-1 place-items-center text-mute">{error ? <ErrorNote>{error}. {t('tradersRetry')}</ErrorNote> : <p role="status" className="breathe">{t('tradersLoading')}</p>}</div>;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="selectable mt-2.5 flex items-center gap-3 rounded-xl border border-line bg-raised px-3 py-2 text-[0.95rem] leading-[1.35]">
        <Lightbulb className="size-6 shrink-0 text-hold" />
        <p>{r.advice}</p>
      </div>
      <ul className="mt-1 min-h-0 flex-1 divide-y divide-line overflow-y-auto pr-2">
        {r.traders.map((x) => <Row key={x.wallet} x={x} best={x.wallet === r.pick} />)}
      </ul>
      <p className="truncate pt-1.5 text-[0.82rem] text-mute" title={t('tradersHint')}>{r.source} · {r.scope}{r.source !== 'Birdeye' && ` · ${t('tradersKey')}`}</p>
    </div>
  );
}
