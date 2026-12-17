/** $0.0000247, $1.23, $182M. Used in text the user reads, so tiny prices stay readable. */
export function price(n: number | null): string {
  if (n === null) return 'unavailable';
  if (n >= 1) return `$${n.toLocaleString('en-US', { maximumFractionDigits: n >= 1000 ? 0 : 2 })}`;
  const decimals = Math.min(Math.max(2 - Math.floor(Math.log10(n)), 2), 16);
  return `$${n.toFixed(decimals).replace(/(\.\d*?[1-9])0+$/, '$1')}`;
}

export function usd(n: number | null): string {
  if (n === null) return 'unavailable';
  for (const [size, unit] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']] as const) {
    if (n >= size) return `$${(n / size).toFixed(n / size >= 100 ? 0 : 1).replace(/\.0$/, '')}${unit}`;
  }
  return `$${n.toFixed(0)}`;
}

export const pct = (n: number, digits = 1) => `${n > 0 ? '+' : ''}${n.toFixed(digits)}%`;

export function age(ms: number): string {
  const h = ms / 3_600_000;
  const unit = (n: number, name: string) => `${n} ${name}${n === 1 ? '' : 's'}`;
  if (h < 1) return unit(Math.max(Math.round(h * 60), 1), 'minute');
  if (h < 48) return unit(Math.round(h), 'hour');
  const d = h / 24;
  return d < 365 ? `${Math.round(d)} days` : `${(d / 365).toFixed(1)} years`;
}
