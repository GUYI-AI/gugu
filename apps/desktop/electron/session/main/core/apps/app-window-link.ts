import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, rmdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { dataPath } from '@gugu/core/local/state/localData';
import { KeyedMutex } from '@gugu/session-core/lib';
import { isValidExtensionId } from '@shared/extensions/manifest';
import { WINDOW_ACCOUNT_NOT_SHOWN } from '../../../../foundation/server/attach-protocol';
import { windowAsker } from '../../../../foundation/server/window-calls';
import { appsRoot } from './apps-root';
import { log } from '@main/lib/logger';
import type { MemberChange } from '@shared/extensions/app-files-core';

export type AppRevision =
  | { kind: 'workspace'; changes: { chatId: string; itemIds: string[] }[] }
  | { kind: 'mounts' | 'devices' | 'skipped' | 'inventory' }
  | { kind: 'members'; changes: [string, MemberChange[]][]; renamed: string[] }
  | { kind: 'backgrounds'; appIds: string[]; from?: string };

export type AppPageRequest = {
  kind: 'activate' | 'permissions' | 'installed' | 'disable' | 'unbind' | 'remove' | 'clear' | 'bytes' | 'isOpen' | 'untilClosed';
  appId: string;
};
export type AppWindowRequest = AppPageRequest | AppRevision;
type WindowCall = (request: AppWindowRequest) => Promise<unknown>;

// Only a desktop account process has a different owner of its Electron sessions.
const appWindow = () => windowAsker('appPage');

export const APP_WINDOW_ABSENT = Symbol('no matching App window');

/** An account's process of this computer: its App background pages are run by the window (app-background.ts). */
export const windowRunsBackgrounds = (): boolean => appWindow() !== null;

/** No window of this computer to ask, or one that shows another account. */
export function absent(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 'window_absent' || code === WINDOW_ACCOUNT_NOT_SHOWN;
}

async function ifShown<T>(work: () => Promise<T>): Promise<T | typeof APP_WINDOW_ABSENT> {
  try { return await work(); }
  catch (error) {
    if (!absent(error)) throw error;
    return APP_WINDOW_ABSENT;
  }
}

// @@@pending-app-storage - Only an uninstall can leave a request to reclaim an orphan partition. An explicit
// clear is for the device as it is now. Replaying it after an account switch could erase another person's edits.
const storage = new KeyedMutex();
const pendingRoot = () => dataPath(dirname(appsRoot()), 'pending-app-storage');

function marker(appId: string): string {
  if (!isValidExtensionId(appId)) throw new Error('Invalid App id');
  return join(pendingRoot(), appId);
}

async function drain(send: WindowCall, appId: string): Promise<void> {
  const path = marker(appId);
  if (!statSync(path, { throwIfNoEntry: false })) return;
  if (await send({ kind: 'remove', appId }) !== true) throw new Error('The window did not confirm App removal');
  rmdirSync(path);
}

/** Also called when the account gets its window back. Opening an App never relies on this notification winning a race. */
export async function flushPendingAppStorage(): Promise<void> {
  const send = appWindow();
  if (!send) return;
  const dir = pendingRoot();
  if (!statSync(dir, { throwIfNoEntry: false })) return;
  await Promise.all(readdirSync(dir).map(id => storage.runExclusive(id, () => ifShown(() => drain(send, id)))));
}

export async function onAppWindow(request: AppPageRequest, beforeClear?: () => Promise<void>): Promise<unknown> {
  const send = appWindow();
  if (!send) {
    if (beforeClear) await beforeClear();
    return (await import('./app-window')).applyPageRequest(request);
  }
  const { appId, kind } = request;
  if (kind === 'clear') {
    return storage.runExclusive(appId, async () => {
      if (beforeClear) await beforeClear();
      if (await send(request) !== true) throw new Error('The window did not confirm clearing App storage');
    });
  }
  if (kind === 'remove') {
    return storage.runExclusive(appId, async () => {
      mkdirSync(marker(appId), { recursive: true, mode: 0o700 });
      if (beforeClear) await beforeClear();
      return ifShown(() => drain(send, appId));
    });
  }
  if (kind === 'activate' || kind === 'installed' || kind === 'permissions') {
    const configure = () => storage.runExclusive(appId, async () => {
      await drain(send, appId);
      return send(request);
    });
    // Only a real opening may cancel Quit. An absent window cannot open an App.
    return kind === 'activate' ? configure() : ifShown(configure);
  }
  return ifShown(() => send(request));
}

// Programs in the account process and pages in the window can both be watching the same chat.
export async function notifyAppWatchers(change: AppRevision): Promise<void> {
  const { applyRevision } = await import('./app-window');
  const send = appWindow();
  await Promise.all([applyRevision(change), send && ifShown(() => send(change))]);
}

// Tells the window that this account's process is not the one it heard from before.
const thisProcess = randomUUID();

/** Every one that should run now, not a change: a window that missed one is set right by the next. */
export async function tellWindowBackgrounds(appIds: string[]): Promise<void> {
  const send = appWindow();
  if (send) await ifShown(() => send({ kind: 'backgrounds', appIds, from: thisProcess }));
}

export function refreshAppLists(): void {
  void notifyAppWatchers({ kind: 'inventory' }).catch((error: unknown) =>
    log.warn('App lists could not refresh after the change', { error }));
}

export async function appPageOpen(appId: string, closed: (id: string) => void, failed: (error: unknown) => void): Promise<boolean> {
  const send = appWindow();
  if (!send) return (await import('./app-bridge')).hasOpenPage(appId);
  const open = await ifShown(() => send({ kind: 'isOpen', appId }));
  if (open === APP_WINDOW_ABSENT) return false;
  if (typeof open !== 'boolean') throw new Error('The window did not report whether this App is open');
  if (!open) return false;
  // The window rechecks when subscribing, so closing between these two calls cannot lose the wakeup.
  if (!waiting.has(appId)) {
    waiting.add(appId);
    void ifShown(() => send({ kind: 'untilClosed', appId })).then(() => {
      waiting.delete(appId);
      closed(appId);
    }, (error: unknown) => { waiting.delete(appId); failed(error); });
  }
  return true;
}
const waiting = new Set<string>();
