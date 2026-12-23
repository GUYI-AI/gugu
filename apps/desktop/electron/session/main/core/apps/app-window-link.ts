import { log } from '@main/lib/logger';
import type { MemberChange } from '@shared/extensions/app-files-core';

export type AppRevision =
  | { kind: 'workspace'; changes: { chatId: string; itemIds: string[] }[] }
  | { kind: 'mounts' | 'devices' | 'skipped' | 'inventory' }
  | { kind: 'members'; changes: [string, MemberChange[]][]; renamed: string[] };

export type AppPageRequest = {
  kind: 'activate' | 'permissions' | 'installed' | 'disable' | 'unbind' | 'remove' | 'clear' | 'bytes' | 'isOpen' | 'untilClosed';
  appId: string;
};
type WindowRequest = AppPageRequest | AppRevision;
type WindowCall = (request: WindowRequest) => Promise<unknown>;

// Only a desktop account process has a different owner of its Electron sessions.
let remote: WindowCall | null = null;
export function setAppWindowCall(call: WindowCall | null): void {
  remote = call;
}

export async function onAppWindow(request: AppPageRequest): Promise<unknown> {
  if (remote) return remote(request);
  const { applyPageRequest } = await import('./app-window');
  return applyPageRequest(request);
}

// Programs in the account process and pages in the window can both be watching the same chat.
export async function notifyAppWatchers(change: AppRevision): Promise<void> {
  const { applyRevision } = await import('./app-window');
  await Promise.all([applyRevision(change), remote?.(change)]);
}

export function refreshAppLists(): void {
  void notifyAppWatchers({ kind: 'inventory' }).catch((error: unknown) =>
    log.warn('App lists could not refresh after the change', { error }));
}

export async function appPageOpen(appId: string, closed: (id: string) => void, failed: (error: unknown) => void): Promise<boolean> {
  if (!remote) return (await import('./app-bridge')).hasOpenPage(appId);
  const open = await remote({ kind: 'isOpen', appId });
  if (typeof open !== 'boolean') throw new Error('The window did not report whether this App is open');
  if (!open) return false;
  // The window rechecks when subscribing, so closing between these two calls cannot lose the wakeup.
  if (!waiting.has(appId)) {
    waiting.add(appId);
    void remote({ kind: 'untilClosed', appId }).then(() => {
      waiting.delete(appId);
      closed(appId);
    }, (error: unknown) => { waiting.delete(appId); failed(error); });
  }
  return true;
}
const waiting = new Set<string>();
