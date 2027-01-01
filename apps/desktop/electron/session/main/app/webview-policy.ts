import { app, webContents, type WebContents } from 'electron';
import { watchPersonInput } from '../../../foundation/person-input';
import {
  isBrowserPartition,
  type WebviewAttachParams,
  type WebviewPreferences,
} from '@main/core/browser/webview-security';
import {
  appBridgePreloadCandidates,
  hardenAppDocumentPreferences,
  isAllowedAppNavigation,
  resolveAppBridgePreload,
  stripAppWebviewParams,
  validateAppWebviewAttach,
} from '@main/core/app-pages/webview';
import { configuredAppIds, appIdForSession } from '@main/core/app-pages/partitions';
import { pageStorageAccount } from '@main/core/apps/apps-root';
import { log } from '@main/lib/logger';
import { PAGE_EXIT_COMMANDS } from '@shared/extensions/host-actions';
import { isAppPartition } from '@shared/extensions/partition';
import { browserWebContentsRegistry } from '@main/core/browser/browser-webcontents-registry';

/**
 * Admission control for every <webview> in the app.
 *
 * Registered against the app rather than a window: the policy is about what may
 * be embedded anywhere, and the window it used to hang off
 * (`createMainWindow`) stopped being called when the session page was merged into
 * gugu (#2802) — so the rules had been unenforced ever since. Attaching to the
 * app covers windows created before and after this call, in any order. Refs #2374.
 */

const governed = new WeakSet<WebContents>();

let appListenerInstalled = false;

/**
 * Idempotent so it can be installed at the earliest point that always runs —
 * the host installs it when it loads this module, and boot repeats it. A policy
 * that only existed if an optional boot succeeded would turn deny-by-default
 * into allow-by-default precisely when something had already gone wrong.
 */
export function registerWebviewAttachPolicy(): void {
  for (const contents of webContents.getAllWebContents()) governWebContents(contents);
  if (appListenerInstalled) return;
  appListenerInstalled = true;
  app.on('web-contents-created', (_event, contents) => governWebContents(contents));
}

/**
 * Applies the policy to one embedder. Idempotent: `will-attach-webview` only
 * fires on webContents that actually host a <webview>, so governing every
 * webContents costs nothing on the ones that never will.
 */
export function governWebContents(contents: WebContents): void {
  if (governed.has(contents)) return;
  governed.add(contents);
  // By session, the same way the bridge knows whose document is calling: a page view, a background window or a
  // surface window of an App needs no rule of its own.
  const appId = appIdForSession(contents.session);
  if (appId) guardAppDocument(contents, appId);
  contents.on('will-attach-webview', handleWillAttachWebview);
  contents.on('did-attach-webview', (_event, attached) => handleDidAttachWebview(attached));
}

function handleWillAttachWebview(
  event: { preventDefault(): void },
  webPreferences: WebviewPreferences,
  params: WebviewAttachParams
): void {
  const partition = typeof params.partition === 'string' ? params.partition : '';

  if (isBrowserPartition(partition)) {
    // #7274 浏览器页签的网页由主进程自己建(WebContentsView,browser-page-views.ts),不再是 <webview>。
    // 谁再拿浏览器配置的分区挂 <webview>,一律拒:那份登录只交给主进程建、收紧过的网页。
    event.preventDefault();
    log.warn('Denied webview on a browser partition: browser pages are main-process views now');
    return;
  }

  if (isAppPartition(partition)) {
    const validation = validateAppWebviewAttach(params, configuredAppIds(), pageStorageAccount());
    if (!validation.ok) {
      event.preventDefault();
      log.warn('Denied extension webview attachment', { reason: validation.reason });
      return;
    }
    hardenAppDocumentPreferences(webPreferences);
    stripAppWebviewParams(params);
    // The bridge, and only now: hardening deletes whatever preload the renderer
    // asked for precisely so that *this* line is the one that decides. A preload
    // runs with more authority than the page, so which script that is has to be
    // the main process's choice, not a field in an attach request.
    const bridge = resolveAppBridgePreload(__dirname);
    if (!bridge) {
      // ❌ 不静默降级:少了桥,扩展会以「装上了却什么都不响应」的样子出现,而那是
      // 打包出的错。拒绝并大声报,好过画一个半死的面、让人去查扩展本身。
      event.preventDefault();
      log.error('Refusing extension webview: bridge preload is missing from this build', {
        searched: appBridgePreloadCandidates(__dirname),
      });
      return;
    }
    webPreferences.preload = bridge;
    return;
  }

  // Neither surface claims this partition, so nothing in the app is asking for
  // it. Refusing by default keeps a new embedding path from inheriting the
  // renderer's authority just because nobody wrote a rule for it yet.
  event.preventDefault();
  log.warn('Denied webview attachment for an unrecognised partition', {
    partition: partition || '<none>',
  });
}

/** What any App document may do with its own web contents: stay on its bundle and open no window. */
function guardAppDocument(contents: WebContents, appId: string): void {
  // An extension may render; it may not spawn windows. A new window sits
  // outside the tab the user opened and outside the sandbox they agreed to.
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const stay = (event: { preventDefault(): void }, url: string) => {
    if (isAllowedAppNavigation(url, appId)) return;
    event.preventDefault();
    log.warn('Blocked extension navigation away from its bundle', { extensionId: appId });
    // And the App's author hears it, pointed at gugu.openBrowserTab (统筹 06:52) — not a silence.
    void import('@main/core/app-pages/bindings').then(({ reportBlockedNavigation }) => reportBlockedNavigation(contents.id, url));
  };
  contents.on('will-navigate', stay);
  contents.on('will-redirect', (event, url, _isInPlace, isMainFrame) => {
    if (isMainFrame) stay(event, url);
  });
}

function handleDidAttachWebview(attached: WebContents): void {
  // Routed by session identity, not URL: the session is known the instant a
  // webview attaches, while its URL can still be empty that early.
  const appId = appIdForSession(attached.session);
  if (appId) {
    bindAppPageShortcuts(attached);
    return;
  }
  // 准入那一步只放行扩展的分区;走到这里的不该存在 —— 关掉,❌ 留一个没人收紧过的客体。
  attached.close();
  log.warn('Closed a webview outside every known surface');
}

/** The host's shortcuts that work from inside an App page. */
export function bindAppPageShortcuts(attached: WebContents): void {
  watchPersonInput(attached);
  browserWebContentsRegistry.bindAppShortcuts(attached, (command) => {
    const exit = PAGE_EXIT_COMMANDS.find((id) => id === command);
    if (exit) {
      void import('@main/core/app-pages/bindings')
        .then(({ forwardPageExit }) => forwardPageExit(attached.id, exit))
        .catch((error: unknown) => log.warn('Leaving an App page failed', { error: String(error) }));
      return true;
    }
    if (command !== 'app.navigateBack' && command !== 'app.navigateForward') return false;
    void import('@main/core/app-pages/bindings')
      .then(({ forwardSurfaceNavigation }) => forwardSurfaceNavigation(attached.id, command === 'app.navigateBack' ? -1 : 1))
      .catch((error: unknown) => log.warn('App tab navigation failed', { error: String(error) }));
    return true;
  });
}
