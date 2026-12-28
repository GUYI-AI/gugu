import { BrowserWindow, WebContentsView, session, type BrowserWindowConstructorOptions, type Size, type WebContents } from 'electron';
import { getMainWindow } from '@main/app/window';
import { events } from '@main/lib/events';
import { log } from '@main/lib/logger';
import { AGENT_BADGE_WINDOW_NAME_PREFIX, AUX_WINDOW_NAME_PREFIX, agentBadgeOfFrame } from '@shared/aux-window';
import { BROWSER_TAB_URL_OPTIONS, normalizeBrowserUrl, normalizeBrowserZoomFactor } from '@shared/browser';
import { BROWSER_PAGE_MEASURE_SCRIPT, parseBrowserPageLayout, type BrowserPageLayout } from '@shared/browser-page-layout';
import {
  browserPageEventChannel,
  type BrowserPageEventType,
  type BrowserPageMode,
  type BrowserPageState,
} from '@shared/events/browserEvents';
import { BROWSER_PINCH_MAX_LEVEL } from '@shared/preview/pinch-zoom';
import { hardenWebPreferences } from '../../../../foundation/devtools-lock';
import { PAGE_FULLSCREEN_PREFERENCES } from '../../../../foundation/page-fullscreen';
import {
  openWindowLayer,
  raiseWindowLayers,
  serveWindowLayers,
  WINDOW_LAYER_RANK,
  windowLayerOptions,
  type WindowLayerContent,
} from '../../../../foundation/window-layers';
import { wirePageDialogs, type PageDialogs } from './browser-page-dialogs';
import { watchLeaving } from './page-leaving';
import { BrowserPageRuntime } from './browser-page-runtime';
import { browserWebContentsRegistry } from './browser-webcontents-registry';
import { isPreviewPageUrl } from '@shared/preview/preview-url';
import { validateBrowserPageMount } from './webview-security';
import { nativePagePresentation } from './page-presentation';
import type { SessionAppPagePresentation } from '@shared/extensions/session-app-page-protocol';

/**
 * #7274 会话页浏览器页签里的网页:主进程持有的 `WebContentsView`,盖在咕咕窗口里页签那一块上。
 *
 * ## 为什么不是 `<webview>`
 *
 * `<webview>` 是嵌在咕咕页面里的内层 WebContents,和咕咕界面共用一棵焦点树。Chromium 收到任何一下按下
 * (真鼠标、CDP 合成、`sendInputEvent`,一视同仁)都会 `FocusOwningWebContents` 把这棵树的焦点挪进网页,
 * 咕咕界面随之失焦 —— 人在聊天框里正拼着的中文被强行结束、成了一串字母,后面打的字落进网页
 * (实测 exp8:四种点法 × 有无 focus emulation,宿主一律 blur + compositionend)。独立的 view 是窗口里另一个
 * 顶层 WebContents,agent 的点击只动它自己那棵树:宿主 0 事件、拼字不断、真键盘的下一个键照旧落在聊天框,
 * 网页那边点击仍是 isTrusted、输入框照常聚焦(exp8 / exp9)。VS Code 的内置浏览器同一个做法。
 *
 * ## 代价,与这里怎么接住
 *
 * - **网页画在界面之上**:页签那一块在界面里只是一个空的占位(browser-page-surface.tsx),它量好自己在窗口里的
 *   位置报过来,这里把 view 摆上去。咕咕自己的浮层(菜单、弹窗、起始页…)压到网页上时,页签报 `occluded`:
 *   view 收起、占位换成一张网页截图,浮层照常盖在上面。
 * - **Agent 操作网页的小条**(谁在操作、请它暂停 / 继续)是窗口里的一层(window-layers.ts),只有小条那么大,
 *   摆在网页底部正中;页签在 Agent 借着这张网页时才开它。运行控制属于 Agent 会话。
 * - **后台页仍归原宿主**:view 隐藏,不迁移到额外窗口。视口初始化与截图所需的出帧由
 *   browser-page-runtime.ts 管理;显示位置、会话控制权和渲染需求分别维护。
 * - **导航不抢焦点**:`focusOnNavigation: false`,网页换页时不把焦点拉过去(electron#42578 / #49425)。
 *
 * ⚠️ 网页销毁后不再碰它:对已销毁的 webContents 调方法会让整个 app 崩溃(t3code#9067)。
 */

type Rect = { x: number; y: number; width: number; height: number };

/** The bar layer at the bottom of a page, recorded with the window it was opened in. */
type AgentBadge = { view: WebContentsView; contents: WebContents; host: BrowserWindow; size: Size | null };

type BrowserPage = {
  browserId: string;
  partition: string;
  view: WebContentsView;
  webContents: WebContents;
  runtime: BrowserPageRuntime;
  /** 占位所在那扇窗的名字:主窗是空串,单独成窗的那几扇是 `gugu-aux:<id>`。 */
  windowName: string;
  /** 页签量来的位置(那扇窗内容区的 DIP)。 */
  rect: Rect | null;
  mode: BrowserPageMode;
  fullscreen: boolean;
  ready: boolean;
  releaseTimer: ReturnType<typeof setTimeout> | null;
  releaseExpired: boolean;
  dialogs: PageDialogs | null;
  /** The Agent bar layers over this page (at most one per window). */
  badges: AgentBadge[];
  /** An App's host-authorized presentation lease: the place it last showed the page at, and whether it shows it now. */
  presentation?: { host: BrowserWindow; rect: Rect | null; visible: boolean };
  presentationListeners: Set<() => void>;
};

/** 占位卸下(页签挪去别的窗、分栏重排)后,网页留这么久等它在新位置挂回来 —— 挪动 ❌ 重新载入网页。 */
const RELEASE_GRACE_MS = 5_000;

const pages = new Map<string, BrowserPage>();
const hostsWired = new WeakSet<BrowserWindow>();

/**
 * @@@opened-page-tab - pages a browser tab opened (window.open, target=_blank), waiting for their new tab to mount
 * them. The view wraps the WebContents Chromium created in the opener's browsing context, so the opener link survives.
 * One the renderer never mounts (its tab could not open) is closed after the grace period.
 */
type OpenedPage = { view: WebContentsView; domReady: boolean; timer: ReturnType<typeof setTimeout> };
const openedPages = new Map<string, OpenedPage>();
const OPENED_PAGE_GRACE_MS = 10_000;

browserWebContentsRegistry.setOpenedPageKeeper((browserId, options: BrowserWindowConstructorOptions) => {
  // Electron hands the new WebContents in `options` (createWindow must use them): adopt it, never build another.
  const view = new WebContentsView(options as ConstructorParameters<typeof WebContentsView>[0]);
  view.setBackgroundColor('#ffffff');
  const opened: OpenedPage = {
    view,
    domReady: false,
    timer: setTimeout(() => {
      if (openedPages.get(browserId) !== opened) return;
      openedPages.delete(browserId);
      log.warn('an opened page was never mounted in a tab; closing it', { browserId });
      if (!view.webContents.isDestroyed()) view.webContents.close();
    }, OPENED_PAGE_GRACE_MS),
  };
  view.webContents.once('dom-ready', () => { opened.domReady = true; });
  openedPages.set(browserId, opened);
  return view.webContents;
});

function emitPageEvent(page: BrowserPage, type: BrowserPageEventType, detail: Record<string, unknown> = {}): void {
  if (page.webContents.isDestroyed() || page.runtime.initializing) return;
  events.emit(browserPageEventChannel, { browserId: page.browserId, type, detail, state: pageState(page.webContents) });
}

function pageState(webContents: WebContents): BrowserPageState {
  return {
    url: webContents.getURL(),
    title: webContents.getTitle(),
    canGoBack: webContents.navigationHistory.canGoBack(),
    canGoForward: webContents.navigationHistory.canGoForward(),
  };
}

export function resolveBrowserHostWindow(windowName: string): BrowserWindow | null {
  if (!windowName.startsWith(AUX_WINDOW_NAME_PREFIX)) return getMainWindow();
  return (
    BrowserWindow.getAllWindows().find((window) => !window.isDestroyed() && window.webContents.mainFrame.name === windowName) ??
    null
  );
}

function wireHost(host: BrowserWindow): void {
  if (hostsWired.has(host)) return;
  hostsWired.add(host);
  const reposition = () => {
    for (const page of pages.values()) {
      if (page.runtime.host !== host) continue;
      page.dialogs?.pageShown();
      notifyPresentation(page);
    }
  };
  host.on('move', reposition);
  host.on('resize', reposition);
  host.on('show', reposition);
  host.on('hide', reposition);
  host.on('minimize', reposition);
  host.on('restore', reposition);
  // 窗关了(单独成窗的那扇被关掉):上面的网页先放手、留一会儿 —— 页签挪回别的窗会接着用;没人要就关掉。
  host.on('closed', () => {
    for (const page of [...pages.values()]) {
      if (page.runtime.host !== host) continue;
      page.runtime.moveTo(null);
      notifyPresentation(page);
      page.dialogs?.hostChanged();
      releaseBrowserPage(page.browserId);
    }
  });
  // 界面整页重载 / 换页:画在上面的那些网页没了主人 —— 一并关掉,❌ 留一块没人管的网页盖在新界面上。
  host.webContents.on('did-start-navigation', (event) => {
    if (!event.isMainFrame || event.isSameDocument) return;
    for (const page of [...pages.values()]) if (page.runtime.host === host) destroyBrowserPage(page.browserId);
  });
}

function contentRect(host: BrowserWindow): Rect {
  const [width, height] = host.getContentSize();
  return { x: 0, y: 0, width, height };
}

const hasSize = (rect: Rect | null): rect is Rect => !!rect && rect.width > 0 && rect.height > 0;

/**
 * The App that draws the page now: the one that has it mounted, unless that App is off screen and the page's own tab is
 * asking for it. A page has one view, so whichever of the two is on screen draws it; with neither on screen it stays
 * with the App, at the size the App last showed it at.
 */
function drawingApp(page: BrowserPage) {
  const app = page.presentation;
  return app && (app.visible || page.mode === 'background') ? app : null;
}

function pageIsShown(page: BrowserPage): boolean {
  const app = drawingApp(page);
  if (app) return app.visible;
  return page.fullscreen || (page.mode === 'shown' && hasSize(page.rect));
}

/** 谁画这张网页,view 就在谁的窗上、按谁给的那一块摆(drawingApp)。 */
function applyLayout(page: BrowserPage): void {
  if (page.webContents.isDestroyed()) return;
  const app = drawingApp(page);
  const wanted = app ? app.host : resolveBrowserHostWindow(page.windowName);
  const host = wanted && !wanted.isDestroyed() ? wanted : null;
  const moved = page.runtime.host !== host;
  if (moved) {
    page.runtime.moveTo(host);
    if (host) {
      wireHost(host);
      raiseWindowLayers(host);
    }
    // 换了窗:旧窗里的那几层收着(placeAgentBadges),由旧窗那边的页签按名字关;新窗那边页签会在新窗里开 ——
    // ❌ 这里关:挪窗时两边的布局请求会来回交错几下,关了就把新窗刚开的也关了。
  }
  if (host) {
    if (app) page.runtime.layout(app.rect, app.visible);
    // 先定大小再挂上去:挂上的那一帧就在新位置。
    else page.runtime.layout(page.fullscreen ? contentRect(host) : hasSize(page.rect) ? page.rect : null, pageIsShown(page));
    placeAgentBadges(page);
    page.dialogs?.pageShown();
    notifyPresentation(page);
  }
  if (moved) page.dialogs?.hostChanged();
}

/** 人此刻看得见这张网页:挂在窗口上、那扇窗露着。 */
function onScreen(page: BrowserPage): boolean {
  const host = page.runtime.host;
  return pageIsShown(page) && !!host && !host.isDestroyed() && host.isVisible() && !host.isMinimized();
}

type MountBrowserPageResult =
  | { success: true; reused: boolean; ready: boolean; state: BrowserPageState }
  | { success: false; error: string };

/**
 * 页签的占位挂上了:还没有这张网页就建一张并载入 `url`;已经有(页签挪了位置、换了窗)就接着用,❌ 重新载入。
 */
export function mountBrowserPage(args: {
  browserId: string;
  partition: string;
  url: string;
  windowName: string;
}): MountBrowserPageResult {
  const validation = validateBrowserPageMount(
    { partition: args.partition, src: args.url },
    browserWebContentsRegistry.registeredPartitions
  );
  if (!validation.ok) return { success: false, error: validation.reason };
  if (!browserWebContentsRegistry.isRegistered(args.browserId, args.partition)) {
    return { success: false, error: 'unregistered-browser' };
  }

  let page = pages.get(args.browserId);
  if (page && (page.partition !== args.partition || page.webContents.isDestroyed())) {
    destroyBrowserPage(args.browserId);
    page = undefined;
  }
  if (page) {
    if (page.releaseTimer) clearTimeout(page.releaseTimer);
    page.releaseTimer = null;
    page.releaseExpired = false;
    moveToHost(page, args.windowName);
    return { success: true, reused: true, ready: page.ready, state: pageState(page.webContents) };
  }

  const opened = openedPages.get(args.browserId);
  if (opened) {
    openedPages.delete(args.browserId);
    clearTimeout(opened.timer);
    const contents = opened.view.webContents;
    if (contents.isDestroyed()) return { success: false, error: 'the opened page was closed' };
    // The page lives in its opener's partition; the tab must have registered that same one.
    if (contents.session !== session.fromPartition(args.partition)) {
      contents.close();
      return { success: false, error: 'opened-page-partition-mismatch' };
    }
    page = createBrowserPage(args, opened.view);
    installBrowserPage(page);
    adoptOpenedPage(page, validation.url, opened);
    return { success: true, reused: false, ready: false, state: pageState(page.webContents) };
  }

  page = createBrowserPage(args);
  installBrowserPage(page);
  navigatePage(page, validation.url);
  return { success: true, reused: false, ready: false, state: pageState(page.webContents) };
}

/** An opened page is already loading its own address: bring its runtime up without loading it again. */
function adoptOpenedPage(page: BrowserPage, url: string, opened: OpenedPage): void {
  page.runtime.adopt(url).then(() => {
    if (pages.get(page.browserId) !== page || page.webContents.isDestroyed()) return;
    // dom-ready may have come while the runtime was still starting (those events are not reported): report it now.
    if ((opened.domReady || !page.webContents.isLoading()) && !page.ready) {
      page.ready = true;
      emitPageEvent(page, 'dom-ready');
    }
    if (!page.webContents.isLoading()) emitPageEvent(page, 'did-stop-loading');
  }, (error: unknown) => navigationFailed(page, url, error));
}

function createBrowserPage(args: { browserId: string; partition: string; windowName: string }, adopted?: WebContentsView): BrowserPage {
  const view = adopted ?? new WebContentsView({
    // 锁定态(生产包)下 DevTools 一并关掉,同咕咕别的窗口(devtools-lock.ts)。
    webPreferences: hardenWebPreferences({
      partition: args.partition,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      // 网页换页时 ❌ 把焦点拉过去(人可能正在聊天框里打字)。
      focusOnNavigation: false,
      ...PAGE_FULLSCREEN_PREFERENCES,
    }),
  });
  view.setBackgroundColor('#ffffff');
  const webContents = view.webContents;
  const runtime = new BrowserPageRuntime(view, () => {
    const current = pages.get(args.browserId);
    if (current?.runtime === runtime && current.releaseExpired) destroyBrowserPage(args.browserId);
  });
  const page: BrowserPage = {
    browserId: args.browserId,
    partition: args.partition,
    view,
    webContents,
    runtime,
    windowName: args.windowName,
    rect: null,
    mode: 'background',
    fullscreen: false,
    ready: false,
    releaseTimer: null,
    releaseExpired: false,
    presentationListeners: new Set(),
    badges: [],
    dialogs: null,
  };
  return page;
}

function installBrowserPage(page: BrowserPage): void {
  browserWebContentsRegistry.adoptPageWebContents(page.browserId, page.webContents, {
    window: () => (page.runtime.host && !page.runtime.host.isDestroyed() ? page.runtime.host : null),
    // Where the view is drawn now (its tab, full screen, or inside an App), not where its tab last asked for it.
    origin: () => { const { x, y } = page.runtime.view.getBounds(); return { x, y }; },
    drawnInApp: () => drawingApp(page) !== null,
  });
  // A synchronous host callback during adoption can revoke/retire this very candidate.
  if (page.webContents.isDestroyed()) throw new Error('the browser tab was closed');
  pages.set(page.browserId, page);
  wirePage(page);
  moveToHost(page, page.windowName);
}

function moveToHost(page: BrowserPage, windowName: string): void {
  page.windowName = windowName;
  applyLayout(page);
}

/** An agent's page comes back for it without mounting its whole session UI or moving a live page to another window. */
export function ensureAgentBrowserPage(args: { browserId: string; partition: string; url: string }): MountBrowserPageResult {
  const page = livePage(args.browserId);
  if (page && page.partition === args.partition) {
    if (page.releaseTimer) clearTimeout(page.releaseTimer);
    page.releaseTimer = null;
    page.releaseExpired = false;
    return { success: true, reused: true, ready: page.ready, state: pageState(page.webContents) };
  }
  const mounted = mountBrowserPage({ ...args, windowName: '' });
  const restored = livePage(args.browserId);
  // An unmounted session has no surface to report its bounds. Give the hidden page a real viewport;
  // the actual pane reports its own geometry when the person opens the session again.
  if (mounted.success && restored?.runtime.host && !restored.rect) {
    restored.rect = contentRect(restored.runtime.host);
    applyLayout(restored);
  }
  return mounted;
}

function wirePage(page: BrowserPage): void {
  const { webContents } = page;
  page.dialogs = wirePageDialogs(webContents, {
    onScreen: () => onScreen(page),
    host: () => (page.runtime.host && !page.runtime.host.isDestroyed() ? page.runtime.host : null),
  });
  webContents.on('dom-ready', () => {
    watchLeaving(webContents).catch((error: unknown) => {
      log.warn('could not watch how a browser page is left', { browserId: page.browserId, error: String(error) });
    });
    notifyPresentation(page);
    if (page.runtime.initializing) return;
    page.ready = true;
    // 网页照 Chrome 那样能双指捏合放大(#6456)。Electron 默认关着;只开这一张网页的。每次 dom-ready 都设:换页可能换渲染进程。
    webContents.setVisualZoomLevelLimits(1, BROWSER_PINCH_MAX_LEVEL).catch((error: unknown) => {
      log.warn('could not enable pinch zoom on a browser page', { browserId: page.browserId, error: String(error) });
    });
    emitPageEvent(page, 'dom-ready');
  });
  webContents.on('did-start-loading', () => emitPageEvent(page, 'did-start-loading'));
  webContents.on('did-stop-loading', () => emitPageEvent(page, 'did-stop-loading'));
  webContents.on('did-navigate', (_event, url) => emitPageEvent(page, 'did-navigate', { url }));
  webContents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
    if (isMainFrame) emitPageEvent(page, 'did-navigate-in-page', { url });
  });
  webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    // 只认整页:页里某个子框架(广告、埋点)没载上,❌ 把整页换成「打不开」。
    if (isMainFrame) emitPageEvent(page, 'did-fail-load', { errorCode, errorDescription, validatedURL });
  });
  // The page's renderer died under it: the tab shows that it crashed, and reloading opens the page again.
  webContents.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit') return;
    emitPageEvent(page, 'did-fail-load', { errorCode: -2, errorDescription: 'ERR_PAGE_CRASHED', validatedURL: webContents.getURL() });
  });
  webContents.on('console-message', (event) => {
    const params = event as unknown as { level: string; message: string; lineNumber: number; sourceId: string };
    emitPageEvent(page, 'console-message', {
      level: CONSOLE_LEVELS[params.level] ?? 1,
      message: params.message,
      line: params.lineNumber,
      sourceId: params.sourceId,
    });
  });
  webContents.on('page-title-updated', (_event, title) => emitPageEvent(page, 'page-title-updated', { title }));
  webContents.on('page-favicon-updated', (_event, favicons) => emitPageEvent(page, 'page-favicon-updated', { favicons }));
  webContents.on('focus', () => emitPageEvent(page, 'focus'));
  webContents.on('blur', () => emitPageEvent(page, 'blur'));
  // The page's own input (keys, wheel, pointer) has stopped a moment: the picture kept of it is taken again
  // (browser-page-surface).
  let idle: ReturnType<typeof setTimeout> | undefined;
  webContents.on('input-event', () => {
    clearTimeout(idle);
    idle = setTimeout(() => emitPageEvent(page, 'input-idle'), 300);
  });
  webContents.on('zoom-changed', () => notifyPresentation(page));
  // 网页要全屏(视频):view 铺满整个窗口内容区,退出时回到页签那一块。
  webContents.on('enter-html-full-screen', () => {
    page.fullscreen = true;
    applyLayout(page);
    // 叠到最上面:分栏时别的网页 view 不能压着它(再挂一次就到最上层)。
    if (page.runtime.host && !page.runtime.host.isDestroyed()) {
      page.runtime.raise();
      raiseWindowLayers(page.runtime.host);
    }
  });
  webContents.on('leave-html-full-screen', () => {
    page.fullscreen = false;
    applyLayout(page);
  });
  // Still in `pages` when it goes = nobody here closed it: the page closed itself (window.close()).
  webContents.once('destroyed', () => {
    if (pages.get(page.browserId) === page) {
      events.emit(browserPageEventChannel, {
        browserId: page.browserId, type: 'closed', detail: {}, state: { url: '', title: '', canGoBack: false, canGoForward: false },
      });
      notifyPresentation(page);
      page.presentationListeners.clear();
      pages.delete(page.browserId);
      if (page.releaseTimer) clearTimeout(page.releaseTimer);
      closeAgentBadges(page);
    }
  });
}

/** Chromium 的日志级别 → 原先 `<webview>` 的 console-message 用的数字(0 verbose … 3 error)。 */
const CONSOLE_LEVELS: Record<string, number> = { debug: 0, info: 1, warning: 2, error: 3 };

/**
 * 页签量到的位置与样子。`rect` 是占位在那扇窗视口里的 CSS 像素,这里乘上界面自己的缩放换成窗口内容区的 DIP。
 */
export function layoutBrowserPage(args: {
  browserId: string;
  windowName: string;
  rect: Rect | null;
  mode: BrowserPageMode;
}): boolean {
  const page = pages.get(args.browserId);
  if (!page || page.webContents.isDestroyed()) return false;
  if (args.windowName !== page.windowName) moveToHost(page, args.windowName);
  const host = resolveBrowserHostWindow(args.windowName);
  const zoom = host && !host.isDestroyed() ? host.webContents.getZoomFactor() : 1;
  page.rect = args.rect ? toDip(args.rect, zoom) : null;
  page.mode = args.mode;
  applyLayout(page);
  return true;
}

/** Main supplies the actual App embedder. Apps never choose native windows or browser partitions. */
export function leaseBrowserPagePresentation(browserId: string, host: BrowserWindow) {
  const page = pages.get(browserId);
  if (!page || page.webContents.isDestroyed() || host.isDestroyed()) throw new Error('The task page cannot be mounted');
  if (page.presentation) throw new Error('The task page is already mounted by an App');
  const presentation = { host, rect: null as Rect | null, visible: false };
  page.presentation = presentation; wireHost(host);
  let closed = false;
  return {
    layout(rect: Rect | null) {
      if (closed || page.presentation !== presentation || page.webContents.isDestroyed() || host.isDestroyed()) throw new Error('The task page mount closed');
      const next = rect ? toDip(rect, host.webContents.getZoomFactor()) : null;
      // An App off screen keeps the place it last gave: the page goes back there, at that size, once its tab is left.
      presentation.visible = hasSize(next);
      if (presentation.visible) presentation.rect = next;
      applyLayout(page);
    },
    close() {
      if (closed) return; closed = true;
      if (page.presentation !== presentation) return;
      delete page.presentation;
      applyLayout(page);
    },
  };
}

export function toDip(rect: Rect, zoom: number): Rect {
  const x = Math.round(rect.x * zoom);
  const y = Math.round(rect.y * zoom);
  return {
    x,
    y,
    width: Math.max(0, Math.round((rect.x + rect.width) * zoom) - x),
    height: Math.max(0, Math.round((rect.y + rect.height) * zoom) - y),
  };
}

/** 占位卸下了:网页在所属宿主隐藏,等新占位接回;无人接回则释放。 */
export function releaseBrowserPage(browserId: string): void {
  const page = pages.get(browserId);
  if (!page) return;
  page.mode = 'background';
  applyLayout(page);
  if (page.releaseTimer) clearTimeout(page.releaseTimer);
  page.releaseTimer = setTimeout(() => {
    page.releaseTimer = null;
    page.releaseExpired = true;
    if (!page.runtime.inUse) destroyBrowserPage(browserId);
  }, RELEASE_GRACE_MS);
}

/** 页签关了(会话关了、页签被关):网页当场关掉。 */
export function destroyBrowserPage(browserId: string): void {
  const page = pages.get(browserId);
  if (!page) return;
  pages.delete(browserId);
  notifyPresentation(page); page.presentationListeners.clear();
  if (page.releaseTimer) clearTimeout(page.releaseTimer);
  closeAgentBadges(page);
  page.runtime.close();
}

function livePage(browserId: string): BrowserPage | null {
  const page = pages.get(browserId);
  if (!page || page.webContents.isDestroyed()) return null;
  return page.webContents.isDestroyed() ? null : page;
}

export function navigateBrowserPage(browserId: string, url: string): boolean {
  const page = livePage(browserId);
  if (!page) return false;
  if (!isPreviewPageUrl(url) && !normalizeBrowserUrl(url, BROWSER_TAB_URL_OPTIONS).ok) return false;
  navigatePage(page, url);
  return true;
}

function navigationFailed(page: BrowserPage, url: string, error: unknown): void {
  // Network navigation failures already emit did-fail-load. Startup failures have no destination renderer yet.
  if (!page.runtime.failed || page.webContents.isDestroyed()) return;
  log.warn('could not initialize a browser page', { browserId: page.browserId, error: String(error) });
  emitPageEvent(page, 'did-fail-load', { errorCode: -2, errorDescription: 'ERR_FAILED', validatedURL: url, isMainFrame: true });
}

function navigatePage(page: BrowserPage, url: string): void {
  void page.runtime.navigate(url).catch((error: unknown) => navigationFailed(page, url, error));
}

export type BrowserPageCommand = 'goBack' | 'goForward' | 'reload' | 'reloadIgnoringCache' | 'stop' | 'focus';

export function runBrowserPageCommand(browserId: string, command: BrowserPageCommand): boolean {
  const page = livePage(browserId);
  if (!page) return false;
  const { webContents } = page;
  switch (command) {
    case 'goBack':
      page.runtime.goBack();
      return true;
    case 'goForward':
      page.runtime.goForward();
      return true;
    case 'reload':
      void page.runtime.reload().catch((error: unknown) => navigationFailed(page, page.runtime.requestedUrl, error));
      return true;
    case 'reloadIgnoringCache':
      void page.runtime.reload(true).catch((error: unknown) => navigationFailed(page, page.runtime.requestedUrl, error));
      return true;
    case 'stop':
      page.runtime.stop();
      return true;
    case 'focus': {
      const host = page.runtime.host;
      // Hand focus to the page only inside the already focused window. On macOS,
      // webContents.focus() can activate the app while a tab is opened in the background.
      if (host && !host.isDestroyed() && host.isFocused()) webContents.focus();
      return true;
    }
  }
}

export function setBrowserPageZoom(browserId: string, factor: number): boolean {
  const page = livePage(browserId);
  if (!page) return false;
  page.webContents.setZoomFactor(normalizeBrowserZoomFactor(factor));
  notifyPresentation(page);
  return true;
}

/** A host-only lookup captured by a task lease; the App never supplies a native contents/window ID. */
export function browserPagePresentation(browserId: string): SessionAppPagePresentation | null {
  const page = livePage(browserId);
  try { return page && pageIsShown(page) ? nativePagePresentation(page.view, page.runtime.host) : null; }
  catch (error) { log.warn('Could not measure page presentation', { error: String(error) }); return null; }
}

function notifyPresentation(page: BrowserPage): void {
  for (const listener of page.presentationListeners) {
    try { listener(); } catch (error) { log.warn('Could not report page presentation', { error: String(error) }); }
  }
}

export function onBrowserPagePresentation(browserId: string, listener: (value: SessionAppPagePresentation | null) => void): () => void {
  const page = livePage(browserId);
  if (!page) throw new Error('The task page was closed');
  const changed = () => listener(browserPagePresentation(browserId));
  page.presentationListeners.add(changed);
  try { changed(); } catch (error) { page.presentationListeners.delete(changed); throw error; }
  return () => { page.presentationListeners.delete(changed); };
}

export async function measureBrowserPage(browserId: string): Promise<BrowserPageLayout | null> {
  const page = livePage(browserId);
  if (!page) return null;
  try {
    return parseBrowserPageLayout(await page.webContents.executeJavaScript(BROWSER_PAGE_MEASURE_SCRIPT));
  } catch {
    // 网页可能正被导航走 / 崩了。量不到就不缩(这条兜底本来就是「能改善就改善」)。
    return null;
  }
}

/** 网页此刻的样子(JPEG data URL):页签被浮层盖住时,占位上换成这张。 */
export async function snapshotBrowserPage(browserId: string): Promise<string | null> {
  const page = livePage(browserId);
  // 从没摆好过的网页(视口 0×0)截不出图,Chromium 会一直等。应用画着的时候是应用那一块的大小,不是页签的图。
  if (!page || drawingApp(page) || !page.runtime.host || !page.rect) return null;
  try {
    const { width, height } = page.runtime.view.getBounds();
    const shaped = (image: { isEmpty(): boolean; getAspectRatio(): number }) =>
      !image.isEmpty() && Math.abs(image.getAspectRatio() - width / height) <= 0.02;
    let image = await page.runtime.snapshot();
    // a view just resized can hand back its last frame, at the old shape: the one after it is this page
    if (!shaped(image)) image = await page.runtime.snapshot();
    if (page.webContents.isDestroyed() || !shaped(image)) return null;
    return `data:image/jpeg;base64,${image.toJPEG(85).toString('base64')}`;
  } catch {
    return null;
  }
}

/**
 * 要当面问人一句(如选哪把通行密钥)时,这一页此刻挂在哪扇人看得见的窗上:挂在窗上、那扇窗露着且没最小化才算。
 * 隐藏着、窗收进托盘或最小化 ⇒ null —— 调用方据此不问,❌ 为了问一句把窗抢到前面(会打断人在别处打字)。
 * 不是内置浏览器的网页(没登记在这里)⇒ undefined,由调用方自己认;❌ 和 null 混成一个值 —— 隐藏着的网页
 * 再去按「谁拥有它」找窗,就会把对话框挂到一扇看不见这页的窗上。
 */
export function visibleHostOfPage(contents: WebContents): BrowserWindow | null | undefined {
  for (const page of pages.values()) {
    if (page.webContents !== contents) continue;
    const host = onScreen(page) ? page.runtime.host : null;
    return host && !host.isDestroyed() && host.isVisible() && !host.isMinimized() ? host : null;
  }
  return undefined;
}

/**
 * 界面要把焦点拿回自己身上(人在网页里时按了 ⌘K、点了界面的「聚焦地址栏」…):界面 JS 的 `focus()` 只在
 * 它自己那棵树里挪,网页这个独立 view 拿着窗口焦点时挪不动 —— 先把窗口焦点交回界面那一层。
 */
export function focusBrowserHost(windowName: string): boolean {
  const host = resolveBrowserHostWindow(windowName);
  if (!host || host.isDestroyed()) return false;
  host.webContents.focus();
  return true;
}

// ---------------------------------------------------------------------------------------------
// The Agent bar: a layer of the window over the page (window-layers.ts), opened by the page's tab with window.open and
// drawn by the window's UI in the same renderer. Here main only places and shows it.

/** Gap between the bar and the page's bottom edge (the bar's layer keeps a transparent margin for its shadow). */
const BADGE_BOTTOM_GAP = 4;

/** Open bar layers by their window.open name (unique per open): the tab closes the one it no longer wants by name. */
const agentBadgesByName = new Map<string, WebContentsView>();

serveWindowLayers(AGENT_BADGE_WINDOW_NAME_PREFIX, {
  accepts: (frameName) => agentBadgeOfFrame(frameName) !== null,
  options: () => windowLayerOptions({ enablePreferredSizeMode: true }),
  open: openAgentBadge,
});

function openAgentBadge(host: BrowserWindow, frameName: string, content: WindowLayerContent): void {
  const { webContents } = content;
  const target = agentBadgeOfFrame(frameName);
  const page = target ? livePage(target.browserId) : null;
  const view = openWindowLayer(host, content, WINDOW_LAYER_RANK.agentBadge);
  agentBadgesByName.set(frameName, view);
  webContents.once('destroyed', () => {
    if (agentBadgesByName.get(frameName) === view) agentBadgesByName.delete(frameName);
  });
  // No such page: close it (the tab opens the bar only once its page exists).
  if (!page) {
    setImmediate(() => { if (!webContents.isDestroyed()) webContents.close(); });
    return;
  }
  const badge: AgentBadge = { view, contents: webContents, host, size: null };
  // One bar per window: a reopened bar replaces the previous one (the tab's request to close it may arrive later).
  for (const previous of page.badges.filter((entry) => entry.host === host)) {
    removeAgentBadge(page, previous);
    if (!previous.contents.isDestroyed()) previous.contents.close();
  }
  page.badges.push(badge);
  webContents.on('preferred-size-changed', (_event, preferred) => {
    const sized = Number.isFinite(preferred.width) && Number.isFinite(preferred.height) && preferred.width > 0 && preferred.height > 0;
    badge.size = sized ? { width: Math.ceil(preferred.width), height: Math.ceil(preferred.height) } : null;
    placeAgentBadges(page);
  });
  webContents.once('destroyed', () => removeAgentBadge(page, badge));
  placeAgentBadges(page);
}

function removeAgentBadge(page: BrowserPage, badge: AgentBadge): void {
  const at = page.badges.indexOf(badge);
  if (at !== -1) page.badges.splice(at, 1);
}

/** The bar shows only while the page shows in the window that opened it (on its tab, not full screen), bottom centre. */
function placeAgentBadges(page: BrowserPage): void {
  const rect = page.rect;
  const shown = !drawingApp(page) && page.runtime.host !== null && page.mode === 'shown' && !page.fullscreen && hasSize(rect);
  for (const badge of page.badges) {
    if (badge.contents.isDestroyed()) continue;
    const here = shown && badge.host === page.runtime.host;
    const size = badge.size;
    if (here && rect && size) {
      badge.view.setBounds({
        x: rect.x + Math.round((rect.width - size.width) / 2),
        y: rect.y + rect.height - size.height - BADGE_BOTTOM_GAP,
        ...size,
      });
    }
    badge.view.setVisible(here && !!size);
  }
}

function closeAgentBadges(page: BrowserPage): void {
  for (const badge of page.badges.splice(0)) if (!badge.contents.isDestroyed()) badge.contents.close();
}

/**
 * The tab no longer wants these bar layers (the Agent let the page go, the tab left the screen or moved): close them by
 * name. The UI never calls window.close on a layer: that closes the whole Gugu window (window-layers.ts).
 */
export function closeAgentBadgeLayers(frameNames: readonly string[]): void {
  for (const frameName of frameNames) {
    const view = agentBadgesByName.get(frameName);
    if (view && !view.webContents.isDestroyed()) view.webContents.close();
  }
}
