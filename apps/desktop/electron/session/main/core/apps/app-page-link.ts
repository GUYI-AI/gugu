import { randomUUID } from 'node:crypto';
import type { ExtensionBridgeResponse, ExtensionHostEvent } from '@shared/extensions/bridge-protocol';
import { bindings, type SurfaceBinding } from '../app-pages/bindings';
import { log } from '@main/lib/logger';
import { windowAppSelection } from './apps-root';
import { windowWorkspaceRequest } from './app-workspace-account';
import { hearOn } from './app-surface-events';

type PageCall = {
  binding: SurfaceBinding;
  gesture: boolean;
  method: string;
  args: Record<string, unknown>;
  document: string;
};
type Reply = ExtensionBridgeResponse | 'window';
type PageRequest =
  | { kind: 'claim'; id: string }
  | { kind: 'reply'; id: string; result: Reply }
  | { kind: 'closed'; pageId: number; document: string }
  | { kind: 'event'; pageId: number; document: string; event: ExtensionHostEvent }
  | { kind: 'broadcast'; appId: string; event: ExtensionHostEvent }
  | { kind: 'views' };
type Pending = {
  selection: ReturnType<typeof windowAppSelection>;
  page: SurfaceBinding;
  call: PageCall;
  claimed: boolean;
  reply?: Reply;
};

const pending = new Map<string, Pending>();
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

// Only the request id travels through the shell. Caller identity, the gesture, arguments and the answer
// travel directly over this computer's account link. A stale id cannot be claimed by a later document.
export async function handPageCall(
  page: SurfaceBinding, gesture: boolean, method: string, args: Record<string, unknown>,
): Promise<Reply> {
  const account = windowWorkspaceRequest();
  if (!account) return 'window';
  const id = randomUUID();
  const binding: SurfaceBinding = { ...page, reports: [] };
  delete binding.viewState;
  if (binding.surface) binding.surface = { id: binding.surface.id, ...(binding.surface.decorative ? { decorative: true } : {}) };
  delete binding.modal;
  delete binding.opening;
  const call = { binding, gesture, method, args, document: documentOf(page.pageId).id };
  const item: Pending = { selection: windowAppSelection(), page, call, claimed: false };
  pending.set(id, item);
  try {
    await account.page(id);
    checkPending(id);
    if (!item.reply) throw new Error('The account did not answer the App page');
    return item.reply;
  } finally {
    pending.delete(id);
  }
}

function checkPending(id: string): Pending {
  const item = pending.get(id);
  if (!item || item.selection !== windowAppSelection()) throw new Error('The App account changed');
  const { binding, document } = item.call;
  const page = bindings.get(binding.pageId);
  if (!page || page !== item.page || documents.get(binding.pageId)?.id !== document ||
      page.workspace !== binding.workspace || page.conversation !== binding.conversation ||
      page.resourceChat !== binding.resourceChat || page.itemId !== binding.itemId || page.filePath !== binding.filePath) {
    throw new Error('The App page changed');
  }
  return item;
}

export async function answerPageLink(params: unknown, account: string): Promise<unknown> {
  if (windowAppSelection()?.accountId !== account) throw new Error('This account is not showing');
  const request = params as PageRequest;
  switch (request.kind) {
    case 'claim': {
      const item = checkPending(request.id);
      if (item.claimed) throw new Error('The App call was already claimed');
      item.claimed = true;
      return item.call;
    }
    case 'reply': {
      const item = checkPending(request.id);
      if (!item.claimed || item.reply) throw new Error('Unexpected App answer');
      item.reply = request.result;
      return null;
    }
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

export async function servePageCall(id: string): Promise<void> {
  if (typeof id !== 'string' || !id) throw new Error('Missing App request id');
  const window = send;
  if (!window) throw new Error('Only a desktop account can serve App pages');
  const { answerBoundPage, stopPageWatches } = await import('./app-bridge');
  const call = await window({ kind: 'claim', id }) as PageCall;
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
    void window({ kind: 'closed', pageId, document }).then(stop, stop);
  }
  const result = await answerBoundPage(call.binding, call.gesture, call.method, call.args, hear);
  await window({ kind: 'reply', id, result });
}
