import { randomUUID } from 'node:crypto';
import type { ExtensionBridgeResponse, ExtensionHostEvent } from '@shared/extensions/bridge-protocol';
import { bindings, type SurfaceBinding } from '../app-pages/bindings';
import { log } from '@main/lib/logger';
import { windowAppSelection } from './apps-root';
import { windowWorkspaceRequest } from './app-workspace-account';
import { hearOn } from './app-surface-events';

import type { BridgeCaller } from './app-bridge-types';

export type PageCall = {
  chat?: BridgeCaller['drawnIn'];
  binding: SurfaceBinding;
  gesture: boolean;
  method: string;
  args: Record<string, unknown>;
  document: string;
};
type PageRequest =
  | { kind: 'closed'; pageId: number; document: string }
  | { kind: 'event'; pageId: number; document: string; event: ExtensionHostEvent }
  | { kind: 'broadcast'; appId: string; event: ExtensionHostEvent }
  | { kind: 'views' };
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
    case 'views':
      return [...bindings].map(([pageId, { extensionId }]) => ({ pageId, extensionId, document: documentOf(pageId).id }));
    case 'broadcast': {
      const { deliverWindowEvent } = await import('./app-bridge');
      return deliverWindowEvent(request.appId, request.event);
    }
    default: throw new Error('Unknown App bridge request');
  }
}

type Send = (request: PageRequest) => Promise<unknown>;
let send: Send | null = null;
export function setPageLink(call: Send | null): void { send = call; }
export function pageLink(): Send | null { return send; }

export function postToWindow(request: PageRequest): void {
  void send?.(request).catch((error: unknown) => log.warn('App page event was not delivered', { error }));
}

export async function windowPages(): Promise<[number, { extensionId: string; document: string }][]> {
  if (!send) return [];
  try {
    const pages = await send({ kind: 'views' }) as { pageId: number; extensionId: string; document: string }[];
    return pages.map(page => [page.pageId, page]);
  } catch (error) {
    log.warn('App agent changes could not reach the desktop', { error });
    return [];
  }
}

const watched = new Map<number, string>();

export async function servePageCall(call: PageCall): Promise<ExtensionBridgeResponse> {
  const window = send;
  if (!window) throw new Error('Only a desktop account can serve App pages');
  const { answerBoundPage, stopPageWatches } = await import('./app-bridge');
  const { pageId } = call.binding;
  const document = call.document;
  const hear = (event: ExtensionHostEvent) => postToWindow({ kind: 'event', pageId, document, event });
  if (watched.get(pageId) !== document) {
    if (watched.has(pageId)) stopPageWatches(pageId);
    watched.set(pageId, document);
    const stop = () => {
      if (watched.get(pageId) !== document) return;
      watched.delete(pageId);
      stopPageWatches(pageId);
    };
    void window({ kind: 'closed', pageId, document }).then(stop, (error: unknown) => {
      log.warn('App page link closed before navigation', { error });
      stop();
    });
  }
  return answerBoundPage(call.binding, call.gesture, call.method, call.args, hear, call.chat);
}
