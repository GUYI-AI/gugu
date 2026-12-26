import { lstatSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isAccountSessionDir } from '../../../../../shared/session-layout';
import { APP_INSTALL_DIRECTORIES } from '../../migrations/app-install-directory';
import { isValidExtensionId } from '@shared/extensions/manifest';
import { appsRoot, appsService, windowAppSelection } from './apps-root';
import { AppsService } from './apps-service';
import {
  appSessionBytes, clearAppSessionData, clearAppStorage, configureAppSession, isAppSessionConfigured, releaseAppSession, reloadAppSurfaces,
} from './app-session';
import {
  chatMembersChanged, chatsWithPages, groupMountsChanged, hasOpenPage, notifyGroupWorkspaceChanged,
  notifyInstalledAppsChanged, notifyWatchedChatsChanged, onLastPageClosed, unbindAppSurfaces,
} from './app-bridge';
import type { AppPageRequest, AppRevision } from './app-window-link';

export async function applyRevision(change: AppRevision): Promise<void> {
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

export function applyPageRequest({ kind, appId }: AppPageRequest): void | boolean | Promise<number | boolean | void> {
  if (typeof appId !== 'string' || !isValidExtensionId(appId)) throw new Error('Invalid App id');
  switch (kind) {
    case 'isOpen': return hasOpenPage(appId);
    case 'untilClosed': return untilClosed(appId);
    case 'bytes': return appSessionBytes(appId);
    case 'clear': return clearAppStorage(appId).then(() => true);
    case 'unbind':
    case 'disable':
      unbindAppSurfaces(appId);
      if (isAppSessionConfigured(appId)) releaseAppSession(appId);
      return;
    case 'remove':
      if (stillInstalled(appId)) return true;
      return clearAppSessionData(appId).then(() => true);
    case 'activate':
    case 'installed':
    case 'permissions': return configurePage(appId, kind);
    default: throw new Error('Unknown App page request');
  }
}

// The partition belongs to the device. Under its lock, check only for bundle entries, including an App
// reinstalled by the caller while offline. A confirmed removal need not mean deleting a shared partition.
function stillInstalled(appId: string): boolean {
  const selection = windowAppSelection();
  if (!selection) return appsService().isInstalled(appId);
  const here = dirname(appsRoot());
  if (!isAccountSessionDir(here, selection.accountId)) throw new Error('The App directory does not match this account');
  const accounts = dirname(here);
  return readdirSync(accounts, { withFileTypes: true }).some(entry =>
    entry.isDirectory() && APP_INSTALL_DIRECTORIES.some(directory =>
      lstatSync(join(accounts, entry.name, directory, appId), { throwIfNoEntry: false })
        && new AppsService(join(accounts, entry.name, directory)).isInstalled(appId)));
}

function untilClosed(appId: string): Promise<void> | void {
  if (!hasOpenPage(appId)) return;
  return new Promise<void>((resolve) => {
    const stop = onLastPageClosed((id) => {
      if (id !== appId) return;
      stop();
      resolve();
    });
  });
}

function configurePage(appId: string, kind: 'activate' | 'installed' | 'permissions'): void {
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
