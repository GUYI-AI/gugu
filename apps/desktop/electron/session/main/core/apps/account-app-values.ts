import { userIdFromSupabaseAccessToken } from '@gugu/core';
import { readUserSettingsConfig, updateUserSettingsConfig } from '@gugu/core/cloud/userSettings';
import { appKey } from '@shared/extensions/app-identity';
import { ACCOUNT_KEY, ACCOUNT_VALUE_MAX, ACCOUNT_VALUES_MAX } from '@shared/extensions/bridge-protocol';
import { log } from '@main/lib/logger';
import { accountSettingsClient, currentAccountAccessToken } from './account-token';
import type { BridgeCaller } from './app-bridge-types';
import { appsService } from './apps-root';

/**
 * `gugu.account` (API 91): small values an App keeps in its person's account, the same on all their computers. One
 * `identity.user_settings` row an App (`app:<publisher>/<id>`), so a write tells only of that App, and an App reaches no
 * other's. Whoever watches is given the value now and after each change: the row is read again when the account says it
 * changed, and when its topic is (re)joined. An uninstall leaves the row.
 */

type Scope = `app:${string}`;
type Values = Record<string, unknown>;

export interface AccountValuesMachine {
  /** `appKey` of an installed App; null when nothing names it across computers. */
  appKey(appId: string): string | null;
  /** The signed-in account's rows, null when signed out. */
  account(): Promise<{ read(scope: Scope): Promise<Values>; write(scope: Scope, edit: (values: Values) => Values): Promise<void> } | null>;
  warn(message: string, detail: Record<string, unknown>): void;
}

/** One page's (or program's) watch of one key, and what it was last told, as JSON. */
interface Watcher { pageId: number; key: string; hear: (value: unknown) => void; told?: string }

const refused = (code: 'invalid' | 'denied' | 'unavailable' | 'too-large', message: string) => Object.assign(new Error(message), { code });
const valueIn = (values: Values, key: string): unknown => (Object.hasOwn(values, key) ? values[key] : null);
const bytes = (text: string) => Buffer.byteLength(text, 'utf8');

export function createAccountValues(machine: AccountValuesMachine) {
  const watchers = new Map<Scope, Map<string, Watcher>>();
  const reading = new Map<Scope, Promise<void>>();
  const again = new Set<Scope>();
  const writing = new Map<Scope, Promise<unknown>>();

  const scopeOf = (appId: string): Scope => {
    const key = machine.appKey(appId);
    if (!key) throw refused('denied', 'This App has no verified publisher, so the account cannot keep its values: install it again');
    return `app:${key}`;
  };
  const keyOf = (key: unknown): string => {
    if (typeof key !== 'string' || !ACCOUNT_KEY.test(key)) throw refused('invalid', 'A key is 1 to 64 letters, digits, ".", "_" or "-", and begins with a letter or digit');
    return key;
  };
  const account = async () => {
    const rows = await machine.account();
    if (!rows) throw refused('unavailable', 'Nobody is signed in');
    return rows;
  };

  /** Reads an App's row and tells whoever watches what moved; one reading at a time, so an older one never tells last. */
  function refresh(scope: Scope): Promise<void> {
    const running = reading.get(scope);
    if (running) {
      again.add(scope);
      return running;
    }
    const pass = (async () => {
      do {
        again.delete(scope);
        if (!watchers.has(scope)) return;
        try {
          const rows = await machine.account();
          if (!rows) return;
          const values = await rows.read(scope);
          for (const watcher of watchers.get(scope)?.values() ?? []) {
            const value = valueIn(values, watcher.key);
            const said = JSON.stringify(value);
            if (said === watcher.told) continue;
            watcher.told = said;
            watcher.hear(value);
          }
        } catch (error) {
          machine.warn('an App\'s account values could not be read', { scope, error: error instanceof Error ? error.message : String(error) });
        }
      } while (again.has(scope));
    })().finally(() => { reading.delete(scope); });
    reading.set(scope, pass);
    return pass;
  }

  function drop(scope: Scope, id: string): void {
    const mine = watchers.get(scope);
    mine?.delete(id);
    if (mine && !mine.size) watchers.delete(scope);
  }

  return {
    async get(appId: string, key: unknown): Promise<unknown> {
      const [scope, name] = [scopeOf(appId), keyOf(key)];
      return valueIn(await (await account()).read(scope), name);
    },

    async set(appId: string, key: unknown, value: unknown): Promise<void> {
      const [scope, name] = [scopeOf(appId), keyOf(key)];
      const text = JSON.stringify(value) as string | undefined;
      if (text === undefined) throw refused('invalid', 'account.set takes a JSON value, or null to remove the key');
      if (bytes(text) > ACCOUNT_VALUE_MAX) throw refused('too-large', `A value is at most ${ACCOUNT_VALUE_MAX} bytes of JSON`);
      const kept: unknown = JSON.parse(text);
      // One write of an App at a time here: two of its own would only spend each other's retries.
      const write = (writing.get(scope) ?? Promise.resolve()).catch(() => undefined).then(async () => (await account()).write(scope, (values) => {
        const next = { ...values };
        if (kept === null) delete next[name];
        else next[name] = kept;
        if (kept !== null && bytes(JSON.stringify(next)) > ACCOUNT_VALUES_MAX) throw refused('too-large', `An App's values are at most ${ACCOUNT_VALUES_MAX} bytes of JSON in all`);
        return next;
      }));
      writing.set(scope, write);
      await write;
      // Watchers here need not wait for the account to say so.
      void refresh(scope);
    },

    async watch(caller: Pick<BridgeCaller, 'pageId' | 'extensionId' | 'hear'>, key: unknown, on: boolean): Promise<void> {
      const [scope, name] = [scopeOf(caller.extensionId), keyOf(key)];
      const id = `${caller.pageId}\n${name}`;
      if (!on) return drop(scope, id);
      // Kept before the first wait: an unwatch that follows finds it.
      const mine = watchers.get(scope) ?? new Map<string, Watcher>();
      watchers.set(scope, mine);
      mine.set(id, { pageId: caller.pageId, key: name, hear: (value) => caller.hear({ type: 'accountValue', key: name, value }) });
      if (!(await machine.account())) {
        drop(scope, id);
        throw refused('unavailable', 'Nobody is signed in');
      }
      await refresh(scope);
    },

    /** The account says this row changed, or (none named) its topic was (re)joined: read what is watched. */
    async changed(scope?: string): Promise<void> {
      await Promise.all([...watchers.keys()].filter((one) => scope === undefined || one === scope).map(refresh));
    },

    /** The page or program went: its watches go. */
    stop(pageId: number): void {
      for (const [scope, mine] of watchers) {
        for (const [id, watcher] of mine) if (watcher.pageId === pageId) drop(scope, id);
      }
    },

    watching: (pageId: number): boolean => [...watchers.values()].some((mine) => [...mine.values()].some((watcher) => watcher.pageId === pageId)),
  };
}

export const accountValues = createAccountValues({
  appKey: (appId) => {
    const identity = appsService().identityOf(appId);
    return identity ? appKey(identity) : null;
  },
  async account() {
    const token = await currentAccountAccessToken();
    const userId = token ? userIdFromSupabaseAccessToken(token) : null;
    if (!token || !userId) return null;
    const client = accountSettingsClient(token);
    return {
      read: (scope) => readUserSettingsConfig(client, userId, scope),
      write: async (scope, edit) => { await updateUserSettingsConfig(client, userId, scope, edit); },
    };
  },
  warn: (message, detail) => log.warn(`account values: ${message}`, detail),
});

/** For the host's topic follow (account-values-follow.ts). */
export const accountValuesChanged = (scope?: string): Promise<void> => accountValues.changed(scope);
