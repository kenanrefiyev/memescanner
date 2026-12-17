import { utilityProcess, type UtilityProcess } from 'electron';
import type { BackendChannel, EventName, FromBackend, ToBackend } from '../shared/ipc';
import type { BackendState, Result, SecretId, Settings } from '../shared/types';
import type { Logger } from '../backend/log';

const REQUEST_TIMEOUT = 90_000;
const START_TIMEOUT = 20_000;
const MAX_RESTARTS = 5;

interface Options {
  script: string;
  dataDir: string;
  logDir: string;
  log: Logger;
  secrets: () => Promise<Partial<Record<SecretId, string>>>;
  onEvent: (event: EventName, data: unknown) => void;
  onState: (state: BackendState) => void;
  onSettings: (s: Settings) => void;
}

/** Owns the backend utility process: start, request routing, crash recovery and clean shutdown. */
export class BackendProcess {
  state: BackendState = 'starting';
  private child: UtilityProcess | null = null;
  private pending = new Map<number, { resolve: (r: Result<unknown>) => void; timer: NodeJS.Timeout }>();
  private waiting: (() => void)[] = [];
  private nextId = 1;
  private restarts = 0;
  private stopping = false;

  constructor(private o: Options) {}

  private setState(state: BackendState) {
    this.state = state;
    this.o.onState(state);
    if (state === 'ready' || state === 'failed') this.waiting.splice(0).forEach((fn) => fn());
  }

  private post(m: ToBackend) {
    this.child?.postMessage(m);
  }

  async start() {
    const secrets = await this.o.secrets();
    if (this.stopping) return;
    const child = utilityProcess.fork(this.o.script, [], { serviceName: 'MemeScanner Backend', stdio: 'ignore' });
    this.child = child;
    child.on('message', (m: FromBackend) => this.receive(m));
    child.once('spawn', () => this.post({ type: 'init', dataDir: this.o.dataDir, logDir: this.o.logDir, secrets }));
    child.once('exit', (code) => this.exited(child, code));
  }

  private receive(m: FromBackend) {
    switch (m.type) {
      case 'ready': {
        this.o.onSettings(m.settings);
        this.setState('ready');
        // Five minutes without a crash counts as recovered.
        const child = this.child;
        setTimeout(() => child === this.child && (this.restarts = 0), 300_000).unref();
        return;
      }
      case 'response': {
        const p = this.pending.get(m.id);
        if (!p) return;
        clearTimeout(p.timer);
        this.pending.delete(m.id);
        p.resolve(m.result);
        return;
      }
      case 'event':
        this.o.onEvent(m.event, m.data);
        return;
      case 'settings':
        this.o.onSettings(m.settings);
    }
  }

  private exited(child: UtilityProcess, code: number) {
    if (child !== this.child) return;
    this.child = null;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.resolve({ ok: false, error: 'The backend restarted. Please try again.' });
    }
    this.pending.clear();
    if (this.stopping) return;
    this.o.log.error(`backend exited with code ${code}`);
    if (++this.restarts > MAX_RESTARTS) {
      this.setState('failed');
      return;
    }
    this.setState('restarting');
    setTimeout(() => void this.start(), Math.min(1000 * 2 ** (this.restarts - 1), 15_000));
  }

  private ready(): Promise<void> {
    if (this.state === 'ready' || this.state === 'failed') return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, START_TIMEOUT);
      this.waiting.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  async request(channel: BackendChannel, payload: unknown): Promise<Result<unknown>> {
    await this.ready();
    if (!this.child || this.state !== 'ready') return { ok: false, error: 'The backend is not running.' };
    const id = this.nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ ok: false, error: 'The request took too long. Please try again.' });
      }, REQUEST_TIMEOUT);
      this.pending.set(id, { resolve, timer });
      this.post({ type: 'request', id, channel, payload });
    });
  }

  updateSecrets(secrets: Partial<Record<SecretId, string>>) {
    this.post({ type: 'secrets', secrets });
  }

  /** Lets the backend finish its write and close the database; kills it if it does not answer. */
  stop(): Promise<void> {
    this.stopping = true;
    const child = this.child;
    if (!child) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill();
        resolve();
      }, 4000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.postMessage({ type: 'shutdown' } satisfies ToBackend);
    });
  }
}
