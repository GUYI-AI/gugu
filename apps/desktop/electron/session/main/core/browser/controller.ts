import { inspectBrowserAnnotation } from './browser-annotation';
import { cancelCookieImport, cookieImportStatus, defaultBrowser, importDefaultBrowserCookies } from './browser-cookie-import';
import { listPersistedBrowserPartitions } from './browser-partition-cleanup';
import { pageStorageAccount } from '@main/core/apps/apps-root';
import { isAnnotationConversation, type AnnotationConversation } from '@shared/browser-annotation';
import { configureBrowserProfileSession } from '@main/core/browser/browser-profile-session';
import { agentBrowserStateOf } from '@main/core/browser/agent-browser-state';
import {
  closeAgentBadgeLayers,
  destroyBrowserPage,
  ensureAgentBrowserPage,
  focusBrowserHost,
  layoutBrowserPage,
  measureBrowserPage,
  mountBrowserPage,
  navigateBrowserPage,
  releaseBrowserPage,
  runBrowserPageCommand,
  setBrowserPageZoom,
  snapshotBrowserPage,
  type BrowserPageCommand,
} from '@main/core/browser/browser-page-views';
import { browserWebContentsRegistry } from '@main/core/browser/browser-webcontents-registry';
import { controlRemoteSessionAppPage, sendRemoteSessionAppPage, unwatchRemoteSessionAppPage, watchRemoteSessionAppPage } from '@main/core/browser/remote-session-app-page';
import type { SessionAppPageControl } from '@shared/browser-session-app-page';
import { isBrowserPartition } from '@main/core/browser/webview-security';
import {
  accountBrowserPrefix,
  browserProfilePartition,
  DEFAULT_BROWSER_PROFILE_ID,
  isBrowserDataClearKind,
  isBrowsingDataKind,
  type BrowserDataClearKind,
} from '@shared/browser';
import { createRPCController } from '@shared/lib/ipc/rpc';

export const browserController = createRPCController({
  /** Whether an Agent holds this page and is operating it now; a tab asks when it comes on screen (events fire on change). */
  agentState: (browserId: string) => ({ state: agentBrowserStateOf(browserId) }),
  /** The tab no longer wants these Agent bar layers: close them by window.open name (the UI never window.close()s a layer). */
  closeAgentBadgeLayers: (frameNames: string[]) => {
    closeAgentBadgeLayers(frameNames);
    return { success: true as const };
  },
  /** `sessionId`:页签开在哪条会话里(#7191 会话的 agent 据此找到自己的页签);新建任务的草稿面板不带。 */
  registerSession: (args: { browserId: string; partition: string; sessionId?: string; conversation?: AnnotationConversation }) => {
    if (!args.browserId.trim() || !isBrowserPartition(args.partition) || (args.conversation !== undefined && (!isAnnotationConversation(args.conversation)
      || (args.sessionId && (args.conversation.kind !== 'session' || args.conversation.sessionId !== args.sessionId))))) {
      return { success: false as const, error: 'Invalid browser session' };
    }
    configureBrowserProfileSession(args.partition);
    browserWebContentsRegistry.registerSession({
      browserId: args.browserId,
      partition: args.partition,
      ...(args.sessionId?.trim() ? { sessionId: args.sessionId } : {}),
      ...(args.conversation ? { conversation: args.conversation } : {}),
    });
    return { success: true as const };
  },

  unregisterSession: (browserId: string) => {
    // 页签关了:它的网页当场关掉(❌ 留一块没主的网页 view 在窗口里)。
    destroyBrowserPage(browserId);
    browserWebContentsRegistry.unregisterSession(browserId);
    return { success: true as const };
  },

  /**
   * #7274 页签的网页(主进程持有的 WebContentsView,见 browser-page-views.ts)。页签那边只有一块占位:
   * 挂上 / 报位置 / 卸下,以及代它向网页发的那几样操作。
   */
  mountPage: (args: { browserId: string; partition: string; url: string; windowName: string }) => mountBrowserPage(args),
  ensureAgentPage: (args: { browserId: string; partition: string; url: string }) => ensureAgentBrowserPage(args),
  layoutPage: (args: Parameters<typeof layoutBrowserPage>[0]) => ({ success: layoutBrowserPage(args) }),
  releasePage: (browserId: string) => {
    releaseBrowserPage(browserId);
    return { success: true as const };
  },
  navigatePage: (args: { browserId: string; url: string }) => ({ success: navigateBrowserPage(args.browserId, args.url) }),
  pageCommand: (args: { browserId: string; command: BrowserPageCommand }) => ({
    success: runBrowserPageCommand(args.browserId, args.command),
  }),
  setPageZoom: (args: { browserId: string; factor: number }) => ({ success: setBrowserPageZoom(args.browserId, args.factor) }),
  measurePage: async (browserId: string) => ({ layout: await measureBrowserPage(browserId) }),
  snapshotPage: async (browserId: string) => ({ dataUrl: await snapshotBrowserPage(browserId) }),
  inspectAnnotation: inspectBrowserAnnotation,
  setAnnotationBrowsing: (args: { browserId: string; browsing: boolean }) => ({
    success: browserWebContentsRegistry.setAnnotationBrowsing(args.browserId, args.browsing),
  }),
  /**
   * #1607 node 5: a task's page on another of the person's computers, watched here as its live picture. The person's
   * input goes to that page directly, as their click into a page on this computer does; no App is involved.
   */
  watchTaskPage: (args: { watchId: string; deviceId: string; sessionId: string }) => watchRemoteSessionAppPage(args),
  sendTaskPage: (args: { watchId: string; packet: unknown }) => sendRemoteSessionAppPage(args),
  controlTaskPage: (args: { watchId: string; control: SessionAppPageControl }) => controlRemoteSessionAppPage(args),
  unwatchTaskPage: (watchId: string) => ({ success: unwatchRemoteSessionAppPage(watchId) }),
  /** 界面要把焦点拿回自己身上(网页这个独立 view 拿着窗口焦点时,界面 JS 的 focus() 挪不动)。 */
  focusHost: (windowName: string) => ({ success: focusBrowserHost(windowName) }),

  setActiveBrowser: (browserId: string | null) => {
    browserWebContentsRegistry.setActiveBrowser(browserId);
    return { success: true as const };
  },

  getActiveBrowser: () => ({ browserId: browserWebContentsRegistry.getActiveBrowser() }),

  openDevTools: (browserId: string) => ({
    success: import.meta.env.DEV && browserWebContentsRegistry.openDevTools(browserId),
  }),

  captureScreenshot: async (browserId: string) => ({
    success: await browserWebContentsRegistry.captureScreenshotToClipboard(browserId),
  }),

  /** #7191 系统默认浏览器是哪一家、能不能从它导入登录(设置里那个按钮的文案用)。 */
  defaultBrowser: () => defaultBrowser(),

  /** #7191「从默认浏览器导入登录」:它的全部 cookie 一次导进这份浏览器配置。 */
  importDefaultBrowserCookies: async (profileId: string) => {
    try {
      return await importDefaultBrowserCookies(profileId, pageStorageAccount());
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
    success: await browserWebContentsRegistry.clearProfileStorage(profileId, pageStorageAccount()),
  }),

  /** `profileIds`: the account's profiles, which its settings page has; this window may hold no account's settings. */
  clearBrowsingData: async (kind: string, profileIds: readonly string[]) => {
    if (!isBrowsingDataKind(kind)) throw new Error('Invalid browsing data kind');
    const accountId = pageStorageAccount();
    const partitions = new Set(collectBrowserPartitions(profileIds, accountId));
    // Retired partitions that no profile owns any more are cleared with the rest.
    for (const partition of await listPersistedBrowserPartitions(accountId)) partitions.add(partition);
    await browserWebContentsRegistry.clearBrowsingData(kind, [...partitions]);
  },
});

// Explicit browsing-data controls include legacy on-disk partitions too. Their
// retirement never authorizes startup deletion of cookies or unsaved site data.
function collectBrowserPartitions(profileIds: readonly string[], accountId: string | null): string[] {
  const partitions = new Set<string>([browserProfilePartition(DEFAULT_BROWSER_PROFILE_ID, accountId)]);
  for (const id of profileIds) partitions.add(browserProfilePartition(id, accountId));
  // The account shown before can still have a page here: its removal is on the way, or was lost with a reload.
  for (const partition of browserWebContentsRegistry.registeredPartitions) {
    if (accountId === null || partition.startsWith(accountBrowserPrefix(accountId))) partitions.add(partition);
  }
  return [...partitions];
}
