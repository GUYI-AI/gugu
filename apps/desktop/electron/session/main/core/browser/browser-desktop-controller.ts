import { cancelCookieImport, cookieImportStatus, defaultBrowser, importDefaultBrowserCookies } from './browser-cookie-import';
import { listPersistedBrowserPartitions } from './browser-partition-cleanup';
import { browserWebContentsRegistry } from './browser-webcontents-registry';
import { hasSeparateBrowserData, removeSeparateBrowserData } from './separate-browser-data';
import {
  browserProfilePartition,
  DEFAULT_BROWSER_PROFILE_ID,
  isBrowserDataClearKind,
  isBrowsingDataKind,
  type BrowserDataClearKind,
} from '@shared/browser';
import { createRPCController } from '@shared/lib/ipc/rpc';

/**
 * @@@desktop-browser - The browser procedures only a desktop answers: importing the default browser's
 * logins, clearing browsing data and removing what an earlier separate Chrome left. A Gugu server has no window, so its
 * build never reaches this module (desktop-browser-host.ts); the server package's gate checks that (scripts/gugu-server/server-chunks.mts).
 */
export const browserDesktopController = createRPCController({
  separateBrowserData: async () => ({ present: await hasSeparateBrowserData() }),
  removeSeparateBrowserData: () => removeSeparateBrowserData(),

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
    return { success: await browserWebContentsRegistry.clearData(browserId, kind) };
  },

  clearProfileStorage: async (profileId: string) => ({
    success: await browserWebContentsRegistry.clearProfileStorage(profileId),
  }),

  /** `profileIds`: the account's profiles, which its settings page has; this window may hold no account's settings. */
  clearBrowsingData: async (kind: string, profileIds: readonly string[]) => {
    if (!isBrowsingDataKind(kind)) throw new Error('Invalid browsing data kind');
    // Retired partitions that no profile owns any more are cleared with the rest.
    const partitions = new Set(collectBrowserPartitions(profileIds));
    for (const partition of await listPersistedBrowserPartitions()) partitions.add(partition);
    await browserWebContentsRegistry.clearBrowsingData(kind, [...partitions]);
    // Clearing everything also takes what the separate Chrome of an earlier build left: nothing can clear it by kind.
    if (kind === 'all') await removeSeparateBrowserData();
  },
});

// Explicit browsing-data controls include legacy on-disk partitions too. Their
// retirement never authorizes startup deletion of cookies or unsaved site data.
function collectBrowserPartitions(profileIds: readonly string[]): string[] {
  const partitions = new Set<string>([browserProfilePartition(DEFAULT_BROWSER_PROFILE_ID)]);
  for (const id of profileIds) partitions.add(browserProfilePartition(id));
  for (const partition of browserWebContentsRegistry.registeredPartitions) {
    partitions.add(partition);
  }
  return [...partitions];
}
