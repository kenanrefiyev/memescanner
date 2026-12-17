import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, screen, session, shell, Tray } from 'electron';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { backendRequests, mainRequests, type BackendChannel, type EventName, type MainChannel } from '../shared/ipc';
import type { AppInfo, OpportunityAlert, Result, SecretId, Settings } from '../shared/types';
import { createLogger, errorText } from '../backend/log';
import { BackendProcess } from './backend-process';
import { APP_ORIGIN, registerScheme, serveInterface } from './protocol';
import { SecretStore } from './secrets';

const HIDDEN_FLAG = '--hidden';
const APP_ID = 'com.memescanner.desktop';

// A separate profile for automated checks, so they never touch the user's data.
if (process.env.MEMESCANNER_PROFILE && !app.isPackaged) app.setPath('userData', process.env.MEMESCANNER_PROFILE);

registerScheme();
app.setAppUserModelId(APP_ID);
app.enableSandbox();

// One instance means one scanner and one writer to the database.
if (!app.requestSingleInstanceLock()) app.exit(0);

const userData = app.getPath('userData');
const logDir = join(userData, 'logs');
const log = createLogger(logDir, 'main.log');
const icon = join(__dirname, '..', 'build', 'icon.png');

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let settings: Settings | null = null;
let quitting = false;
let rendererCrashes = 0;

process.on('uncaughtException', (err) => log.error('main process error', err));
process.on('unhandledRejection', (err) => log.error('main process rejection', err));

const secrets = new SecretStore(join(userData, 'credentials.json'), log);

const backend = new BackendProcess({
  script: join(__dirname, 'backend.js'),
  dataDir: join(userData, 'data'),
  logDir,
  log,
  secrets: () => secrets.decrypted(),
  onEvent: broadcast,
  onState: (s) => broadcast('backend:state', s),
  onSettings: applySettings,
});

function broadcast(event: EventName, data: unknown) {
  if (event === 'opportunity:alert') notify(data as OpportunityAlert);
  if (win && !win.isDestroyed()) win.webContents.send('memescanner:event', event, data);
}

const VERDICT_TITLE = { ready: 'worth a look now', watch: 'new on the watch list', skip: 'skipped' } as const;

/** A desktop notification for a coin that just entered Top Opportunities. Clicking it opens that coin. */
function notify(a: OpportunityAlert) {
  if (!settings?.pumpAlerts || a.open || !Notification.isSupported()) return;
  const n = new Notification({ title: `$${a.symbol}: ${VERDICT_TITLE[a.verdict]}`, body: a.headline, icon, silent: a.verdict !== 'ready' });
  n.on('click', () => {
    showWindow();
    broadcast('opportunity:alert', { ...a, open: true });
  });
  n.show();
}

// --- Window ---------------------------------------------------------------------------------------

interface Bounds {
  width: number;
  height: number;
  x?: number;
  y?: number;
  maximized?: boolean;
}
const boundsFile = join(userData, 'window.json');

function initialBounds(): Bounds {
  const area = screen.getPrimaryDisplay().workAreaSize;
  const fallback = { width: Math.min(1440, area.width), height: Math.min(960, area.height) };
  try {
    const b = JSON.parse(readFileSync(boundsFile, 'utf8')) as Bounds;
    if (![b.width, b.height, b.x, b.y].every((n) => Number.isFinite(n))) return fallback;
    // Ignore a position on a monitor that is no longer connected.
    const onScreen = screen.getAllDisplays().some(({ workArea: w }) => b.x! < w.x + w.width - 100 && b.x! + b.width > w.x + 100 && b.y! >= w.y - 20 && b.y! < w.y + w.height - 100);
    return onScreen ? b : fallback;
  } catch {
    return fallback;
  }
}

function createWindow(show: boolean) {
  const { maximized, ...bounds } = initialBounds();
  win = new BrowserWindow({
    ...bounds,
    minWidth: 1120,
    minHeight: 728,
    show: false,
    frame: false,
    title: 'MemeScanner',
    icon,
    backgroundColor: '#090b16',
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  const w = win;
  w.once('ready-to-show', () => {
    if (!show) return;
    if (maximized) w.maximize();
    w.show();
  });
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  w.webContents.on('will-attach-webview', (e) => e.preventDefault());
  w.webContents.on('render-process-gone', (_, d) => {
    log.error('interface crashed', d);
    if (!quitting && d.reason !== 'clean-exit' && rendererCrashes++ < 3) w.reload();
  });
  w.on('close', () => {
    try {
      writeFileSync(boundsFile, JSON.stringify({ ...w.getNormalBounds(), maximized: w.isMaximized() }));
    } catch (err) {
      log.warn('window position was not saved', err);
    }
  });
  w.on('closed', () => (win = null));
  void w.loadURL(`${APP_ORIGIN}/index.html`);
}

function showWindow() {
  if (!win) return createWindow(true);
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// --- Tray and Windows integration -----------------------------------------------------------------

function applySettings(next: Settings) {
  settings = next;
  if (next.minimizeToTray && !tray) {
    tray = new Tray(nativeImage.createFromPath(icon).resize({ width: 16, height: 16, quality: 'best' }));
    tray.setToolTip('MemeScanner is scanning');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Open MemeScanner', click: showWindow },
        { label: 'Scan now', click: () => void backend.request('scanner:run', undefined) },
        { type: 'separator' },
        { label: 'Exit', click: () => app.quit() },
      ]),
    );
    tray.on('click', showWindow);
  } else if (!next.minimizeToTray && tray) {
    tray.destroy();
    tray = null;
    // Without a tray icon a hidden window could not be reached any more.
    if (win && !win.isVisible()) showWindow();
  }
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: next.launchOnStartup, args: next.minimizeToTray ? [HIDDEN_FLAG] : [] });
}

// --- IPC ------------------------------------------------------------------------------------------

async function storeSecret(change: () => Promise<void> | void) {
  await change();
  backend.updateSecrets(await secrets.decrypted());
  return secrets.status();
}

async function handleMain(channel: MainChannel, payload: unknown): Promise<unknown> {
  switch (channel) {
    case 'app:info':
      return { version: app.getVersion(), logPath: logDir, encryptionAvailable: await secrets.available() } satisfies AppInfo;
    case 'app:backendState':
      return backend.state;
    case 'app:openLogs':
      await shell.openPath(logDir);
      return null;
    case 'app:openExternal': {
      const { url } = payload as { url: string };
      if (new URL(url).protocol !== 'https:') throw new Error('Only https links can be opened.');
      await shell.openExternal(url);
      return null;
    }
    case 'secrets:status':
      return secrets.status();
    case 'secrets:set': {
      const { id, value } = payload as { id: SecretId; value: string };
      return storeSecret(() => secrets.set(id, value));
    }
    case 'secrets:clear':
      return storeSecret(() => secrets.clear((payload as { id: SecretId }).id));
    case 'window:minimize':
      if (settings?.minimizeToTray && tray) win?.hide();
      else win?.minimize();
      return null;
    case 'window:toggleMaximize':
      if (win?.isMaximized()) win.unmaximize();
      else win?.maximize();
      return null;
    case 'window:close':
      app.quit();
      return null;
  }
}

ipcMain.handle('memescanner:request', async (event, channel: unknown, payload: unknown): Promise<Result<unknown>> => {
  const frame = event.senderFrame;
  if (!frame || frame !== win?.webContents.mainFrame || !frame.url.startsWith(`${APP_ORIGIN}/`)) return { ok: false, error: 'Request refused.' };
  try {
    if (typeof channel !== 'string') throw new Error('Unknown request.');
    if (Object.hasOwn(mainRequests, channel)) {
      const name = channel as MainChannel;
      return { ok: true, data: await handleMain(name, mainRequests[name].parse(payload)) };
    }
    if (Object.hasOwn(backendRequests, channel)) {
      const name = channel as BackendChannel;
      return await backend.request(name, backendRequests[name].parse(payload));
    }
    throw new Error('Unknown request.');
  } catch (err) {
    const issues = (err as { issues?: { message: string }[] }).issues;
    return { ok: false, error: issues?.[0]?.message ?? errorText(err) };
  }
});

// --- Lifecycle ------------------------------------------------------------------------------------

app.on('second-instance', showWindow);
app.on('window-all-closed', () => app.quit());

app.on('before-quit', (e) => {
  if (quitting) return;
  quitting = true;
  e.preventDefault();
  tray?.destroy();
  win?.hide();
  void backend.stop().finally(() => {
    log.info('app closed');
    app.quit();
  });
});

void app.whenReady().then(async () => {
  log.info(`MemeScanner ${app.getVersion()} starting`);
  const ui = join(__dirname, '..', 'renderer', 'out');
  if (!existsSync(join(ui, 'index.html'))) {
    dialog.showErrorBox('MemeScanner', 'The interface files are missing. Please reinstall the app.');
    app.exit(1);
    return;
  }
  Menu.setApplicationMenu(null);
  session.defaultSession.setPermissionRequestHandler((_, __, done) => done(false));
  serveInterface(ui);
  createWindow(!process.argv.includes(HIDDEN_FLAG));
  await backend.start();
});
