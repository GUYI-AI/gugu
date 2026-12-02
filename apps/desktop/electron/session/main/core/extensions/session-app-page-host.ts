import { ExtensionSessionAppPages } from './extension-session-app-pages';
import { extensionsService } from './extensions-root';
import { desktopSessionPages, log, nativeSessionPageForScreen, pageProtocolLease, projectEvents, serverBrowserFactory,
  sessionActions, sessionEvents, type ServerSessionBrowser, type SessionAppPageScreenTarget } from '../session-extension-services';
import path from 'node:path';
import { app, BrowserWindow, type WebContents } from 'electron';
import { extensionPagePresentation } from './extension-surface-bindings';
import type { SessionAppPageNative, SessionAppPageRect } from './extension-session-app-pages';
import { sessionAppPageViewport } from '@shared/extensions/session-app-page-viewport';
import { readSessionFilePayloads, sessionFilePayloadSource } from './session-file-payloads';

/** The host chooses one task page. Apps never supply contents IDs or partitions. */
export const extensionSessionAppPages = new ExtensionSessionAppPages(extensionId => {
  const service = extensionsService();
  service.get(extensionId);
  if (!service.isEnabled(extensionId) || !service.hasCapability(extensionId, 'agents:tools')) {
    throw new Error('App task page access was revoked');
  }
}, async ({ sessionId, url, signal }) => {
  if (process.env.GUGU_SERVER_MODE === '1') return serverSessionAppPage(sessionId, url, signal);
  const { agentSessionContext } = await import('./extension-agent-context');
  const [{ openSessionBrowserPane }, browser, leasePageProtocol] = await Promise.all([sessionActions(), desktopSessionPages(), pageProtocolLease()]);
  const { projectionSessionProject } = await import('./projection-session');
  const projectId = await projectionSessionProject(sessionId);
  signal.throwIfAborted();
  const context = await agentSessionContext(sessionId);
  signal.throwIfAborted();
  if (!context || context.projectId !== projectId) throw new Error('The task has no page on this computer');
  const browserId = await openSessionBrowserPane({ projectId, sessionId }, url ?? 'about:blank', signal);
  signal.throwIfAborted();
  const selected = browser.find(sessionId, browserId);
  if (!selected || selected.webContents.isDestroyed()) throw new Error('The task page was closed before it could be leased');
  const page = browser.acquire(selected.webContents);
  if (!page) throw new Error('The task page has no native page runtime');
  try {
    const { protocol, cleanup } = leasePageProtocol(selected.webContents, {
      ready: page.ready, capture: params => page.capture(params),
    });
    // Protocol observes this ready promise too; observe it before the first send.
    void page.ready.catch(() => {});
    return { projectId, title: selected.webContents.getTitle(), url: selected.webContents.getURL(), protocol,
      cleanup,
      presentation: () => browser.presentation(browserId),
      onPresentation: listener => browser.onPresentation(browserId, listener),
      mount(caller, firstRect) {
        const presentation = extensionPagePresentation(caller);
        const host = BrowserWindow.fromWebContents(presentation.embedder);
        if (!host || host.isDestroyed()) throw new Error('The task App has no native host window');
        const mount = browser.mount(browserId, host);
        const layout = (rect: SessionAppPageRect) => {
          const current = extensionPagePresentation(caller);
          if (current.embedder !== presentation.embedder) throw new Error('The App host window changed');
          mount.layout(sessionAppPageViewport(current.metrics, rect, current.scale));
        };
        try { layout(firstRect); } catch (error) { mount.close(); throw error; }
        return { layout, close: () => mount.close() };
      },
      setActive: (active: boolean) => page.setActive(active), release: () => page.dispose() };
  } catch (error) { page.dispose(); throw error; }
}, error => log.warn('Task page cleanup failed', { error: String(error) }),
async (caller, refs, signal) => readSessionFilePayloads(caller, refs, signal, await sessionFilePayloadSource()));

sessionEvents.on('session:archived', sessionId => {
  extensionSessionAppPages.closeScope({ sessionId });
  if (serverBrowser) void serverBrowser.closeSession(sessionId);
});
projectEvents.on('project:deleted', projectId => extensionSessionAppPages.closeScope({ projectId }));

let serverBrowser: ServerSessionBrowser | null = null;

/** Existing task page for remote viewing and control. */
export async function sessionAppPageForScreen(sessionId: string): Promise<SessionAppPageScreenTarget | null> {
  return serverBrowser ? serverBrowser.existingPage(sessionId) : nativeSessionPageForScreen(sessionId);
}

/** 「本机送」: a password login for a task on this Gugu server, in a private context of the account's browser. */
export async function serverSessionPrivateLogin(sessionId: string, input: Parameters<ServerSessionBrowser['privateLogin']>[1]) {
  return (await accountSessionBrowser()).privateLogin(sessionId, input);
}

async function accountSessionBrowser(): Promise<ServerSessionBrowser> {
  if (!serverBrowser) {
    const createServerSessionBrowser = await serverBrowserFactory();
    const { findAppBrowser } = await import('../../../../foundation/server/app-browser');
    serverBrowser ??= createServerSessionBrowser({ binary: () => findAppBrowser(process.env), log,
      profile: path.join(app.getPath('userData'), 'TaskBrowser') });
  }
  return serverBrowser;
}

/** #1607 4b: The account's headless Chromium lends the task page through the desktop lease protocol. */
async function serverSessionAppPage(sessionId: string, url: string | undefined, signal: AbortSignal): Promise<SessionAppPageNative> {
  const { agentSessionContext } = await import('./extension-agent-context');
  const context = await agentSessionContext(sessionId);
  signal.throwIfAborted();
  if (!context) throw new Error('The task has no page on this computer');
  const contents = await (await accountSessionBrowser()).pageFor(sessionId, url, signal) as unknown as WebContents;
  signal.throwIfAborted();
  // The person sees it where they look at this task, and can take it over there.
  const [{ showSessionAppPageOnDesktop }, leasePageProtocol] = await Promise.all([sessionActions(), pageProtocolLease()]);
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
    release: () => {} };
}
