'use client';
import { X } from 'lucide-react';
import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import type { Recommendation, RiskLevel, Trend } from '@shared/types';
import { t } from '@/lib/i18n';

export const toneOf: Record<Recommendation, string> = { BUY: 'var(--buy)', SELL: 'var(--avoid)', HOLD: 'var(--hold)', AVOID: 'var(--avoid)' };
export const riskTone: Record<RiskLevel, string> = { Low: 'var(--buy)', Medium: 'var(--hold)', High: 'var(--avoid)', Extreme: 'var(--avoid)' };
export const trendTone: Record<Trend, string> = { Bullish: 'var(--buy)', Bearish: 'var(--avoid)', Neutral: 'var(--hold)', Unknown: 'var(--mute)' };

export const glow = (color: string, size = 1) => `0 0 calc(${size}rem * var(--glow)) color-mix(in srgb, ${color} 45%, transparent)`;

export function RecBadge({ rec, small }: { rec: Recommendation; small?: boolean }) {
  const tone = toneOf[rec];
  return (
    <span
      className={`inline-flex items-center justify-center rounded-full border font-semibold ${small ? 'h-6 w-16 text-[0.78rem]' : 'h-9 w-20 text-[1rem]'}`}
      style={{ color: tone, borderColor: tone, background: `color-mix(in srgb, ${tone} 16%, transparent)`, boxShadow: glow(tone, 0.8) }}
    >
      {rec}
    </span>
  );
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { tone?: 'primary' | 'plain' | 'danger' };

export function Button({ tone = 'plain', className = '', ...rest }: ButtonProps) {
  const look = {
    primary: 'border-transparent bg-gradient-to-r from-[#5b50f0] to-[#4234c4] text-white hover:brightness-115',
    plain: 'border-line bg-raised text-ink hover:border-accent-soft',
    danger: 'border-line bg-raised text-avoid hover:border-avoid',
  }[tone];
  return (
    <button
      type="button"
      className={`inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[0.6rem] border px-4 py-2 text-[0.95rem] font-medium transition disabled:opacity-45 ${look} ${className}`}
      {...rest}
    />
  );
}

export function IconButton({ label, className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`grid size-9 place-items-center rounded-[0.6rem] text-mute transition hover:bg-raised hover:text-ink disabled:opacity-45 ${className}`}
      {...rest}
    />
  );
}

export function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={`relative h-7 w-12 shrink-0 rounded-full border border-line transition ${on ? 'bg-accent' : 'bg-raised'}`}
    >
      <span className={`absolute top-1 size-4.5 rounded-full bg-white shadow transition-all ${on ? 'left-6' : 'left-1'}`} />
    </button>
  );
}

export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => e.target === ref.current && onClose()}
      className={`m-auto max-h-[86vh] rounded-2xl border border-line bg-[var(--page)] p-0 text-soft shadow-2xl backdrop:bg-black/60 ${wide ? 'w-[58rem]' : 'w-[30rem]'} max-w-[92vw]`}
    >
      <div className="flex max-h-[86vh] flex-col">
        <header className="flex items-center justify-between border-b border-line px-6 py-4">
          <h2 className="text-[1.25rem] font-semibold text-ink">{title}</h2>
          <IconButton label={t('close')} onClick={onClose}>
            <X className="size-5" />
          </IconButton>
        </header>
        <div className="overflow-y-auto p-6">{children}</div>
      </div>
    </dialog>
  );
}

/** Remote logos fail often (dead IPFS links), so there is always a drawn fallback. */
export function TokenLogo({ url, symbol, className = '' }: { url: string | null; symbol: string; className?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (url && failed !== url) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={url} alt="" referrerPolicy="no-referrer" draggable={false} onError={() => setFailed(url)} className={`shrink-0 rounded-full bg-raised object-cover ${className}`} />;
  }
  return (
    <span aria-hidden className={`grid shrink-0 place-items-center rounded-full bg-gradient-to-br from-[#5b50f0] to-[#2a2480] font-bold text-white ${className}`}>
      <svg viewBox="0 0 40 40" className="size-full">
        <text x="20" y="26.5" textAnchor="middle" fontSize="18" fontWeight="700" fill="currentColor">
          {[...symbol][0]?.toUpperCase() ?? '?'}
        </text>
      </svg>
    </span>
  );
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="rise rounded-[0.6rem] border border-avoid/40 bg-avoid/10 px-3.5 py-2 text-[0.92rem] text-avoid">
      {children}
    </p>
  );
}

export function Empty({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="grid h-full place-items-center p-8 text-center">
      <div>
        <p className="text-[1.15rem] font-medium text-ink">{title}</p>
        {hint && <p className="mt-1.5 text-[0.98rem] text-mute">{hint}</p>}
      </div>
    </div>
  );
}
