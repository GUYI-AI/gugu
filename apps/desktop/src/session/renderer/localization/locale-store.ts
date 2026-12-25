import {
  getLocaleSnapshot,
  i18n,
  registerLocaleNamespace,
  subscribeLocale,
} from '@/i18n/runtime';
import { edition } from '@gugu/edition/shared';
import { enUSMessages, type SessionMessageKey, zhCNMessages } from './messages';
export type SessionMessageValues = Readonly<Record<string, string | number>>;

let registered = false;

export function registerSessionLocaleResources(): void {
  if (registered) return;
  registerLocaleNamespace('session', {
    'zh-CN': { ...zhCNMessages, ...edition.sessionCopy['zh-CN'] },
    'en-US': { ...enUSMessages, ...edition.sessionCopy['en-US'] },
  });
  // An edition can change words with the language unchanged (an organization's name put on or taken off), and says so this way.
  i18n.on('languageChanged', () => { plain = null; });
  registered = true;
}

export function getSessionLocaleSnapshot() {
  return getLocaleSnapshot();
}

export const subscribeSessionLocale = subscribeLocale;

/** Whether a string the host sent is one of our message keys (the host speaks in keys; a harness's own words are not). */
export function isSessionMessageKey(value: string): value is SessionMessageKey {
  return Object.hasOwn(enUSMessages, value);
}

/** What `i18n.t` answers for a key it has in no language (a value no message is). */
const MISSING = '\u0000missing session message';
/** Messages without values, as resolved for one language: the composer's menus ask for the same labels on every draw. */
let plain: { locale: string; texts: Map<string, string> } | null = null;

export function translateSessionMessage(
  messageKey: SessionMessageKey | string,
  values: SessionMessageValues = {}
): string {
  registerSessionLocaleResources();
  // The language i18next answers in now (`changeLanguage` moves it, with the locale snapshot or without).
  const locale = i18n.language;
  const valueless = Object.keys(values).length === 0;
  if (valueless) {
    if (plain?.locale !== locale) plain = { locale, texts: new Map() };
    const known = plain.texts.get(messageKey);
    if (known !== undefined) return known;
  }
  // One resolution: `exists` and then `t` resolved every message twice.
  const text = i18n.t(messageKey, { ns: 'session', ...values, interpolation: { prefix: '{', suffix: '}' }, defaultValue: MISSING });
  if (text === MISSING) throw new Error(`Missing session translation: ${locale}:${messageKey}`);
  if (valueless) plain!.texts.set(messageKey, text);
  return text;
}
