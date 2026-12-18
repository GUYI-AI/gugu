import { SessionAppPages } from './app-session-app-pages';
import { appsService } from './apps-root';
import { appPageProtocol, desktopSessionPages, log, nativeSessionPageForScreen, projectEvents,
  serverBrowserFactory, sessionEvents, sessionActions } from '../session-extension-services';
import type { ServerSessionBrowser, SessionAppPageScreenTarget } from '../browser/server-session-browser';
import path from 'node:path';
import { app, type WebContents } from 'electron';
import type { SessionAppPageNative } from './app-session-app-pages';
import { readSessionFilePayloads, sessionFilePayloadSource } from './session-file-payloads';
import { setAgentBrowserState } from '../browser/agent-browser-state';
import { heldTaskPage } from '../browser/held-task-page';

/** The host chooses one task page. Apps never supply contents IDs or partitions. */
export const appSessionAppPages = new SessionAppPages(appId => {
  const service = appsService();
  service.get(appId);
  if (!service.isEnabled(appId) || !service.hasCapability(appId, 'agents:tools')) {
    throw new Error('App task page access was revoked');
  }
}, async ({ sessionId, url, tab, signal }) => {
  if (process.env.GUGU_SERVER_MODE === '1') {
    // A Gugu server's task has one page and no tabs to name.
    if (tab !== undefined) throw new Error('This task runs on a Gugu server: it has one page and no tabs to choose from');
    return serverSessionAppPage(sessionId, url, signal);
  }
  const { agentSessionContext } = await import('./app-agent-context');
  const [{ openSessionBrowserPane, closeSessionBrowserPane }, pages] = await Promise.all([sessionActions(), desktopSessionPages()]);
  const { projectionSessionProject: projectionSessionProject } = await import('./projection-session');
  const projectId = await projectionSessionProject(sessionId);
  signal.throwIfAborted();
  const context = await agentSessionContext(sessionId);
  signal.throwIfAborted();
  if (!context || context.projectId !== projectId) throw new Error('The task has no page on this computer');
  const browserId = await openSessionBrowserPane({ projectId, sessionId }, tab === undefined ? url ?? 'about:blank' : undefined, signal, tab);
  signal.throwIfAborted();
  const page = pages.find(sessionId, browserId);
  if (!page) throw new Error('The task page was closed before it could be leased');
  const { protocol, cleanup } = pages.leasePageProtocol(page as unknown as WebContents, {
    ready: Promise.resolve(), capture: params => page.debugger.sendCommand('Page.captureScreenshot', params),
  });
  setAgentBrowserState(browserId, 'lent');
  return { projectId, title: page.getTitle(), url: page.getURL(), protocol, cleanup,
    presentation: () => null, onPresentation: () => () => {},
    setActive: active => setAgentBrowserState(browserId, active ? 'driving' : 'lent'),
    release: () => setAgentBrowserState(browserId, 'idle'),
    closePage: () => closeSessionBrowserPane({ projectId, sessionId }, browserId) };
}, error => log.warn('Task page cleanup failed', { error: String(error) }),
async (caller, refs, signal) => readSessionFilePayloads(caller, refs, signal, await sessionFilePayloadSource()));

sessionEvents.on('session:archived', sessionId => {
  appSessionAppPages.closeScope({ sessionId });
  if (serverBrowser) void serverBrowser.closeSession(sessionId);
});
projectEvents.on('project:deleted', projectId => appSessionAppPages.closeScope({ projectId }));

let serverBrowser: ServerSessionBrowser | null = null;

/** The page this session's agent holds, through `js` or through an App. */
export const sessionTaskPage = (sessionId: string) => heldTaskPage(sessionId) ?? appSessionAppPages.describeSession(sessionId).at(0);

/** A task's page on this Gugu server, for another computer to watch and take over; null when it has none. */
export async function sessionAppPageForScreen(sessionId: string): Promise<SessionAppPageScreenTarget | null> {
  return serverBrowser ? serverBrowser.existingPage(sessionId) : nativeSessionPageForScreen(sessionId);
}

/** 「本机送」: a password login for a task on this Gugu server, in a private context of the account's browser. */
export async function serverSessionPrivateLogin(sessionId: string, input: Parameters<ServerSessionBrowser['privateLogin']>[1]) {
  return (await accountSessionBrowser()).privateLogin(sessionId, input);
}

/** The account's browser on this Gugu server: one page a task, for its Apps and for `js`. */
export async function accountSessionBrowser(): Promise<ServerSessionBrowser> {
  if (!serverBrowser) {
    const createServerSessionBrowser = await serverBrowserFactory();
    const { findAppBrowser } = await import('../../../../foundation/server/app-browser');
    serverBrowser ??= createServerSessionBrowser({ binary: () => findAppBrowser(process.env), log,
      profile: path.join(app.getPath('userData'), 'TaskBrowser') });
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
  const contents = await (await accountSessionBrowser()).pageFor(sessionId, url, signal) as unknown as WebContents;
  const [{ showSessionAppPageOnDesktop }, [{ leasePageProtocol }]] = await Promise.all([sessionActions(), appPageProtocol()]);
  signal.throwIfAborted();
  // The person sees it where they look at this task, and can take it over there.
  void showSessionAppPageOnDesktop(sessionId).catch((error: unknown) => log.warn('Task page could not be shown on the desktop', { error: String(error) }));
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
