import { ExtensionSessionAppPages } from './extension-session-app-pages';
import { extensionsService } from './extensions-root';
import { browserWebContentsRegistry } from '../browser/browser-webcontents-registry';
import { acquireBrowserPage } from '../browser/browser-page-runtime';
import { leasePageProtocol } from '../browser/leased-page-protocol';
import { sessionEvents } from '../sessions/session-events';
import { projectEvents } from '../projects/project-events';
import path from 'node:path';
import { app, BrowserWindow, type WebContents } from 'electron';
import type { ServerSessionBrowser, SessionAppPageScreenTarget } from '../browser/server-session-browser';
import { leaseBrowserPagePresentation, browserPagePresentation, onBrowserPagePresentation } from '../browser/browser-page-views';
import { extensionPagePresentation } from '../extension-pages/bridge-host';
import { log } from '@main/lib/logger';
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
  const { openSessionBrowserPane } = await import('../sessions/session-orchestration');
  const { projectionSessionProject: projectionSessionProject } = await import('./projection-session');
  const projectId = await projectionSessionProject(sessionId);
  signal.throwIfAborted();
  const context = await agentSessionContext(sessionId);
  signal.throwIfAborted();
  if (!context || context.projectId !== projectId) throw new Error('The task has no page on this computer');
  const browserId = await openSessionBrowserPane({ projectId, sessionId }, url ?? 'about:blank', signal);
  signal.throwIfAborted();
  const selected = browserWebContentsRegistry.browsersOfSession(sessionId).find(page => page.browserId === browserId);
  if (!selected || selected.webContents.isDestroyed()) throw new Error('The task page was closed before it could be leased');
  const page = acquireBrowserPage(selected.webContents);
  if (!page) throw new Error('The task page has no native page runtime');
  try {
    const { protocol, cleanup } = leasePageProtocol(selected.webContents, {
      ready: page.ready, capture: params => page.capture(params),
    });
    // Protocol observes this ready promise too; observe it before the first send.
    void page.ready.catch(() => {});
    return { projectId, title: selected.webContents.getTitle(), url: selected.webContents.getURL(), protocol,
      cleanup,
      presentation: () => browserPagePresentation(browserId),
      onPresentation: listener => onBrowserPagePresentation(browserId, listener),
      mount(caller, firstRect) {
        const presentation = extensionPagePresentation(caller);
        const host = BrowserWindow.fromWebContents(presentation.embedder);
        if (!host || host.isDestroyed()) throw new Error('The task App has no native host window');
        const mount = leaseBrowserPagePresentation(browserId, host);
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

/** A task's page on this Gugu server, for another computer to watch and take over; null when it has none. */
export async function sessionAppPageForScreen(sessionId: string): Promise<SessionAppPageScreenTarget | null> {
  return serverBrowser ? serverBrowser.existingPage(sessionId) : (await import('../browser/native-session-app-page-screen')).nativeSessionAppPageForScreen(sessionId);
}

/** 「本机送」: a password login for a task on this Gugu server, in a private context of the account's browser. */
export async function serverSessionPrivateLogin(sessionId: string, input: Parameters<ServerSessionBrowser['privateLogin']>[1]) {
  return (await accountSessionBrowser()).privateLogin(sessionId, input);
}

async function accountSessionBrowser(): Promise<ServerSessionBrowser> {
  if (!serverBrowser) {
    const { createServerSessionBrowser } = await import('../browser/server-session-browser');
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
  const { agentSessionContext } = await import('./extension-agent-context');
  const context = await agentSessionContext(sessionId);
  signal.throwIfAborted();
  if (!context) throw new Error('The task has no page on this computer');
  const contents = await (await accountSessionBrowser()).pageFor(sessionId, url, signal) as unknown as WebContents;
  signal.throwIfAborted();
  // The person sees it where they look at this task, and can take it over there.
  const { showSessionAppPageOnDesktop } = await import('../sessions/session-orchestration');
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
