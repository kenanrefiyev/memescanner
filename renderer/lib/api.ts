import type { Channel, EventMap, EventName, MemeScannerApi, RequestMap, ResponseMap } from '@shared/ipc';

declare global {
  interface Window {
    memescanner?: MemeScannerApi;
  }
}

type Args<C extends Channel> = undefined extends RequestMap[C] ? [] : [RequestMap[C]];

/** Resolves with the data or throws an Error whose message can be shown to the user. */
export async function call<C extends Channel>(channel: C, ...args: Args<C>): Promise<ResponseMap[C]> {
  if (!window.memescanner) throw new Error('MemeScanner is not running.');
  const result = await window.memescanner.invoke(channel, ...args);
  if (!result.ok) throw new Error(result.error);
  return result.data;
}

export function subscribe<E extends EventName>(event: E, fn: (data: EventMap[E]) => void): () => void {
  return window.memescanner?.on(event, fn) ?? (() => {});
}

export const openLink = (url: string) => void call('app:openExternal', { url }).catch(() => {});
