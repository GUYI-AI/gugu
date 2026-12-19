import { cancelCookieImport, cookieImportStatus, defaultBrowser, importDefaultBrowserCookies } from './browser-cookie-import';
import { clearBrowserData } from './browser-data-clear';
import { clearPartitionBrowsingData, listPersistedBrowserPartitions } from './browser-partition-cleanup';
import { browserWebContentsRegistry } from './browser-webcontents-registry';
import { standaloneKernelService } from './standalone-kernel-service';
import { appSettingsService } from '@main/core/settings/settings-service';
import {
  browserProfilePartition,
  DEFAULT_BROWSER_PROFILE_ID,
  isBrowserDataClearKind, isNamedBrowserProfileId,
  isBrowsingDataKind,
  type BrowserDataClearKind,
} from '@shared/browser';
import type { BrowserKernelAction } from '@shared/browser-kernel';
import { createRPCController } from '@shared/lib/ipc/rpc';

/**
 * @@@desktop-browser - The browser procedures only a desktop answers: installing Chrome, importing the default browser's
 * logins and clearing browsing data all work on this computer's standalone Chrome profiles. A Gugu server has no window
 * and runs no standalone Chrome, so its build never reaches this module (desktop-browser-host.ts); the server package's
 * gate checks that (scripts/gugu-server/server-chunks.mts).
 */
export const browserDesktopController = createRPCController({
  kernelStatus: () => standaloneKernelService().status(),
  kernelAction: (action: BrowserKernelAction) => standaloneKernelService().action(action),
  /** #7191 系统默认浏览器是哪一家、能不能从它导入登录(设置里那个按钮的文案用)。 */
  defaultBrowser: () => defaultBrowser(),

  /** #7191「从默认浏览器导入登录」:它的全部 cookie 一次导进这份浏览器配置。 */
  importDefaultBrowserCookies: async (profileId: string) => {
    try {
      return await importDefaultBrowserCookies(profileId);
    } catch (error) {
      return { ok: false as const, browser: defaultBrowser().name, reason: 'other' as const, detail: error instanceof Error ? error.message : String(error) };
    }
  },

  /** While an import runs: whether it waits for the person at macOS's keychain dialogs (the settings show Cancel then). */
  importStatus: () => cookieImportStatus(),
  cancelImport: () => cancelCookieImport(),

  clearData: async (browserId: string, kind: BrowserDataClearKind) => {
    if (!isBrowserDataClearKind(kind)) {
      return { success: false as const, error: 'Invalid browser data clear kind' };
    }
    const partition = browserWebContentsRegistry.partition(browserId);
    if (!partition) return { success: false };
    await clearBrowserData(partition, kind === 'storage' ? 'all' : kind);
    return { success: true };
  },

  clearProfileStorage: async (profileId: string) => {
    if (!isNamedBrowserProfileId(profileId)) return { success: false };
    await clearBrowserData(browserProfilePartition(profileId), 'all');
    return { success: true };
  },

  clearBrowsingData: async (kind: string) => {
    if (!isBrowsingDataKind(kind)) {
      return { success: false as const, error: 'Invalid browsing data kind' };
    }
    // A profile's own old partition is cleared by clearBrowserData; the rest are retired partitions no profile owns.
    const partitions = await collectBrowserPartitions();
    for (const partition of await listPersistedBrowserPartitions()) {
      if (!partitions.includes(partition)) await clearPartitionBrowsingData(partition, kind);
    }
    for (const partition of partitions) await clearBrowserData(partition, kind);
    return { success: true };
  },
});

// Explicit browsing-data controls include legacy on-disk partitions too. Their
// retirement never authorizes startup deletion of cookies or unsaved site data.
async function collectBrowserPartitions(): Promise<string[]> {
  const browserSettings = await appSettingsService.get('browser');
  const partitions = new Set<string>([browserProfilePartition(DEFAULT_BROWSER_PROFILE_ID)]);
  for (const profile of browserSettings.profiles) {
    partitions.add(browserProfilePartition(profile.id));
  }
  for (const partition of browserWebContentsRegistry.registeredPartitions) {
    partitions.add(partition);
  }
  return [...partitions];
}
