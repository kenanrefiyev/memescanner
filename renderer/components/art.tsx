'use client';
import { useId } from 'react';

/** The MemeScanner cat. The same drawing is rendered into the Windows icon by scripts/make-icons.mjs. */
export function CatMark({ className = '' }: { className?: string }) {
  const id = useId();
  return (
    <svg viewBox="0 0 96 96" className={className} fill="none" aria-hidden style={{ filter: 'drop-shadow(0 0 calc(0.6rem * var(--glow)) rgb(110 92 255 / 0.75))' }}>
      <defs>
        <linearGradient id={id} x1="12" y1="8" x2="84" y2="90" gradientUnits="userSpaceOnUse">
          <stop stopColor="#a08bff" />
          <stop offset="1" stopColor="#4a4dff" />
        </linearGradient>
      </defs>
      <g stroke={`url(#${id})`} strokeWidth="3.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M18 12c-3 13-4 22-3 32-4 8-5 16-2 24 6 10 20 18 35 20 15-2 29-10 35-20 3-8 2-16-2-24 1-10 0-19-3-32-9 4-16 10-21 18a44 44 0 0 0-18 0C34 22 27 16 18 12Z" fill="rgb(92 78 255 / 0.12)" />
        <path d="M24 22c-1 7-1 11 0 16M72 22c1 7 1 11 0 16" opacity=".7" />
        <path d="M28 53c5 0 9 2 12 6M68 53c-5 0-9 2-12 6" />
        <path d="M44 70h8l-4 4z" fill="#8f7dff" />
      </g>
    </svg>
  );
}

export function SolanaMark({ className = '' }: { className?: string }) {
  const id = useId();
  return (
    <svg viewBox="0 0 40 32" className={className} aria-hidden>
      <defs>
        <linearGradient id={id} x1="36" y1="0" x2="4" y2="32" gradientUnits="userSpaceOnUse">
          <stop stopColor="#14f195" />
          <stop offset=".5" stopColor="#5f8bee" />
          <stop offset="1" stopColor="#9945ff" />
        </linearGradient>
      </defs>
      <path fill={`url(#${id})`} d="M8 0h32l-8 8H0zM0 12h32l8 8H8zM8 24h32l-8 8H0z" />
    </svg>
  );
}

export function TelegramMark({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden>
      <path d="M21.9 4.3 18.7 19.4c-.2 1.1-.9 1.3-1.8.8l-4.9-3.6-2.4 2.3c-.3.3-.5.5-1 .5l.4-5 9.1-8.2c.4-.4-.1-.6-.6-.2L6.2 13.1l-4.9-1.5c-1-.3-1.1-1 .2-1.5l19-7.3c.9-.3 1.7.2 1.4 1.5Z" />
    </svg>
  );
}

export function XMark({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden>
      <path d="M18.2 2.3h3.4l-7.4 8.4L22.9 22H16l-5.3-7-6.2 7H1.200l7.900-9L.8 2.300h7l4.800 6.400 5.600-6.400Zm-1.200 17.700h1.900L6.800 4.200h-2L17 20Z" />
    </svg>
  );
}

interface Point {
  time: number;
  value: number;
}

/** Glowing area line without axes. For anything that needs reading values, use PriceChart. */
export function Sparkline({ points, color, className = '', label }: { points: Point[]; color: string; className?: string; label: string }) {
  const id = useId();
  if (points.length < 2) return null;
  const W = 300;
  const H = 100;
  const values = points.map((p) => p.value);
  const min = Math.min(...values);
  const span = Math.max(...values) - min || 1;
  const xy = points.map((p, i) => [(i / (points.length - 1)) * W, H - 4 - ((p.value - min) / span) * (H - 10)] as const);
  const line = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label} className={className}>
      <title>{label}</title>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor={color} stopOpacity=".38" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${line}L${W} ${H}L0 ${H}Z`} fill={`url(#${id})`} />
      <path d={line} fill="none" stroke={color} strokeWidth="2.2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" style={{ filter: `drop-shadow(0 0 calc(5px * var(--glow)) ${color})` }} />
    </svg>
  );
}
