import { appsService } from './apps-root';
import {
  configureAppSession, isAppSessionConfigured, releaseAppSession, reloadAppSurfaces,
} from './app-session';
import {
  chatMembersChanged, chatsWithPages, groupMountsChanged, notifyGroupWorkspaceChanged,
  notifyInstalledAppsChanged, notifyWatchedChatsChanged, unbindAppSurfaces,
} from './app-bridge';
import { log } from '@main/lib/logger';
import type { MemberChange } from '@shared/extensions/app-files-core';

type AppRevision =
  | { kind: 'workspace'; changes: { chatId: string; itemIds: string[] }[] }
  | { kind: 'mounts' | 'devices' | 'skipped' | 'inventory' }
  | { kind: 'members'; changes: [string, MemberChange[]][]; renamed: string[] };

/** Tells every App page and program that watches what changed. */
export async function notifyAppWatchers(change: AppRevision): Promise<void> {
  switch (change.kind) {
    case 'workspace': return notifyGroupWorkspaceChanged(change.changes);
    case 'mounts': return groupMountsChanged();
    case 'devices': return notifyWatchedChatsChanged();
    case 'inventory': return notifyInstalledAppsChanged();
    case 'skipped':
      groupMountsChanged();
      await Promise.all([notifyWatchedChatsChanged(), ...chatsWithPages().map((chatId) =>
        chatMembersChanged(chatId, [{ memberId: null, left: false }]))]);
      return;
    case 'members': {
      const byChat = new Map(change.changes);
      if (change.renamed.length) for (const chatId of chatsWithPages()) {
        byChat.set(chatId, [...(byChat.get(chatId) ?? []), ...change.renamed.map((memberId) => ({ memberId, left: false, renamed: true }))]);
      }
      await Promise.all([...byChat].map(([id, members]) => chatMembersChanged(id, members)));
      return;
    }
    default: throw new Error('Unknown App revision');
  }
}

export function refreshAppLists(): void {
  void notifyAppWatchers({ kind: 'inventory' }).catch((error: unknown) =>
    log.warn('App lists could not refresh after the change', { error }));
}

/** Lets an App's pages go, and its partition with them. */
export function releaseAppPages(appId: string): void {
  unbindAppSurfaces(appId);
  if (isAppSessionConfigured(appId)) releaseAppSession(appId);
}

/** Hardens an App's partition for what it was granted; its open pages load again, unless one is just opening. */
export function configureAppPages(appId: string, kind: 'activate' | 'installed' | 'permissions'): void {
  if (kind === 'installed' && !isAppSessionConfigured(appId)) return;
  const service = appsService();
  const installed = service.get(appId);
  if (kind === 'activate' && !service.isEnabled(appId)) throw new Error(`Extension is switched off: ${appId}`);
  configureAppSession({
    extensionId: appId,
    apiVersion: installed.manifest.apiVersion,
    rootDir: installed.rootDir,
    networkHosts: service.grantedHosts(appId),
    declaredHosts: installed.manifest.permissions?.network ?? [],
  });
  if (kind !== 'activate') reloadAppSurfaces(appId);
}
