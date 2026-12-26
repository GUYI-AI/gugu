// What arrives over the link between an account's process and this computer's window, and is answered by calling into
// the App bridge. The modules that send over the link sit below the bridge and never call up into it.
import { KeyedMutex } from '@gugu/session-core/lib';
import type { ExtensionBridgeResponse, ExtensionHostEvent } from '@shared/extensions/bridge-protocol';
import { log } from '@main/lib/logger';
import { bindings } from '../app-pages/bindings';
import { WINDOW_ACCOUNT_NOT_SHOWN } from '../../../../foundation/server/attach-protocol';
import { lendTo } from '../lent-to-account';
import { appsService, windowAppSelection } from './apps-root';
import { appBackgroundWebContentsId } from './app-background-registry';
import { hearOn } from './app-surface-events';
import { documentOf, documents, pageLink, postToWindow, type PageCall, type PageRequest } from './app-page-link';
import { applyPageRequest, applyRevision } from './app-window';
import type { AppSurfaceRequest, Shown } from './app-surface-window';
import type { AppSurfaceNative } from './installed-app-surfaces';
import type { AppPageRequest, AppRevision } from './app-window-link';

// A newly selected account must not bring up a live page while a previous
// account's clear is in flight. A queued operation rechecks the selection after acquiring the partition.
const partitions = new KeyedMutex();
const notShown = (message: string) => Object.assign(new Error(message), { code: WINDOW_ACCOUNT_NOT_SHOWN });

/** From this computer's own account link only. Never accept a bundle directory or a grant list over the link. */
export async function answerAppWindow(params: unknown, account: string): Promise<unknown> {
  const current = windowAppSelection();
  if (!current || current.accountId !== account) throw notShown('This window is not showing that account');
  if (!params || typeof params !== 'object') throw new Error('Invalid App window request');
  const request = params as AppPageRequest | AppRevision;
  const answer = async () => {
    if (windowAppSelection() !== current) throw notShown('Account changed before App window request');
    const result = 'appId' in request ? await applyPageRequest(request)
      : request.kind === 'backgrounds' ? (await import('./app-background')).showWindowBackgrounds(account, request.appIds, request.from)
        : await applyRevision(request);
    if (windowAppSelection() !== current) throw notShown('Account changed during App window request');
    return result ?? null;
  };
  // Closing the page can itself require an unbind. Never hold its lock while waiting for that notification.
  return 'appId' in request && request.kind !== 'untilClosed'
    ? partitions.runExclusive(request.appId, answer)
    : answer();
}

export async function answerPageLink(params: unknown, account: string): Promise<unknown> {
  if (windowAppSelection()?.accountId !== account) throw new Error('This account is not showing');
  const request = params as PageRequest;
  switch (request.kind) {
    case 'closed': {
      const current = documents.get(request.pageId);
      if (current?.id === request.document) await current.closed.promise;
      return null;
    }
    case 'event':
      return documents.get(request.pageId)?.id === request.document && hearOn(request.pageId)(request.event);
    case 'reconnected':
      await refreshWindowGrants(account);
      return null;
    case 'views':
      return [...bindings].map(([pageId, { extensionId }]) => ({ pageId, extensionId, document: documentOf(pageId).id }));
    case 'background': {
      const id = appBackgroundWebContentsId(request.appId);
      return id !== null && hearOn(id)(request.event);
    }
    case 'broadcast': {
      const { deliverWindowEvent } = await import('./app-bridge');
      return deliverWindowEvent(request.appId, request.event);
    }
    default: throw new Error('Unknown App bridge request');
  }
}

// A grant change or disable may have happened while the local link was disconnected.
// Re-read only live partitions. Never replay a user's action or reload an unchanged page.
async function refreshWindowGrants(account: string): Promise<void> {
  const selection = windowAppSelection();
  const { configuredAppSessions } = await import('../app-pages/partitions');
  if (!selection || selection !== windowAppSelection() || selection.accountId !== account) return;
  const service = appsService();
  await Promise.all([...configuredAppSessions].map(async ([appId, { bundle }]) => {
    if (!service.isInstalled(appId) || !service.isEnabled(appId)) {
      await answerAppWindow({ kind: 'disable', appId }, account);
      return;
    }
    const hosts = service.grantedHosts(appId);
    if (hosts.length !== bundle.networkHosts.length || hosts.some(host => !bundle.networkHosts.includes(host))) {
      await answerAppWindow({ kind: 'permissions', appId }, account);
    }
  }));
}

// A local link replacement is not a navigation. Keep the subscriptions until the window confirms
// that the document ended. The new link answers immediately for a document that has already gone.
const watched = new Map<number, { document: string; listen(): void }>();

export function resumePageLinks(): void {
  postToWindow({ kind: 'reconnected' });
  for (const watch of watched.values()) watch.listen();
}

function followPage(window: NonNullable<ReturnType<typeof pageLink>>, pageId: number, document: string, stopWatches: (pageId: number) => void) {
  const prior = watched.get(pageId);
  if (prior?.document === document) return;
  if (prior) stopWatches(pageId);
  const stop = () => {
    if (watched.get(pageId) !== watch) return;
    watched.delete(pageId);
    stopWatches(pageId);
  };
  const watch = {
    document,
    listen() {
      void window({ kind: 'closed', pageId, document }).then(stop, (error: unknown) => {
        if ((error as { code?: unknown } | null)?.code === 'window_absent') return;
        log.warn('App document no longer reachable', { error });
        stop();
      });
    },
  };
  watched.set(pageId, watch);
  watch.listen();
}

export async function servePageCall(call: PageCall): Promise<ExtensionBridgeResponse> {
  const window = pageLink();
  if (!window) throw new Error('Only a desktop account can serve App pages');
  if ('background' in call) return (await import('./app-bridge')).answerBackgroundCall(call.background, call.method, call.args);
  const [{ answerBoundPage, stopPageWatches }, { appProjections }] = await Promise.all([import('./app-bridge'), import('./app-projection-bridge')]);
  const { pageId } = call.binding;
  const document = call.document;
  const hear = (event: ExtensionHostEvent) => postToWindow({ kind: 'event', pageId, document, event });
  followPage(window, pageId, document, (gone) => { appProjections.closePage(gone); stopPageWatches(gone); });
  return answerBoundPage(call.binding, call.gesture, call.method, call.args, hear, call.chat);
}

type Held = { native: Promise<AppSurfaceNative>; gone: PromiseWithResolvers<void>; giveBack(): Promise<void> };
const held = new Map<string, Held>();
const shownNow = (native: AppSurfaceNative): Shown => { const reason = native.reason?.(); return { shown: native.shown(), ...(reason ? { reason } : {}) }; };

/** In the window: what its account's process asks about its Apps' surfaces. */
export async function answerAppSurfaceRequest(request: AppSurfaceRequest, account: string): Promise<unknown> {
  switch (request.op) {
    case 'screen': return (await import('./app-surface-host')).appSurfaceScreen(request.args);
    case 'otherWindowsInUse': return (await import('./app-covered-windows')).keepCoveredWindowsDrawn();
    case 'open': {
      const { id, extensionId, sessionId, options } = request;
      const lifetime = new AbortController(), gone = Promise.withResolvers<void>();
      const giveBack = lendTo(account, async () => {
        held.delete(id);
        lifetime.abort(new Error('The App surface was given back'));
        gone.resolve();
        (await native.catch(() => undefined))?.close();
      });
      const native = (await import('./app-bridge')).openAppSurfaceHere({ id, extensionId, sessionId, options, signal: lifetime.signal, closed: () => { void giveBack(); } });
      held.set(id, { native, gone, giveBack });
      try { const opened = await native; return { pageId: opened.pageId, ...shownNow(opened) }; }
      catch (error) { await giveBack(); throw error; }
    }
    case 'update': {
      const native = await held.get(request.id)?.native;
      if (!native) throw new Error('App surface window closed');
      await native.update(request.update);
      return shownNow(native);
    }
    case 'closed': await held.get(request.id)?.gone.promise; return null;
    case 'close': await held.get(request.id)?.giveBack(); return null;
  }
}
