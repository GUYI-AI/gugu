import { inspectBrowserAnnotation } from './browser-annotation';
import { isAnnotationConversation, type AnnotationConversation } from '@shared/browser-annotation';
import { agentBrowserStateOf } from '@main/core/browser/agent-browser-state';
import {
  destroyBrowserPage, watchBrowserPage, copyBrowserScreenshot,
  focusBrowserHost,
  measureBrowserPage,
  mountBrowserPage,
  navigateBrowserPage,
  runBrowserPageCommand,
  setBrowserPageZoom,
  snapshotBrowserPage,
  type BrowserPageCommand,
} from '@main/core/browser/browser-page-views';
import { browserWebContentsRegistry } from '@main/core/browser/browser-webcontents-registry';
import { showWatchedBrowserContextMenu, controlRemoteSessionAppPage, sendRemoteSessionAppPage, unwatchRemoteSessionAppPage, watchRemoteSessionAppPage } from '@main/core/browser/remote-session-app-page';
import type { SessionAppPageControl } from '@shared/browser-session-app-page';
import { isBrowserPartition } from '@main/core/browser/webview-security';
import { createRPCController, withSender } from '@shared/lib/ipc/rpc';

/**
 * The browser procedures every host answers. The desktop's own (Chrome install, login import, data clearing) are in
 * browser-desktop-controller.ts, registered only where a window entry provides them (desktop-browser-host.ts).
 */
export const browserController = createRPCController({
  /** Whether an Agent holds this page and is operating it now; a tab asks when it comes on screen (events fire on change). */
  agentState: (browserId: string) => ({ state: agentBrowserStateOf(browserId) }),
  /** `sessionId`:页签开在哪条会话里(#7191 会话的 agent 据此找到自己的页签);新建任务的草稿面板不带。 */
  registerSession: async (args: { browserId: string; partition: string; sessionId?: string; conversation?: AnnotationConversation }) => {
    if (!args.browserId.trim() || !isBrowserPartition(args.partition) || (args.conversation !== undefined && (!isAnnotationConversation(args.conversation)
      || (args.sessionId && (args.conversation.kind !== 'session' || args.conversation.sessionId !== args.sessionId))))) {
      return { success: false as const, error: 'Invalid browser session' };
    }
    const previous = browserWebContentsRegistry.partition(args.browserId);
    if (previous && previous !== args.partition) await destroyBrowserPage(args.browserId);
    browserWebContentsRegistry.registerSession({
      browserId: args.browserId,
      partition: args.partition,
      ...(args.sessionId?.trim() ? { sessionId: args.sessionId } : {}),
      ...(args.conversation ? { conversation: args.conversation } : {}),
    });
    return { success: true as const };
  },

  unregisterSession: async (browserId: string) => {
    await destroyBrowserPage(browserId);
    return { success: true as const };
  },

  mountPage: (args: { browserId: string; partition: string; url: string; windowName: string }) => mountBrowserPage(args),
  ensureAgentPage: (args: { browserId: string; partition: string; url: string }) => mountBrowserPage(args),
  watchBrowserPage: withSender((sender, input: Parameters<typeof watchBrowserPage>[0]) => watchBrowserPage(input, sender)),
  showBrowserContextMenu: withSender((sender, args: Parameters<typeof showWatchedBrowserContextMenu>[1]) => showWatchedBrowserContextMenu(sender, args)),
  navigatePage: async (args: { browserId: string; url: string }) => ({ success: await navigateBrowserPage(args.browserId, args.url) }),
  pageCommand: async (args: { browserId: string; command: BrowserPageCommand }) => ({
    success: await runBrowserPageCommand(args.browserId, args.command),
  }),
  setPageZoom: async (args: { browserId: string; factor: number }) => ({ success: await setBrowserPageZoom(args.browserId, args.factor) }),
  measurePage: async (browserId: string) => ({ layout: await measureBrowserPage(browserId) }),
  snapshotPage: async (browserId: string) => ({ dataUrl: await snapshotBrowserPage(browserId) }),
  inspectAnnotation: inspectBrowserAnnotation,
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

  captureScreenshot: async (browserId: string) => ({
    success: await copyBrowserScreenshot(browserId),
  }),

});
