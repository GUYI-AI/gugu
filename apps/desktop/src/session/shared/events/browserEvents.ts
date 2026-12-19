import type { ProjectionHostPacket } from '@shared/extensions/projection-protocol';
import type { SessionAppPageState } from '@shared/browser-session-app-page';
import { defineEvent } from '@shared/lib/ipc/events';

export const browserOpenInNewTabChannel = defineEvent<{
  sourceBrowserId: string;
  url: string;
  /**
   * The page opened itself (window.open / target=_blank): main already holds it under this browserId, with its
   * opener kept. The new tab adopts that page instead of loading `url` again. Absent: a fresh page loads `url`.
   */
  browserId?: string;
}>('browser:open-in-new-tab');

/**
 * Whether an Agent holds this browser page through a task-page lease, and whether one of its commands is running on it
 * now. `idle`: no Agent holds the page. Pausing and continuing belong to the Agent's conversation, not to the page.
 */
export type BrowserAgentState = 'driving' | 'lent' | 'idle';
export const browserAgentStateChannel = defineEvent<{ browserId: string; state: BrowserAgentState }>('browser:agent-state');

export type BrowserPageState = { url: string; title: string; canGoBack: boolean; canGoForward: boolean };
export type BrowserPageEventType =
  | 'reconnected'
  | 'dom-ready'
  | 'did-start-loading'
  | 'did-stop-loading'
  | 'did-navigate'
  | 'did-navigate-in-page'
  | 'did-fail-load'
  | 'console-message'
  | 'page-title-updated'
  | 'page-favicon-updated'
  | 'focus'
  | 'blur'
  | 'input-idle'
  /** The page closed itself (window.close() in a page a site opened): its tab closes too. */
  | 'closed';
export type BrowserPageEvent = {
  browserId: string;
  type: BrowserPageEventType;
  /** 与原先 `<webview>` 同名事件上的字段一样(url、errorCode、title、favicons…)。 */
  detail: Record<string, unknown>;
  state: BrowserPageState;
};
export const browserPageEventChannel = defineEvent<BrowserPageEvent>('browser:page-event');

/**
 * #1607 node 5 — a task's page on another of the person's computers (a Gugu server's), shown in this tab as its live
 * picture: the packets of one watch (`rpc.browser.watchTaskPage`), with the projection protocol's shapes.
 */
export const browserSessionAppPagePacketChannel = defineEvent<{ watchId: string; packet: ProjectionHostPacket }>('browser:task-page-packet');
/** That page's toolbar state (address, title, loading, back / forward), whenever it changes there. */
export const browserSessionAppPageStateChannel = defineEvent<{ watchId: string; state: SessionAppPageState }>('browser:task-page-state');

export const browserLinkCopiedChannel = defineEvent<{
  kind: 'image' | 'link' | 'url';
  url: string;
}>('browser:link-copied');

/**
 * The first open of a browser profile carried the built-in browser's logins over (`electron-login-migration`) and some
 * did not come: it failed (it runs again on the next open), or left cookies out (partitioned or refused by Chrome).
 */
export type BrowserLoginMigrationOutcome = { outcome: 'failed' } | { outcome: 'skipped'; skipped: number; written: number };
export const browserLoginMigrationChannel = defineEvent<{ browserId: string } & BrowserLoginMigrationOutcome>('browser:login-migration');

/** A download from a web tab did not reach the place the person chose (it failed in Chrome, or could not be moved there). */
export const browserDownloadFailedChannel = defineEvent<{ filename: string }>('browser:download-failed');

/** The Chrome process behind this tab went away on its own (it crashed or was killed). The tab offers to open the page again. */
export const browserPageCrashedChannel = defineEvent<{ browserId: string }>('browser:page-crashed');
