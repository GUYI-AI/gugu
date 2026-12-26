import { BrowserWindow, screen, type WebPreferences } from 'electron';
import { log, projectEvents, sessionEvents } from '../session-extension-services';
import { appPartition, appResourceUrl } from '@shared/extensions/partition';
import { surfaceScreenSchema, type AppSurfaceBounds, type AppSurfaceScreen } from '@shared/extensions/app-surface';
import { InstalledAppSurfaces, type AppSurfaceNative, type OpenAppSurface } from './installed-app-surfaces';
import { appSurfaceWindow, openSurfaceInWindow } from './app-surface-window';
import { appsService, pageStorageAccount } from './apps-root';
import { configureAppSession } from './app-session';
import { hardenAppWebviewPreferences, isAllowedAppNavigation, resolveAppBridgePreload } from '../app-pages/webview';
import { presentAppSurface } from './app-surface-presentation';
type AppSurfaceBindings = Pick<typeof import('./app-bridge'),
  'bindAppSurface' | 'unbindAppSurface' | 'updateAppSurfaceLayout' | 'updateAppSurfaceData'>;

function displayBounds(bounds: AppSurfaceBounds): AppSurfaceBounds {
  const display = screen.getDisplayMatching(bounds).workArea;
  const width = Math.min(bounds.width, display.width), height = Math.min(bounds.height, display.height);
  return { x: Math.round(Math.max(display.x, Math.min(bounds.x, display.x + display.width - width))),
    y: Math.round(Math.max(display.y, Math.min(bounds.y, display.y + display.height - height))), width, height };
}

/** Native display mechanics only. The App selects its target and computes its own content placement. */
export function appSurfaceScreen(args: unknown): AppSurfaceScreen {
  if (process.env.GUGU_SERVER_MODE === '1') throw new Error('This host has no desktop screen');
  const options = surfaceScreenSchema.parse(args);
  if (options.space === 'windows-screen-pixels' && process.platform !== 'win32') throw new Error('Windows screen pixels are only available on Windows');
  const bounds = options.space === 'windows-screen-pixels' ? screen.screenToDipRect(null, options.bounds) : options.bounds;
  const display = screen.getDisplayMatching(bounds);
  return { bounds, workArea: display.workArea, scaleFactor: display.scaleFactor };
}

// @@@keep-covered-windows-drawn - macOS tells a window wholly behind an opaque one that nobody sees it. Chrome then stops
// drawing, and every picture taken of it, for the agent and for the person, stays the old one. A window a little less than
// opaque does not count as covering, and 0.999 looks the same as 1. Each use holds it for 30 seconds more; nothing else
// ends it, so a stop, a crash or another account's agent needs no word of its own here.
let opaqueAgain: ReturnType<typeof setTimeout> | undefined;
// 0 is a pop-out on its way out (aux-window.ts): it stays clear.
const setWindowsOpacity = (opacity: number) => { for (const win of BrowserWindow.getAllWindows()) if (win.getOpacity() > 0) win.setOpacity(opacity); };
export function keepCoveredWindowsDrawn(): void {
  clearTimeout(opaqueAgain);
  setWindowsOpacity(0.999);
  opaqueAgain = setTimeout(setWindowsOpacity, 30_000, 1);
}

/** A sandboxed App document; no target, pause/stop logic, driver, or authorization decision in this container. */
export async function openAppSurface(bridge: AppSurfaceBindings,
  { id, extensionId: appId, sessionId, options, signal, closed }: Parameters<OpenAppSurface>[0]): Promise<AppSurfaceNative> {
  if (process.env.GUGU_SERVER_MODE === '1') throw new Error('This host has no desktop surface');
  const installed = appsService().get(appId), service = appsService();
  const preload = resolveAppBridgePreload(__dirname);
  if (!preload) throw new Error('App bridge preload is missing from this build');
  configureAppSession({ extensionId: appId, apiVersion: installed.manifest.apiVersion, rootDir: installed.rootDir,
    networkHosts: service.grantedHosts(appId), declaredHosts: installed.manifest.permissions?.network ?? [] });
  signal.throwIfAborted();
  const preferences: WebPreferences = { partition: appPartition(appId, pageStorageAccount()) };
  hardenAppWebviewPreferences(preferences);
  preferences.preload = preload;
  preferences.focusOnNavigation = false;
  const win = new BrowserWindow({ ...displayBounds(options.bounds), show: false, frame: false,
    transparent: true, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
    skipTaskbar: true, focusable: false, hasShadow: false,
    ...(process.platform === 'darwin' ? { type: 'panel' as const } : {}), webPreferences: preferences });
  const contents = win.webContents, pageId = contents.id;
  let stopped = false;
  const close = () => { if (stopped) return; stopped = true; if (!win.isDestroyed()) win.destroy(); };
  signal.addEventListener('abort', close, { once: true });
  if (signal.aborted) close();
  try {
    signal.throwIfAborted();
    if (options.decorative) {
      // The window is still hidden and contains no App script. Failure closes it, never a blocking fallback.
      win.setIgnoreMouseEvents(true);
      win.setFocusable(false);
      contents.on('before-input-event', event => event.preventDefault());
    }
    win.setContentProtection(true);
    // NSPanel's native level must be reset explicitly even if Electron reports false.
    win.setAlwaysOnTop(false);
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event, url) => { if (!isAllowedAppNavigation(url, appId)) event.preventDefault(); });
    contents.once('destroyed', () => { bridge.unbindAppSurface(pageId); closed('App surface page closed'); });
    contents.once('render-process-gone', () => { close(); closed('App surface renderer exited'); });
    // Main owns both identity and task binding, before the App's first script can run.
    await bridge.bindAppSurface({ webContentsId: pageId, extensionId: appId, tabId: id, tabKind: `${appId}.surface`,
      workspace: `session:${sessionId}`, surface: { id, data: options.data, decorative: options.decorative } });
    signal.throwIfAborted();
    await win.loadURL(appResourceUrl(appId, options.entry));
    signal.throwIfAborted();
    let presentation = { visible: options.visible, relativeTo: options.relativeTo, decorative: options.decorative }, failure: string | undefined;
    const present = () => {
      const result = presentAppSurface(win, presentation); failure = result.reason;
      if (failure) log.warn('App surface presentation failed', { error: String(result.error) });
    };
    present();
    const reportLayout = () => {
      const bounds = win.getContentBounds();
      bridge.updateAppSurfaceLayout(pageId, { visible: win.isVisible(), width: bounds.width, height: bounds.height });
    };
    reportLayout();
    return { pageId, shown: () => !win.isDestroyed() && win.isVisible(), reason: () => failure, close,
      update(update) {
        if (win.isDestroyed()) throw new Error('App surface window closed');
        try {
          if (update.bounds) win.setBounds(displayBounds(update.bounds));
          presentation = { ...presentation, ...(update.visible === undefined ? {} : { visible: update.visible }),
            ...(update.relativeTo === undefined ? {} : { relativeTo: update.relativeTo }) };
          present();
        } catch (error) {
          win.hide(); failure = 'display-unavailable'; log.warn('App surface update failed', { error: String(error) });
        }
        reportLayout();
        if (Object.hasOwn(update, 'data')) bridge.updateAppSurfaceData(pageId, id, update.data);
      } };
  } catch (error) { close(); throw error; }
  finally { signal.removeEventListener('abort', close); }
}

export function createInstalledAppSurfaces(bridge: AppSurfaceBindings): InstalledAppSurfaces {
  const installedAppSurfaces = new InstalledAppSurfaces(appId => {
    const service = appsService(); service.get(appId);
    if (!service.isEnabled(appId) || !service.hasCapability(appId, 'agents:tools')) throw new Error('App surface access was revoked');
  }, async sessionId => (await import('./projection-session')).projectionSessionProject(sessionId),
  input => {
    const window = appSurfaceWindow();
    return window ? openSurfaceInWindow(window, input) : openAppSurface(bridge, input);
  }, error => log.warn('App surface could not be displayed or closed', { error: String(error) }));

  sessionEvents.on('session:archived', sessionId => installedAppSurfaces.closeScope({ sessionId }));
  projectEvents.on('project:deleted', projectId => installedAppSurfaces.closeScope({ projectId }));
  return installedAppSurfaces;
}
