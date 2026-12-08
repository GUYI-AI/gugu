/**
 * Task-view tab registry.
 *
 * Instantiates the generic `createTabView` factory with the five task-specific
 * providers and wires in the task persistence adapter.
 *
 * `sessionTabView` is the singleton for task views; import from it to get typed
 * store-creator, hook, and derived types:
 *
 *   const paneLayout = sessionTabView.createPaneLayoutStore(ctx);
 *   paneLayout.open('file-view', { path: '/foo.png' });   // typed ✓
 *
 * Tab kinds and their open args are derived from the provider set,
 * so they stay in sync automatically.
 */

import { chatResourceTabProvider } from './chat-resource-tab-provider';
import { browserTabProvider } from '@renderer/features/browser/browser-tab-provider';
import { createTabView } from '@renderer/features/tabs/tab-view-factory';
import { acpChatTabProvider } from './acp/acp-chat-tab-provider';
import { sideChatTabProvider } from './acp/side-chat-tab-provider';
import { sessionTabProvider } from './session-tab-provider';
import type { SessionTabContext } from '../tabs/core/session-tab-context';
import { diffTabProvider } from './diff-view/diff-tab-provider';
import { recordedDiffTabProvider } from './diff-view/recorded-diff-tab-provider';
import { reviewTabProvider } from './diff-view/review-tab-provider';
import { fileViewTabProvider } from './file-view/file-view-tab-provider';
import { createSessionTabPersistor } from './stores/session-tab-view-persistor';
import { terminalTabProvider } from './terminals/terminal-tab-provider';
import { remotePortsTabProvider } from '../remote-hosts/workspace/remote-ports-tab';
import { sessionAppPageTabProvider } from '@renderer/features/browser/session-app-page-tab';
import { liveWindowTabProvider } from '../live-window/live-window-tab';
import { sessionDetailsTabProvider } from './session-details-tab';

export const sessionTabView = createTabView(
  [
    sessionTabProvider,
    acpChatTabProvider,
    sideChatTabProvider,
    fileViewTabProvider,
    chatResourceTabProvider,
    reviewTabProvider,
    diffTabProvider,
    recordedDiffTabProvider,
    browserTabProvider,
    terminalTabProvider,
    // #6264 别的机器上的会话才有的「端口」(照 VS Code Ports 视图);本机会话的清单里没有这一项。
    remotePortsTabProvider,
    // #1607 node 5 别的机器上的任务网页(咕咕 server 的无头浏览器)在这台的画面与接管。
    sessionAppPageTabProvider,
    // A computer on another machine: the conversation's picture in a tab.
    liveWindowTabProvider,
    sessionDetailsTabProvider
  ] as const,
  { makePersistor: (ctx) => createSessionTabPersistor(ctx as SessionTabContext) }
);

export const { useTabLayout, useTabSelection, TabLayoutProvider } = sessionTabView;

// Keep the registry export for consumers that still import it directly.
export const sessionTabRegistry = sessionTabView.registry;
