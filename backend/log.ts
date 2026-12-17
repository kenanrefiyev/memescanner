import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface Logger {
  info(msg: string, extra?: unknown): void;
  warn(msg: string, extra?: unknown): void;
  error(msg: string, extra?: unknown): void;
}

const MAX_BYTES = 2_000_000;

/** Hide anything that looks like a credential before it reaches the disk. */
export function redact(text: string): string {
  return text
    .replace(/(key|token|auth_token|apikey)=([^&\s"]+)/gi, '$1=***')
    .replace(/Bearer\s+[\w.-]+/gi, 'Bearer ***')
    .replace(/\b(sk-|gsk_|AIza)[\w-]{6,}/g, '$1***');
}

export function errorText(err: unknown): string {
  return redact(err instanceof Error ? err.message : String(err)).slice(0, 300);
}

/** Small rotating file logger (current file + one previous). */
export function createLogger(dir: string, file: string): Logger {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, file);
  const write = (level: string, msg: string, extra?: unknown) => {
    try {
      if (existsSync(path) && statSync(path).size > MAX_BYTES) renameSync(path, `${path}.1`);
      const detail = extra === undefined ? '' : ` ${extra instanceof Error ? extra.stack ?? extra.message : JSON.stringify(extra)}`;
      appendFileSync(path, `${new Date().toISOString()} ${level} ${redact(msg + detail)}\n`);
    } catch {
      /* logging must never take the app down */
    }
  };
  return {
    info: (m, e) => write('INFO ', m, e),
    warn: (m, e) => write('WARN ', m, e),
    error: (m, e) => write('ERROR', m, e),
  };
}

export const silentLogger: Logger = { info() {}, warn() {}, error() {} };
