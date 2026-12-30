import { SessionAppPages } from './app-session-app-pages';
import { appsService } from './apps-root';
import { appPageProtocol, desktopSessionPages, log, nativeSessionPageForScreen, projectEvents,
  serverBrowserFactory, sessionEvents, sessionActions } from '../session-extension-services';
import type { ServerSessionBrowser, SessionAppPageScreenTarget } from '../browser/server-session-browser';
import { app, BrowserWindow } from 'electron';
import { appPagePresentation } from '../app-pages/bindings';
import type { SessionAppPageNative, SessionAppPageRect } from './app-session-app-pages';
import { borrowTaskPageInWindow, taskPageLeaseWindow } from './task-page-lease-window';
import { sessionAppPageViewport } from '@shared/extensions/session-app-page-viewport';
import { readSessionFilePayloads, sessionFilePayloadSource } from './session-file-payloads';
import { setAgentBrowserState } from '../browser/agent-browser-state';
import { heldTaskPage } from '../browser/held-task-page';
import { liveWindowSourcesChanged } from '../app-pages/live-window-source-changes';
import { dataPath } from '@gugu/core/local/state/localData';
import { screenOf } from '../../../../../shared/device-kind';

/** The host chooses one task page. Apps never supply contents IDs or partitions. */
export const appSessionAppPages = new SessionAppPages(appId => {
  const service = appsService();
  service.get(appId);
  if (!service.isEnabled(appId) || !service.hasCapability(appId, 'agents:tools')) {
    throw new Error('App task page access was revoked');
  }
}, async ({ appId, sessionId, url, tab, signal }) => {
  const window = taskPageLeaseWindow();
  if (screenOf() === 'none') {
    // A Gugu server's task has one page and no tabs to name.
    if (tab !== undefined) throw new Error('This task runs on a Gugu server: it has one page and no tabs to choose from');
    return serverSessionAppPage(sessionId, url, signal);
  }
  const { agentSessionContext } = await import('./app-agent-context');
  const { openSessionBrowserPane, closeSessionBrowserPane } = await sessionActions();
  const { projectionSessionProject: projectionSessionProject } = await import('./projection-session');
  const projectId = await projectionSessionProject(sessionId);
  signal.throwIfAborted();
  const context = await agentSessionContext(sessionId);
  signal.throwIfAborted();
  if (!context || context.projectId !== projectId) throw new Error('The task has no page on this computer');
  const browserId = await openSessionBrowserPane({ projectId, sessionId }, tab === undefined ? url ?? 'about:blank' : undefined, signal, tab);
  signal.throwIfAborted();
  const page = window ? await borrowTaskPageInWindow(window, { appId, sessionId, browserId })
    : await desktopTaskPage(sessionId, browserId);
  return { projectId, ...page, closePage: () => closeSessionBrowserPane({ projectId, sessionId }, browserId) };
}, error => log.warn('Task page cleanup failed', { error: String(error) }),
async (caller, refs, signal) => readSessionFilePayloads(caller, refs, signal, await sessionFilePayloadSource()));

/** The page in a browser tab of this process's windows, leased. */
export async function desktopTaskPage(sessionId: string, browserId: string): Promise<Omit<SessionAppPageNative, 'projectId' | 'closePage'>> {
  const pages = await desktopSessionPages();
  const selected = pages.find(sessionId, browserId);
  if (!selected || selected.webContents.isDestroyed()) throw new Error('The task page was closed before it could be leased');
  const page = pages.acquireBrowserPage(selected.webContents);
  if (!page) throw new Error('The task page has no native page runtime');
  try {
    const { protocol, cleanup } = pages.leasePageProtocol(selected.webContents, {
      ready: page.ready, capture: params => page.capture(params),
    });
    // Protocol observes this ready promise too; observe it before the first send.
    void page.ready.catch(() => {});
    setAgentBrowserState(browserId, 'lent');
    return { title: selected.webContents.getTitle(), url: selected.webContents.getURL(), protocol,
      cleanup,
      presentation: () => pages.browserPagePresentation(browserId),
      onPresentation: listener => pages.onBrowserPagePresentation(browserId, listener),
      mount(caller, firstRect) {
        const presentation = appPagePresentation(caller);
        const host = BrowserWindow.fromWebContents(presentation.embedder);
        if (!host || host.isDestroyed()) throw new Error('The task App has no native host window');
        const mount = pages.leaseBrowserPagePresentation(browserId, host);
        const layout = (rect: SessionAppPageRect) => {
          const current = appPagePresentation(caller);
          if (current.embedder !== presentation.embedder) throw new Error('The App host window changed');
          mount.layout(sessionAppPageViewport(current.metrics, rect, current.scale));
        };
        try { layout(firstRect); } catch (error) { mount.close(); throw error; }
        return { layout, close: () => mount.close() };
      },
      setActive: (active: boolean) => {
        page.setActive(active);
        setAgentBrowserState(browserId, active ? 'driving' : 'lent');
        // Whoever watches the task moves to the page being worked.
        if (active) liveWindowSourcesChanged(sessionId);
      },
      release: () => {
        page.dispose();
        setAgentBrowserState(browserId, 'idle');
      } };
  } catch (error) { page.dispose(); setAgentBrowserState(browserId, 'idle'); throw error; }
}

sessionEvents.on('session:archived', sessionId => {
  appSessionAppPages.closeScope({ sessionId });
  if (serverBrowser) void serverBrowser.closeSession(sessionId);
});
projectEvents.on('project:deleted', projectId => appSessionAppPages.closeScope({ projectId }));

let serverBrowser: ServerSessionBrowser | null = null;

/** The page this session's agent holds, through `js` or through an App. */
export const sessionTaskPage = (sessionId: string) => heldTaskPage(sessionId) ?? appSessionAppPages.describeSession(sessionId).at(0);

/**
 * A task's page on this Gugu server, for another computer to watch and take over; null when it has none. A desktop
 * session can have several: `shown` is the one watched now.
 */
export async function sessionAppPageForScreen(sessionId: string, shown?: object): Promise<SessionAppPageScreenTarget | null> {
  return serverBrowser ? serverBrowser.existingPage(sessionId) : nativeSessionPageForScreen(sessionId, shown);
}

/** The person sees the task's page where they look at this task, and can take it over there. */
async function showTaskPage(sessionId: string): Promise<void> {
  try { await (await sessionActions()).showSessionAppPageOnDesktop(sessionId); }
  catch (error) { log.warn('Task page could not be shown on the desktop', { error: String(error) }); }
}

/** 「本机送」: a password login for a task on this Gugu server, in a private context of the account's browser. */
export async function serverSessionPrivateLogin(sessionId: string, input: Parameters<ServerSessionBrowser['privateLogin']>[1]) {
  const outcome = await (await accountSessionBrowser()).privateLogin(sessionId, input);
  if (outcome.person) await showTaskPage(sessionId);
  return outcome;
}

/** The account's browser on this Gugu server: one page a task, for its Apps and for `js`. */
export async function accountSessionBrowser(): Promise<ServerSessionBrowser> {
  if (!serverBrowser) {
    const createServerSessionBrowser = await serverBrowserFactory();
    const { findAppBrowser } = await import('../../../../foundation/server/app-browser');
    serverBrowser ??= createServerSessionBrowser({ binary: () => findAppBrowser(process.env), log,
      profile: dataPath(app.getPath('userData'), 'TaskBrowser') });
  }
  return serverBrowser;
}

/**
 * #1607 4b: on a Gugu server the task's page is a page of the account's headless Chromium (server-task-browser.ts),
 * leased through the same restricted page protocol as a desktop tab. It has no window: people watch it through the
 * App, not a native view.
 */
async function serverSessionAppPage(sessionId: string, url: string | undefined, signal: AbortSignal): Promise<SessionAppPageNative> {
  const { agentSessionContext } = await import('./app-agent-context');
  const context = await agentSessionContext(sessionId);
  signal.throwIfAborted();
  if (!context) throw new Error('The task has no page on this computer');
  const contents = await (await accountSessionBrowser()).pageFor(sessionId, url, signal);
  const [{ leasePageProtocol }] = await appPageProtocol();
  signal.throwIfAborted();
  void showTaskPage(sessionId);
  const { protocol, cleanup } = leasePageProtocol(contents, {
    ready: Promise.resolve(),
    capture: params => contents.debugger.sendCommand('Page.captureScreenshot', params),
  });
  return { projectId: context.projectId, title: contents.getTitle(), url: contents.getURL(), protocol, cleanup,
    presentation: () => null,
    onPresentation: () => () => {},
    setActive: () => {},
    // The page is the task's: releasing a lease hands it back, it does not close it.
    release: () => {},
    closePage: async () => { await serverBrowser?.closeSession(sessionId); } };
}
