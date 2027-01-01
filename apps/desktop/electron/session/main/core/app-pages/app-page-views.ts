import { WebContentsView, type WebContents } from 'electron';
import { appPageEventChannel, APP_PAGE_MESSAGES, type AppPageEvent } from '@shared/events/appPageEvents';
import { APP_PAGE_VIEW_ARGUMENT } from '@shared/extensions/bridge-protocol';
import type { BrowserPageMode } from '@shared/events/browserEvents';
import { isAppPartition } from '@shared/extensions/partition';
import { events } from '@main/lib/events';
import { log } from '@main/lib/logger';
import { pageStorageAccount } from '@main/core/apps/apps-root';
import { PlacedPage, type Rect } from '@main/core/browser/placed-page';
import type { WebviewPreferences } from '@main/core/browser/webview-security';
import { hardenWebPreferences } from '../../../../foundation/devtools-lock';
import { bindAppPageShortcuts } from '../../app/webview-policy';
import { setViewPageHosts } from '../../../../foundation/view-page-host';
import { configuredAppIds } from './partitions';
import { hardenAppDocumentPreferences, resolveAppBridgePreload, validateAppWebviewAttach } from './webview';

/**
 * @@@app-page-view - An App's tab page is a `WebContentsView` the main process holds, placed where its placeholder in a
 * Gugu window says (placed-page.ts), as a web tab's page is. ❌ a `<webview>`: that one is part of the window's own focus
 * tree (browser-page-views.ts).
 */
type AppPageView = { placed: PlacedPage; painted: boolean; ground?: string };

const pages = new Map<string, AppPageView>();

export function mountAppPage(args: { pageId: string; partition: string; url: string; windowName: string; rect: Rect }): number {
  if (pages.has(args.pageId)) throw new Error('This App page is already open');
  if (!isAppPartition(args.partition)) throw new Error('Not an App partition');
  const admitted = validateAppWebviewAttach({ partition: args.partition, src: args.url }, configuredAppIds(), pageStorageAccount());
  if (!admitted.ok) throw new Error(`The App page was refused: ${admitted.reason}`);
  const bridge = resolveAppBridgePreload(__dirname);
  if (!bridge) throw new Error('The App bridge preload is missing from this build');
  const preferences: WebviewPreferences = {};
  hardenAppDocumentPreferences(preferences);
  const view = new WebContentsView({
    webPreferences: hardenWebPreferences({
      ...(preferences as Electron.WebPreferences),
      partition: admitted.partition,
      preload: bridge,
      additionalArguments: [APP_PAGE_VIEW_ARGUMENT],
      focusOnNavigation: false,
    }),
  });
  const contents = view.webContents;
  const page: AppPageView = {
    placed: new PlacedPage(view, args.windowName, { unwanted: () => destroyAppPage(args.pageId) }),
    painted: false,
  };
  // Clear until the document paints: the host's loading mark and background show through. From then on the pane's colour
  // is under the page (`ground`): a document need not paint all of itself (a `body` with a container query gives its
  // background to its own box only), and a clear view showed black there.
  view.setBackgroundColor('#00000000');
  pages.set(args.pageId, page);
  bindAppPageShortcuts(contents);
  // The host's loading mark gives way at the same message (app-view-layer.tsx).
  contents.on('ipc-message', (_event, channel) => {
    if (channel !== 'gugu-page-painted') return;
    page.painted = true;
    ground(page);
  });
  wire(args.pageId, contents);
  page.placed.start();
  // Sized before its scripts run, where its box is.
  page.placed.layout(args.windowName, args.rect, 'background');
  void page.placed.runtime.navigate(admitted.url).catch((error: unknown) => {
    log.warn('An App page could not be loaded', { error: String(error) });
  });
  return contents.id;
}

function ground(page: AppPageView): void {
  if (page.painted && page.ground) page.placed.view.setBackgroundColor(page.ground);
}

function wire(pageId: string, contents: WebContents): void {
  const emit = (type: AppPageEvent['type'], detail: Record<string, unknown> = {}) => events.emit(appPageEventChannel, { pageId, type, detail });
  contents.on('dom-ready', () => emit('dom-ready'));
  contents.on('did-finish-load', () => emit('did-finish-load'));
  contents.on('did-fail-load', (_event, errorCode, errorDescription, _url, isMainFrame) => emit('did-fail-load', { errorCode, errorDescription, isMainFrame }));
  contents.on('render-process-gone', () => emit('render-process-gone'));
  contents.on('ipc-message', (_event, channel) => {
    if ((APP_PAGE_MESSAGES as readonly string[]).includes(channel)) emit('ipc-message', { channel });
  });
  contents.on('focus', () => emit('focus'));
  contents.on('blur', () => emit('blur'));
  let idle: ReturnType<typeof setTimeout> | undefined;
  contents.on('input-event', () => {
    clearTimeout(idle);
    idle = setTimeout(() => emit('input-idle'), 300);
  });
  // Gone without anyone here closing it: the page closed itself.
  contents.once('destroyed', () => {
    clearTimeout(idle);
    if (pages.delete(pageId)) emit('render-process-gone');
  });
}

function live(pageId: string): AppPageView | null {
  const page = pages.get(pageId);
  return page && !page.placed.webContents.isDestroyed() ? page : null;
}

export function layoutAppPage(args: { pageId: string; windowName: string; rect: Rect | null; mode: BrowserPageMode; radius: number; ground: string }): void {
  const page = live(args.pageId);
  if (!page) return;
  page.ground = args.ground;
  ground(page);
  page.placed.layout(args.windowName, args.rect, args.mode);
  const host = page.placed.runtime.host;
  page.placed.view.setBorderRadius(Math.round(args.radius * (host && !host.isDestroyed() ? host.webContents.getZoomFactor() : 1)));
}

export async function snapshotAppPage(pageId: string): Promise<string | null> {
  return (await live(pageId)?.placed.snapshot()) ?? null;
}

export function commandAppPage(pageId: string, command: 'focus' | 'reload'): void {
  const page = live(pageId);
  if (!page) return;
  if (command === 'reload') {
    page.placed.webContents.reload();
    return;
  }
  const host = page.placed.runtime.host;
  // Only inside the window the person is already in: focusing a page can bring the app forward.
  if (host && !host.isDestroyed() && host.isFocused()) page.placed.webContents.focus();
}

export function zoomAppPage(pageId: string, factor: number): void {
  live(pageId)?.placed.webContents.setZoomFactor(factor);
}

export function destroyAppPage(pageId: string): void {
  const page = pages.get(pageId);
  if (!page) return;
  pages.delete(pageId);
  page.placed.close();
}

setViewPageHosts((contents) => {
  for (const page of pages.values()) {
    if (page.placed.webContents !== contents) continue;
    const host = page.placed.runtime.host;
    if (!host || host.isDestroyed()) return null;
    const bounds = page.placed.view.getBounds();
    const zoom = host.webContents.getZoomFactor();
    return { host: host.webContents, box: { x: bounds.x / zoom, y: bounds.y / zoom, width: bounds.width / zoom, height: bounds.height / zoom } };
  }
  return null;
});
