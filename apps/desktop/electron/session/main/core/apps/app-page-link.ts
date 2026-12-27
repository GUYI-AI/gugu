import { randomUUID } from 'node:crypto';
import type { ExtensionBridgeResponse, ExtensionHostEvent } from '@shared/extensions/bridge-protocol';
import type { SurfaceBinding } from '../app-pages/bindings';
import { log } from '@main/lib/logger';
import { windowAsker } from '../../../../foundation/server/window-calls';
import { windowWorkspaceRequest } from './app-workspace-account';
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
export const documents = new Map<number, { id: string; closed: PromiseWithResolvers<void> }>();

export function releasePageDocument(pageId: number): void {
  documents.get(pageId)?.closed.resolve();
  documents.delete(pageId);
}

export function documentOf(pageId: number) {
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
