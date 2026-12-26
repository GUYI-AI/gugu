import { randomUUID } from 'node:crypto';
import type { ExtensionBridgeResponse, ExtensionHostEvent } from '@shared/extensions/bridge-protocol';
import { bindings, type SurfaceBinding } from '../app-pages/bindings';
import { log } from '@main/lib/logger';
import { windowAsker } from '../../../../foundation/server/window-calls';
import { windowAppSelection } from './apps-root';
import { windowWorkspaceRequest } from './app-workspace-account';
import { hearOn } from './app-surface-events';
import { appBackgroundWebContentsId } from './app-background-registry';
import type { BridgeCaller } from './app-bridge-types';

/** A page the window draws, or the background page it runs for an App (app-background.ts @@@window-backgrounds). */
export type PageCall = BoundPageCall | { background: string; method: string; args: Record<string, unknown> };
type BoundPageCall = {
  chat?: BridgeCaller['drawnIn'];
  binding: SurfaceBinding;
  gesture: boolean;
  method: string;
  args: Record<string, unknown>;
  document: string;
};
export type PageRequest =
  | { kind: 'closed'; pageId: number; document: string }
  | { kind: 'event'; pageId: number; document: string; event: ExtensionHostEvent }
  | { kind: 'broadcast'; appId: string; event: ExtensionHostEvent }
  | { kind: 'background'; appId: string; event: ExtensionHostEvent }
  | { kind: 'views' | 'reconnected' };
const documents = new Map<number, { id: string; closed: PromiseWithResolvers<void> }>();

export function releasePageDocument(pageId: number): void {
  documents.get(pageId)?.closed.resolve();
  documents.delete(pageId);
}

function documentOf(pageId: number) {
  let current = documents.get(pageId);
  if (!current) {
    current = { id: randomUUID(), closed: Promise.withResolvers<void>() };
    documents.set(pageId, current);
  }
  return current;
}

// The trusted window, never the App, constructs the caller. Native-only state stays with the document.
export async function handPageCall(
  page: SurfaceBinding, gesture: boolean, method: string, args: Record<string, unknown>, chat?: BridgeCaller['drawnIn'],
): Promise<ExtensionBridgeResponse> {
  const account = windowWorkspaceRequest();
  if (!account) throw new Error('No account serves this App page');
  const binding: SurfaceBinding = { ...page, reports: [] };
  delete binding.viewState;
  delete binding.opening;
  delete binding.modal;
  if (binding.surface) binding.surface = { id: binding.surface.id, ...(binding.surface.decorative ? { decorative: true } : {}) };
  const document = documentOf(page.pageId).id;
  const answer = await account.page({ binding, gesture, method, args, document, ...(chat ? { chat } : {}) });
  if (documents.get(page.pageId)?.id !== document) throw new Error('The App document closed');
  return answer as ExtensionBridgeResponse;
}

export async function handBackgroundCall(
  appId: string, method: string, args: Record<string, unknown>,
): Promise<ExtensionBridgeResponse> {
  const account = windowWorkspaceRequest();
  if (!account) throw new Error('No account serves this App page');
  return await account.page({ background: appId, method, args }) as ExtensionBridgeResponse;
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
  const [{ configuredAppSessions }, { appsService }, { answerAppWindow }] = await Promise.all([
    import('../app-pages/partitions'), import('./apps-root'), import('./app-window'),
  ]);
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

type Send = (request: PageRequest) => Promise<unknown>;
export const pageLink = (): Send | null => windowAsker('appBridge');

export function postToWindow(request: PageRequest): void {
  void pageLink()?.(request).catch((error: unknown) => log.warn('App page event was not delivered', { error }));
}

export async function windowPages(): Promise<[number, { extensionId: string; document: string }][]> {
  const send = pageLink();
  if (!send) return [];
  try {
    const pages = await send({ kind: 'views' }) as { pageId: number; extensionId: string; document: string }[];
    return pages.map(page => [page.pageId, page]);
  } catch (error) {
    log.warn('App agent changes could not reach the desktop', { error });
    return [];
  }
}

// A local link replacement is not a navigation. Keep the subscriptions until the window confirms
// that the document ended. The new link answers immediately for a document that has already gone.
const watched = new Map<number, { document: string; listen(): void }>();

export function resumePageLinks(): void {
  postToWindow({ kind: 'reconnected' });
  for (const watch of watched.values()) watch.listen();
}

function followPage(window: Send, pageId: number, document: string, stopWatches: (pageId: number) => void) {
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
