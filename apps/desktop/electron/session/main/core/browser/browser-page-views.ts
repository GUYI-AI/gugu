import { app, BrowserWindow, clipboard, ClipboardItem, dialog, session } from 'electron';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { getMainWindow } from '@main/app/window';
import { events } from '@main/lib/events';
import { log } from '@main/lib/logger';
import { AUX_WINDOW_NAME_PREFIX } from '@shared/aux-window';
import { browserSessionAppPagePacketChannel, browserDownloadFailedChannel, browserLoginMigrationChannel, browserPageCrashedChannel, browserPageEventChannel, browserOpenInNewTabChannel, type BrowserPageEventType } from '@shared/events/browserEvents';
import { BROWSER_PAGE_MEASURE_SCRIPT, parseBrowserPageLayout } from '@shared/browser-page-layout';
import { readSessionAppPageControl, type SessionAppPageControl } from '@shared/browser-session-app-page';
import { normalizeBrowserZoomFactor, type BrowsingDataKind } from '@shared/browser';
import { agentBrowserStateOf } from './agent-browser-state';
import { heldTaskPage } from './held-task-page';
import { browserWebContentsRegistry as tabs } from './browser-webcontents-registry';
import { isBrowserPartition, validateBrowserPageMount } from './webview-security';
import { connectSessionAppPageScreen } from './session-app-page-screen';
import { watchTaskPageConnection } from './remote-session-app-page';
import { showStandaloneBrowserContextMenu, type StandaloneMenuPoint } from './standalone-context-menu';
import { wireStandalonePageDialogs } from './standalone-page-dialogs';
import { wireStandalonePageFeatures } from './standalone-page-features';
import { manageDownloads } from './standalone-downloads';
import { standaloneKernelService } from './standalone-kernel-service';
import { createServerSessionBrowser, type PageTarget } from './server-session-browser';
import { clearStandaloneChrome155Data } from './standalone-chrome155-data-removal';
import { browserAddress, prepareBrowserRequests, tabAddress } from './browser-profile-session';
import { clearOldElectronPartition, defaultPartitionsDir } from './browser-partition-cleanup';
import { electronLoginMigration } from './electron-login-migration';

export function resolveBrowserHostWindow(windowName: string): BrowserWindow | null {
  if (!windowName.startsWith(AUX_WINDOW_NAME_PREFIX)) return getMainWindow();
  return BrowserWindow.getAllWindows().find(window => !window.isDestroyed() && window.webContents.mainFrame.name === windowName) ?? null;
}

export function focusBrowserHost(windowName: string): boolean {
  const host = resolveBrowserHostWindow(windowName);
  if (!host || host.isDestroyed()) return false;
  host.webContents.focus();
  return true;
}

// The renderer only receives a new tab ID. A Chrome target can be claimed once, in its original profile.
type Popup = { partition: string; id: string; timer: ReturnType<typeof setTimeout> };
const popups = new Map<string, Popup>();
const hosts = new Map<string, string>();
const dialogs = new WeakMap<PageTarget, { hostChanged(): void }>();

function offerPopup(sourceBrowserId: string, page: PageTarget, url: string, id?: string) {
  const partition = tabs.partition(sourceBrowserId);
  if (!partition || tabs.target(sourceBrowserId) !== page || !id) throw new Error('The opener is no longer available');
  const browserId = randomUUID();
  const timer = setTimeout(() => {
    popups.delete(browserId);
    void page.discardPopup(id).catch(error => log.warn('Could not close an unclaimed popup', { error: String(error) }));
  }, 10_000);
  timer.unref();
  popups.set(browserId, { partition, id, timer });
  events.emit(browserOpenInNewTabChannel, { sourceBrowserId, url, browserId });
}

async function preparePage(browserId: string, page: PageTarget, signal: AbortSignal) {
  tabs.bind(browserId, page);
  const state = () => ({ ...page.state(), url: tabAddress(page.getURL()) });
  const host = () => resolveBrowserHostWindow(hosts.get(browserId) ?? '');
  const emit = (type: BrowserPageEventType, detail: Record<string, unknown> = {}) => {
    if (tabs.target(browserId) === page) events.emit(browserPageEventChannel, { browserId, type, detail, state: state() });
  };
  let previous = state();
  page.on('state', () => {
    const current = state();
    if (previous.url !== current.url) emit('did-navigate', { url: current.url });
    if (previous.title !== current.title) emit('page-title-updated', { title: current.title });
    if (previous.isLoading !== current.isLoading) {
      if (!current.isLoading) emit('dom-ready');
      emit(current.isLoading ? 'did-start-loading' : 'did-stop-loading');
    }
    previous = current;
  });
  dialogs.set(page, wireStandalonePageDialogs(page, ({ type, message, signal }) => {
    const window = host();
    if (!window || window.isDestroyed()) return null;
    return dialog.showMessageBox(window, { message, signal,
      buttons: type === 'confirm' ? ['OK', 'Cancel'] : ['OK'], cancelId: type === 'confirm' ? 1 : 0,
    }).then(answer => answer.response === 0);
  }));
  const open = (url: string, popup?: string) => offerPopup(browserId, page, url, popup);
  await prepareBrowserRequests(browserId, page, signal);
  await wireStandalonePageFeatures(page, {
    openInNewTab: open, openLoginWindow: open,
    closeTab: () => emit('closed'),
    loadFailed: failure => emit('did-fail-load', { ...failure, isMainFrame: true }),
    faviconsUpdated: favicons => emit('page-favicon-updated', { favicons }),
    chooseFiles: async ({ multiple }) => {
      const window = host();
      if (!window || window.isDestroyed()) return null;
      const answer = await dialog.showOpenDialog(window, { properties: multiple ? ['openFile', 'multiSelections'] : ['openFile'] });
      return answer.canceled ? null : answer.filePaths;
    },
    report: (message, error) => log.warn(message, { browserId, error: String(error) }),
  });
}

function createPool() {
  return standaloneKernelService().createPool({
    profilesRoot: path.join(app.getPath('userData'), 'StandaloneBrowserProfiles'),
    prepareProfile: electronLoginMigration({
      partitionsDir: defaultPartitionsDir(),
      readCookies: partition => session.fromPartition(partition).cookies.get({}),
      report: (browserId, outcome) => events.emit(browserLoginMigrationChannel, { browserId, ...outcome }),
      log,
    }),
    create: ({ profile, executable, version }) => createServerSessionBrowser({
      binary: () => null, profile, log,
      standalone: {
        executable: { path: executable, version }, preparePage,
        // A person browses here: without this, Chrome tells every site navigator.webdriver = true (measured on Chrome 155),
        // and sign-in pages such as Google's refuse a browser that says it is automated.
        automationControlled: false,
        onBrowserCrashed: pageIds => {
          log.warn('Chrome went away with tabs open', { tabs: pageIds.length });
          for (const browserId of pageIds) if (hosts.has(browserId)) events.emit(browserPageCrashedChannel, { browserId });
        },
        connected: connection => manageDownloads(connection, {
          async chooseFile(name) {
            const result = await dialog.showSaveDialog({ defaultPath: path.join(app.getPath('downloads'), path.basename(name)) });
            return result.canceled ? null : result.filePath;
          },
          failed: (name, error) => {
            log.warn('Browser download failed', { name, error: error.message });
            events.emit(browserDownloadFailedChannel, { filename: name });
          },
        }, app.getPath('temp')),
      },
    }),
  });
}

let pool: ReturnType<typeof createPool> | undefined;
export function browserPool() { return pool ??= createPool(); }
export async function disposeBrowserPages() {
  await pool?.dispose();
  pool = undefined;
}

export async function clearBrowserData(partition: string, kind: BrowsingDataKind) {
  if (!isBrowserPartition(partition)) return;
  await clearOldElectronPartition(partition, kind);
  const profiles = browserPool();
  if (!existsSync(profiles.directoryFor(partition)) && !profiles.livePartitions.includes(partition)) return;
  const installation = await standaloneKernelService().installation();
  if (!installation) throw new Error('Install Chrome to clear browsing data');
  try { await clearStandaloneChrome155Data(profiles, partition, kind, installation.version); }
  finally {
    for (const browserId of hosts.keys()) {
      const page = tabs.target(browserId);
      if (page && tabs.partition(browserId) === partition) {
        events.emit(browserPageEventChannel, { browserId, type: 'reconnected', detail: {}, state: page.state() });
      }
    }
  }
}

export async function destroyBrowserPage(browserId: string) {
  hosts.delete(browserId);
  tabs.unregisterSession(browserId);
  await pool?.closeTab(browserId);
}

export async function mountBrowserPage(args: { browserId: string; partition: string; url: string; windowName?: string }) {
  const { browserId, partition, windowName } = args;
  const validation = validateBrowserPageMount({ partition, src: args.url }, tabs.registeredPartitions);
  if (!validation.ok) return { success: false as const, error: validation.reason };
  if (!tabs.isRegistered(browserId, partition)) return { success: false as const, error: 'unregistered-browser' };
  const installed = await standaloneKernelService().installation().catch(error => {
    log.warn('Browser installation needs repair', { error: String(error) });
    return null;
  });
  if (!installed) return { success: false as const, error: 'install-chrome' };
  if (!tabs.isRegistered(browserId, partition)) throw new Error('Browser tab closed during startup');
  const opened = popups.get(browserId);
  if (opened && opened.partition !== partition) throw new Error('The opener used a different profile');
  if (opened) { clearTimeout(opened.timer); popups.delete(browserId); }
  const reused = !!tabs.target(browserId);
  const moved = windowName !== undefined && windowName !== hosts.get(browserId);
  if (windowName !== undefined) hosts.set(browserId, windowName);
  const url = browserAddress(validation.url);
  await browserPool().pageFor({ browserId, partition, url, popup: opened?.id, signal: AbortSignal.timeout(30_000) });
  const page = tabs.require(browserId);
  if (moved && reused) dialogs.get(page)?.hostChanged();
  return { success: true as const, reused, ready: !page.isLoading(), state: { ...page.state(), url: tabAddress(page.getURL()) } };
}

export async function navigateBrowserPage(browserId: string, url: string) {
  const validation = validateBrowserPageMount({ partition: tabs.partition(browserId), src: url }, tabs.registeredPartitions);
  if (!validation.ok) throw new Error(validation.reason);
  await tabs.require(browserId).hostCommand('Page.navigate', { url: browserAddress(validation.url) });
  return true;
}

export type BrowserPageCommand = 'goBack' | 'goForward' | 'reload' | 'reloadIgnoringCache' | 'stop';
export async function runBrowserPageCommand(browserId: string, command: BrowserPageCommand) {
  const page = tabs.require(browserId);
  if (command === 'reloadIgnoringCache') await page.hostCommand('Page.reload', { ignoreCache: true });
  else await page.control({ action: command === 'goBack' ? 'back' : command === 'goForward' ? 'forward' : command });
  return true;
}

export async function setBrowserPageZoom(browserId: string, factor: number) {
  await tabs.require(browserId).setZoomFactor(normalizeBrowserZoomFactor(factor));
  return true;
}

export async function measureBrowserPage(browserId: string) {
  const page = tabs.require(browserId);
  const result = await page.hostCommand('Runtime.evaluate', {
    expression: BROWSER_PAGE_MEASURE_SCRIPT, awaitPromise: true, returnByValue: true,
  }) as { result?: { value?: unknown }; exceptionDetails?: unknown };
  if (result.exceptionDetails) throw new Error('Could not measure the browser page');
  return parseBrowserPageLayout(result.result?.value);
}

export async function snapshotBrowserPage(browserId: string) {
  const result = await tabs.require(browserId).hostCommand('Page.captureScreenshot', { format: 'png' }) as { data: string };
  if (!result.data) throw new Error('Chrome returned no screenshot');
  return 'data:image/png;base64,' + result.data;
}

export async function copyBrowserScreenshot(browserId: string) {
  const url = await snapshotBrowserPage(browserId);
  const bytes = new Uint8Array(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
  await clipboard.write([new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) })]);
  return true;
}

export function sessionPageForScreen(sessionId: string) {
  const pages = tabs.browsersOfSession(sessionId);
  const worked = heldTaskPage(sessionId)?.browserId;
  const selected = pages.find(page => page.browserId === worked) ?? pages.find(page => agentBrowserStateOf(page.browserId) !== 'idle') ?? pages[0];
  return selected?.webContents ?? null;
}

export async function watchBrowserPage(input: { browserId: string; watchId: string;
  viewport?: Omit<Extract<SessionAppPageControl, { action: 'resize' }>, 'action'>;
}, owner: number) {
  const { browserId, watchId } = input;
  return watchTaskPageConnection(watchId, async () => {
    const page = tabs.require(browserId);
    const viewport = input.viewport && readSessionAppPageControl({ ...input.viewport, action: 'resize' });
    if (viewport) await page.control(viewport);
    const viewer = await connectSessionAppPageScreen('browser:' + browserId, async () => page,
      packet => events.emit(browserSessionAppPagePacketChannel, { watchId, packet }), undefined, true);
    return {
      ...viewer,
      async contextMenu(sender: number, point: StandaloneMenuPoint, current: () => boolean) {
        if (owner !== sender) return false;
        return showStandaloneBrowserContextMenu(sender, point, page, page, browserId,
          () => current() && tabs.target(browserId) === page);
      },
    };
  }, owner + ':' + browserId);
}
