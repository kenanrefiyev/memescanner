import { net } from 'electron';
import { mkdirSync } from 'node:fs';
import { backendRequests, type FromBackend, type ToBackend } from '../shared/ipc';
import type { Settings } from '../shared/types';
import { createLogger, errorText, type Logger } from './log';
import { BackendService } from './service';

/** Entry point of the backend. Runs in its own Electron utility process, without a window or a terminal. */

const port = process.parentPort;
const send = (m: FromBackend) => port.postMessage(m);

let service: BackendService | null = null;
let log: Logger | null = null;

function crash(err: unknown) {
  // The main process notices the exit code and starts a clean backend.
  log?.error('backend crashed', err);
  process.exit(1);
}
process.on('uncaughtException', crash);
process.on('unhandledRejection', crash);

port.on('message', ({ data }: { data: ToBackend }) => {
  switch (data.type) {
    case 'init': {
      if (service) return;
      mkdirSync(data.dataDir, { recursive: true });
      log = createLogger(data.logDir, 'backend.log');
      service = new BackendService({
        dataDir: data.dataDir,
        log,
        // Electron's network stack, so system proxy and certificate settings are respected.
        fetch: (url, init) => net.fetch(url, { ...init, credentials: 'omit', cache: 'no-store' }),
        emit: (event, payload) => send({ type: 'event', event, data: payload }),
        onSettings: (settings: Settings) => send({ type: 'settings', settings }),
      });
      service.setSecrets(data.secrets);
      service.start();
      log.info('backend ready');
      send({ type: 'ready', settings: service.getSettings() });
      return;
    }
    case 'secrets':
      service?.setSecrets(data.secrets);
      return;
    case 'request':
      void answer(data);
      return;
    case 'shutdown':
      void (async () => {
        await service?.stop();
        log?.info('backend stopped');
        process.exit(0);
      })();
  }
});

async function answer({ id, channel, payload }: Extract<ToBackend, { type: 'request' }>) {
  try {
    if (!service) throw new Error('The backend is still starting.');
    const parsed = backendRequests[channel].parse(payload);
    const data = await service.handle(channel, parsed as never);
    send({ type: 'response', id, result: { ok: true, data } });
  } catch (err) {
    log?.warn(`request ${channel} failed`, errorText(err));
    send({ type: 'response', id, result: { ok: false, error: errorText(err) } });
  }
}
