import { en } from './locales/en';

/**
 * All interface text lives in `locales/`. To add Azerbaijani: copy `en.ts` to `az.ts`, translate the values
 * (the type below makes the compiler report any missing key), register it here and add the locale to `Settings`.
 */
export type Messages = { [K in keyof typeof en]: string };
export type MessageKey = keyof Messages;

const locales = { en: en as Messages };
let current: Messages = locales.en;

export function setLocale(locale: keyof typeof locales) {
  current = locales[locale];
}

export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  const text = current[key];
  return vars ? text.replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name] ?? '')) : text;
}
