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
 * 用户点进了这个网页。点进网页的按下、聚焦都发生在网页自己的进程里,咕咕的界面收不到,
 * 只有主进程看得见 —— 两个网页并排时靠它让页签的焦点跟到点的那一边(spec session-page「并排」)。
 */
export const browserFocusedChannel = defineEvent<{ browserId: string }>('browser:focused');

/**
 * Whether an Agent holds this browser page through a task-page lease, and whether one of its commands is running on it
 * now. `idle`: no Agent holds the page. Pausing and continuing belong to the Agent's conversation, not to the page.
 */
export type BrowserAgentState = 'driving' | 'lent' | 'idle';
export const browserAgentStateChannel = defineEvent<{ browserId: string; state: BrowserAgentState }>('browser:agent-state');

/**
 * #7274 页签里那张网页此刻的导航状态,随每一条网页事件一起报(网页是主进程持有的 WebContentsView,页签那边
 * 读不到它,只能照这一份画地址栏、前进后退)。
 */
export type BrowserPageState = { url: string; title: string; canGoBack: boolean; canGoForward: boolean };
export type BrowserPageEventType =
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

/**
 * #7274 页签里网页那一块此刻的样子:`shown` 露在屏上;`occluded` 页签在屏上、但咕咕自己的浮层(菜单、弹窗、
 * 起始页…)压在它上面 —— 网页画在界面之上,这时得让开、换成一张截图;`background` 不在屏上(后台页签、别的会话)。
 */
export type BrowserPageMode = 'shown' | 'occluded' | 'background';

export const browserLinkCopiedChannel = defineEvent<{
  kind: 'image' | 'link' | 'url';
  url: string;
}>('browser:link-copied');

/** A download from a web tab did not reach the place the person chose. */
export const browserDownloadFailedChannel = defineEvent<{ filename: string }>('browser:download-failed');

/** Space released in the native guest returns the person to annotation mode. */
export const browserAnnotationSpaceChannel = defineEvent<{ browserId: string; pressed: boolean }>('browser:annotation-space');
