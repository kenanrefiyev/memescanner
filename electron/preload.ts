import { contextBridge, ipcRenderer } from 'electron';
import type { MemeScannerApi } from '../shared/ipc';

/**
 * The only bridge between the interface and the rest of the app. `ipcRenderer` itself is never exposed,
 * and the main process re-checks the channel, the payload and the sender of every call.
 */
// Must list every name in EVENT_NAMES (shared/ipc.ts); a test checks it. Not imported, to keep zod out of the sandboxed preload.
const EVENTS = new Set(['dashboard:changed', 'scanner:status', 'backend:state', 'opportunity:alert', 'positions:changed']);

const api = {
  invoke: (channel: string, payload?: unknown) => ipcRenderer.invoke('memescanner:request', String(channel), payload),
  on: (event: string, listener: (data: unknown) => void) => {
    if (!EVENTS.has(event) || typeof listener !== 'function') throw new Error('Unknown event');
    const handler = (_: unknown, name: string, data: unknown) => {
      if (name === event) listener(data);
    };
    ipcRenderer.on('memescanner:event', handler);
    return () => {
      ipcRenderer.removeListener('memescanner:event', handler);
    };
  },
};

contextBridge.exposeInMainWorld('memescanner', api as unknown as MemeScannerApi);
