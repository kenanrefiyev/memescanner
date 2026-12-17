import { safeStorage } from 'electron';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { secretSchema } from '../shared/ipc';
import type { SecretId, SecretStatus } from '../shared/types';
import type { Logger } from '../backend/log';

/**
 * API keys, encrypted with Electron safeStorage. On Windows that is DPAPI, so the file can only be
 * decrypted by the same Windows user. The renderer can set or clear a key but never read one back.
 */
export class SecretStore {
  private encrypted: Partial<Record<SecretId, string>> = {};

  constructor(private file: string, private log: Logger) {
    if (!existsSync(file)) return;
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      for (const id of secretSchema.options) if (typeof raw[id] === 'string') this.encrypted[id] = raw[id];
    } catch (err) {
      log.error('credential file is unreadable', err);
    }
  }

  available(): Promise<boolean> {
    return safeStorage.isAsyncEncryptionAvailable();
  }

  status(): SecretStatus {
    return Object.fromEntries(secretSchema.options.map((id) => [id, Boolean(this.encrypted[id])])) as SecretStatus;
  }

  async set(id: SecretId, value: string) {
    if (!(await this.available())) throw new Error('Windows credential encryption is unavailable, so the key was not saved.');
    this.encrypted[id] = (await safeStorage.encryptStringAsync(value)).toString('base64');
    this.save();
  }

  clear(id: SecretId) {
    delete this.encrypted[id];
    this.save();
  }

  async decrypted(): Promise<Partial<Record<SecretId, string>>> {
    const out: Partial<Record<SecretId, string>> = {};
    for (const [id, value] of Object.entries(this.encrypted) as [SecretId, string][]) {
      try {
        out[id] = (await safeStorage.decryptStringAsync(Buffer.from(value, 'base64'))).result;
      } catch {
        this.log.warn(`the stored ${id} key cannot be decrypted on this Windows account`);
      }
    }
    return out;
  }

  private save() {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.encrypted), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}
