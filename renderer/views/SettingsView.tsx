'use client';
import { ExternalLink } from 'lucide-react';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { AppInfo, ProviderId, SecretId, SecretStatus, Settings, SourceHealth, TrackedWallet } from '@shared/types';
import { Button, ErrorNote, Toggle } from '@/components/ui';
import { call, openLink } from '@/lib/api';
import { t, type MessageKey } from '@/lib/i18n';
import { useAction } from '@/lib/use';
import { Page } from './ListViews';

const PROVIDERS: { id: ProviderId; name: string; note: MessageKey; url: string }[] = [
  { id: 'gemini', name: 'Google Gemini', note: 'noteGemini', url: 'https://aistudio.google.com/apikey' },
  { id: 'groq', name: 'Groq', note: 'noteGroq', url: 'https://console.groq.com/keys' },
  { id: 'openrouter', name: 'OpenRouter', note: 'noteOpenrouter', url: 'https://openrouter.ai/settings/keys' },
  { id: 'deepseek', name: 'DeepSeek', note: 'noteDeepseek', url: 'https://platform.deepseek.com/api_keys' },
];

const EXTRA: { id: SecretId; name: string; note: MessageKey; url: string }[] = [
  { id: 'cryptopanic', name: 'CryptoPanic', note: 'noteCryptopanic', url: 'https://cryptopanic.com/developers/api/' },
  { id: 'birdeye', name: 'Birdeye', note: 'noteBirdeye', url: 'https://bds.birdeye.so/' },
  { id: 'solscan', name: 'Solscan Pro', note: 'noteSolscan', url: 'https://pro-api.solscan.io/' },
];

type Save = (patch: Partial<Settings>) => Promise<void>;

export function SettingsView({ settings, save, sources, info }: { settings: Settings; save: Save; sources: SourceHealth[]; info: AppInfo | null }) {
  const [secrets, setSecrets] = useState<SecretStatus | null>(null);
  const { error, run } = useAction();
  useEffect(() => {
    void call('secrets:status').then(setSecrets).catch(() => {});
  }, []);
  const set: Save = async (patch) => void (await run(() => save(patch)));

  return (
    <Page title={t('navSettings')}>
      {error && <div className="mb-4"><ErrorNote>{error}</ErrorNote></div>}
      <div className="grid grid-cols-2 items-start gap-5">
        <div className="space-y-5">
          <Section title={t('setAi')} hint={t('setAiHint')}>
            <Row label={t('activeProvider')}>
              <select className="field w-76" aria-label={t('activeProvider')} value={settings.aiProvider} onChange={(e) => void set({ aiProvider: e.target.value as Settings['aiProvider'] })}>
                <option value="auto">{t('providerAuto')}</option>
                {PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.name}{p.id === 'deepseek' ? ` (${t('providerPaid')})` : ''}</option>)}
                <option value="none">{t('providerNone')}</option>
              </select>
            </Row>
            {PROVIDERS.map((p) => (
              <KeyBlock key={p.id} {...p} saved={secrets?.[p.id] ?? false} onChange={setSecrets}>
                <ModelField id={p.id} saved={secrets?.[p.id] ?? false} value={settings.aiModels[p.id]} save={(m) => set({ aiModels: { ...settings.aiModels, [p.id]: m } })} />
              </KeyBlock>
            ))}
          </Section>
          <Section title={t('setData')} hint={t('setDataHint')}>
            {EXTRA.map((p) => <KeyBlock key={p.id} {...p} saved={secrets?.[p.id] ?? false} onChange={setSecrets} />)}
          </Section>
        </div>

        <div className="space-y-5">
          <Section title={t('setPump')} hint={t('setPumpHint')}>
            <Row label={t('pumpOnly')} hint={t('pumpOnlyHint')}>
              <Toggle label={t('pumpOnly')} on={settings.pumpOnly} onChange={(v) => void set({ pumpOnly: v })} />
            </Row>
            <Row label={t('pumpLiveSet')} hint={t('pumpLiveHint')}>
              <Toggle label={t('pumpLiveSet')} on={settings.pumpLive} onChange={(v) => void set({ pumpLive: v })} />
            </Row>
            <Row label={t('pumpAlerts')} hint={t('pumpAlertsHint')}>
              <Toggle label={t('pumpAlerts')} on={settings.pumpAlerts} onChange={(v) => void set({ pumpAlerts: v })} />
            </Row>
            <Row label={t('pumpHolders')} hint={t('pumpHoldersHint')}>
              <NumberField label={t('pumpHolders')} value={settings.pumpMinHolders} min={50} max={100_000} save={(v) => set({ pumpMinHolders: Math.round(v) })} />
            </Row>
            <Wallets wallets={settings.trackedWallets} save={(trackedWallets) => set({ trackedWallets })} />
          </Section>

          <Section title={t('setScanner')}>
            <Row label={t('scannerOn')} hint={t('scannerOnHint')}>
              <Toggle label={t('scannerOn')} on={settings.scannerEnabled} onChange={(v) => void set({ scannerEnabled: v })} />
            </Row>
            <Row label={t('interval')} hint={t('intervalHint')}>
              <NumberField label={t('interval')} value={settings.scanIntervalSec} min={30} max={3600} save={(v) => set({ scanIntervalSec: Math.round(v) })} />
            </Row>
            <Row label={t('minLiquidity')} hint={t('minLiquidityHint')}>
              <NumberField label={t('minLiquidity')} prefix="$" value={settings.minLiquidityUsd} min={5000} max={100_000_000} save={(v) => set({ minLiquidityUsd: v })} />
            </Row>
            <Row label={t('minVolume')} hint={t('minVolumeHint')}>
              <NumberField label={t('minVolume')} prefix="$" value={settings.minVolumeUsd} min={1000} max={1_000_000_000} save={(v) => set({ minVolumeUsd: v })} />
            </Row>
            <Row label={t('sensitivity')} hint={t('sensitivityHint')}>
              <select className="field w-44" aria-label={t('sensitivity')} value={settings.riskSensitivity} onChange={(e) => void set({ riskSensitivity: e.target.value as Settings['riskSensitivity'] })}>
                {(['conservative', 'balanced', 'aggressive'] as const).map((v) => <option key={v} value={v}>{t(v)}</option>)}
              </select>
            </Row>
          </Section>

          <Section title={t('setApp')}>
            <Row label={t('startup')} hint={t('startupHint')}>
              <Toggle label={t('startup')} on={settings.launchOnStartup} onChange={(v) => void set({ launchOnStartup: v })} />
            </Row>
            <Row label={t('tray')} hint={t('trayHint')}>
              <Toggle label={t('tray')} on={settings.minimizeToTray} onChange={(v) => void set({ minimizeToTray: v })} />
            </Row>
            <Row label={t('theme')}>
              <select className="field w-44" aria-label={t('theme')} value={settings.theme} onChange={(e) => void set({ theme: e.target.value as Settings['theme'] })}>
                <option value="dark">{t('dark')}</option>
                <option value="light">{t('light')}</option>
              </select>
            </Row>
          </Section>

          <Section title={t('setStatus')}>
            <ul className="space-y-2 py-2 text-[0.98rem]">
              {sources.length === 0 && <li className="text-mute">{t('notUsed')}</li>}
              {sources.map((s) => (
                <li key={s.id} className="flex items-center gap-3">
                  <span className={`size-2.5 shrink-0 rounded-full ${s.ok ? 'bg-buy' : 'bg-avoid'}`} />
                  <span className="text-ink">{s.label}</span>
                  <span className="ml-auto truncate text-right text-[0.92rem] text-mute" title={s.lastError ?? undefined}>{s.ok ? t('sourceOk') : s.lastError}</span>
                </li>
              ))}
            </ul>
            <Button className="mt-2" title={info?.logPath} onClick={() => void call('app:openLogs').catch(() => {})}>{t('openLogs')}</Button>
          </Section>
          <p className="px-2 text-[0.9rem] leading-relaxed text-mute">
            {t('disclaimer')} Charts by{' '}
            <button type="button" className="text-accent-soft hover:underline" onClick={() => openLink('https://www.tradingview.com/')}>TradingView</button>.
          </p>
        </div>
      </div>
    </Page>
  );
}

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** Traders whose wallets are watched. Their buys put a pump.fun coin on the list right away. */
function Wallets({ wallets, save }: { wallets: TrackedWallet[]; save: (w: TrackedWallet[]) => Promise<void> }) {
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const valid = name.trim().length > 0 && BASE58.test(address.trim()) && !wallets.some((w) => w.address === address.trim());
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    await save([...wallets, { name: name.trim(), address: address.trim() }]);
    setName('');
    setAddress('');
  };
  return (
    <div className="py-3">
      <p className="text-[1.02rem] text-ink">{t('wallets')}</p>
      <p className="text-[0.88rem] text-mute">{t('walletsHint')}</p>
      <ul className="mt-2 space-y-1.5">
        {wallets.length === 0 && <li className="text-[0.92rem] text-mute">{t('walletsNone')}</li>}
        {wallets.map((w) => (
          <li key={w.address} className="flex items-center gap-3 text-[0.95rem]">
            <span className="w-32 truncate font-medium text-ink">{w.name}</span>
            <button type="button" onClick={() => openLink(`https://kolscan.io/account/${w.address}`)} className="min-w-0 flex-1 truncate text-left text-mute hover:text-accent-soft" title={w.address}>{w.address}</button>
            <Button tone="danger" className="px-2.5! py-0.5!" onClick={() => void save(wallets.filter((x) => x.address !== w.address))}>{t('remove')}</Button>
          </li>
        ))}
      </ul>
      <form onSubmit={(e) => void add(e)} className="mt-2.5 flex gap-2">
        <input aria-label={t('walletName')} placeholder={t('walletName')} maxLength={40} value={name} onChange={(e) => setName(e.target.value)} className="field w-36" />
        <input aria-label={t('walletAddress')} placeholder={t('walletAddress')} value={address} onChange={(e) => setAddress(e.target.value)} className="field min-w-0 flex-1" />
        <Button type="submit" disabled={!valid}>{t('addWallet')}</Button>
      </form>
    </div>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="card px-6 py-5">
      <h2 className="text-[1.25rem] font-medium text-ink">{title}</h2>
      {hint && <p className="mt-0.5 text-[0.95rem] text-mute">{hint}</p>}
      <div className="mt-2 divide-y divide-line">{children}</div>
    </section>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 py-3">
      <div>
        <p className="text-[1.02rem] text-ink">{label}</p>
        {hint && <p className="text-[0.88rem] text-mute">{hint}</p>}
      </div>
      {children}
    </div>
  );
}

/** Saves on blur or Enter and snaps back to the allowed range. */
function NumberField({ label, value, min, max, prefix, save }: { label: string; value: number; min: number; max: number; prefix?: string; save: (v: number) => Promise<void> }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const n = Number(draft);
    const next = draft.trim() && Number.isFinite(n) ? Math.min(Math.max(n, min), max) : value;
    setDraft(String(next));
    if (next !== value) void save(next);
  };
  return (
    <span className="relative w-44 shrink-0">
      {prefix && <span className="absolute left-3 top-1/2 -translate-y-1/2 text-mute">{prefix}</span>}
      <input type="number" aria-label={label} min={min} max={max} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} className={`field w-full ${prefix ? 'pl-7!' : ''}`} />
    </span>
  );
}

function KeyBlock({ id, name, note, url, saved, onChange, children }: { id: SecretId; name: string; note: MessageKey; url: string; saved: boolean; onChange: (s: SecretStatus) => void; children?: ReactNode }) {
  const [value, setValue] = useState('');
  const { busy, error, run } = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(async () => onChange(await call('secrets:set', { id, value: value.trim() })))) setValue('');
  };
  return (
    <div className="py-4">
      <div className="flex items-baseline gap-3">
        <h3 className="text-[1.05rem] font-medium text-ink">{name}</h3>
        <span className={`text-[0.88rem] ${saved ? 'text-buy' : 'text-mute'}`}>{t(saved ? 'keySaved' : 'keyNone')}</span>
        <button type="button" onClick={() => openLink(url)} className="ml-auto inline-flex items-center gap-1 text-[0.9rem] text-accent-soft hover:underline">
          {t('getKey')} <ExternalLink className="size-3.5" />
        </button>
      </div>
      <p className="mb-2.5 mt-0.5 text-[0.88rem] text-mute">{t(note)}</p>
      <form onSubmit={submit} className="flex gap-2">
        <input type="password" autoComplete="off" aria-label={`${name} ${t('apiKey')}`} value={value} onChange={(e) => setValue(e.target.value)} placeholder={t(saved ? 'keyReplace' : 'keyPlaceholder')} className="field min-w-0 flex-1" />
        <Button type="submit" disabled={busy || value.trim().length < 8}>{t('save')}</Button>
        {saved && <Button tone="danger" disabled={busy} onClick={() => void run(async () => onChange(await call('secrets:clear', { id })))}>{t('clear')}</Button>}
      </form>
      {children}
      {error && <div className="mt-2"><ErrorNote>{error}</ErrorNote></div>}
    </div>
  );
}

function ModelField({ id, saved, value, save }: { id: ProviderId; saved: boolean; value: string; save: (m: string) => Promise<void> }) {
  const [models, setModels] = useState<string[] | null>(null);
  const { busy, error, run } = useAction();
  if (!saved) return null;
  const options = [...new Set([value, ...(models ?? [])])].filter(Boolean);
  return (
    <>
      <div className="mt-2 flex items-center gap-2">
        <select className="field min-w-0 flex-1" aria-label={t('model')} value={value} onChange={(e) => void save(e.target.value)}>
          {options.map((m) => <option key={m}>{m}</option>)}
        </select>
        <Button disabled={busy} onClick={() => void run(async () => setModels(await call('ai:models', { provider: id })))}>{t('loadModels')}</Button>
      </div>
      {models && !error && <p className="mt-2 text-[0.9rem] text-buy">{t('modelsLoaded', { n: models.length })}</p>}
      {error && <div className="mt-2"><ErrorNote>{error}</ErrorNote></div>}
    </>
  );
}
