'use client';
import { CircleAlert, CircleCheck, CircleHelp, CircleX, ExternalLink, GraduationCap, Megaphone, Receipt, Users, Wallet } from 'lucide-react';
import type { PumpReport, PumpTriggerKind, SafetyCheck } from '@shared/types';
import { openLink } from '@/lib/api';
import { t } from '@/lib/i18n';

export const VERDICT_TONE = { ready: 'var(--buy)', watch: 'var(--hold)', skip: 'var(--avoid)' } as const;
export const verdictLabel = (v: PumpReport['verdict']) => t(v === 'ready' ? 'verdictReady' : v === 'watch' ? 'verdictWatch' : 'verdictSkip');

const TRIGGER_ICON: Record<PumpTriggerKind, typeof Users> = {
  graduated: GraduationCap,
  smartMoney: Wallet,
  holders: Users,
  dexPaid: Receipt,
  xBuzz: Megaphone,
};

const CHECK = {
  pass: { icon: CircleCheck, color: 'var(--buy)' },
  warn: { icon: CircleAlert, color: 'var(--hold)' },
  fail: { icon: CircleX, color: 'var(--avoid)' },
  unknown: { icon: CircleHelp, color: 'var(--mute)' },
} as const;

export const passedOf = (p: PumpReport) => `${p.checks.filter((c) => c.status === 'pass').length}/${p.checks.length}`;

export function TriggerChips({ p }: { p: PumpReport }) {
  return (
    <span className="flex flex-wrap gap-1.5">
      {p.triggers.map((tr) => {
        const Icon = TRIGGER_ICON[tr.kind];
        return (
          <span key={tr.kind} className="flex items-center gap-1.5 rounded-full bg-raised px-2.5 py-0.5 text-[0.85rem] text-soft">
            <Icon className="size-3.5 text-accent-soft" />
            {tr.text}
          </span>
        );
      })}
    </span>
  );
}

/** The plain-language verdict shown above the analysis of a pump.fun coin. */
export function PumpVerdict({ p, address }: { p: PumpReport; address: string }) {
  const tone = VERDICT_TONE[p.verdict];
  return (
    <div className="mb-2 rounded-xl border px-3.5 py-2" style={{ borderColor: `color-mix(in srgb, ${tone} 40%, transparent)`, background: `color-mix(in srgb, ${tone} 8%, transparent)` }}>
      <div className="flex items-center gap-3">
        <span className="rounded-full px-3 py-0.5 text-[0.9rem] font-semibold" style={{ color: tone, background: `color-mix(in srgb, ${tone} 18%, transparent)` }}>{verdictLabel(p.verdict)}</span>
        <span className="text-[0.9rem] text-mute">{t('checksPassed', { n: passedOf(p) })}</span>
        <button type="button" onClick={() => openLink(`https://pump.fun/coin/${address}`)} className="ml-auto flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[0.9rem] text-accent-soft hover:bg-raised">
          {t('openPump')} <ExternalLink className="size-3.5" />
        </button>
      </div>
      {p.triggers.length > 0 && <div className="mt-1.5"><TriggerChips p={p} /></div>}
      <div className="mt-1.5 space-y-0.5 text-[1rem] leading-[1.4] text-ink">
        {p.plain.map((line) => <p key={line}>{line}</p>)}
      </div>
    </div>
  );
}

export function CheckList({ checks }: { checks: SafetyCheck[] }) {
  const order = { fail: 0, warn: 1, unknown: 2, pass: 3 } as const;
  return (
    <ul className="mt-1.5 space-y-2 text-[0.96rem]">
      {[...checks].sort((a, b) => order[a.status] - order[b.status]).map((c) => {
        const { icon: Icon, color } = CHECK[c.status];
        return (
          <li key={c.id} className="flex gap-3">
            <Icon className="mt-0.5 size-5 shrink-0" style={{ color }} />
            <span>
              <span className="font-medium text-ink">{c.title}.</span> <span className="text-soft">{c.plain}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
