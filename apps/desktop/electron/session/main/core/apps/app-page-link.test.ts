import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { windowOverLink } from '../../../../../../../tests/support/windowOverLink';
import type { SurfaceBinding } from '../app-pages/bindings';
import { answerPageLink, resumePageLinks, servePageCall } from './app-link-answers';
import { handBackgroundCall, handPageCall, releasePageDocument, type PageCall } from './app-page-link';

const h = vi.hoisted(() => ({
  bindings: new Map<number, SurfaceBinding>(), owner: { accountId: 'A' }, request: vi.fn(), answer: vi.fn(),
  stop: vi.fn(), closePictures: vi.fn(), hear: vi.fn(), broadcast: vi.fn(), refresh: vi.fn(),
  partitions: new Map<string, { bundle: { networkHosts: string[] } }>(),
  installed: vi.fn(), enabled: vi.fn(), hosts: vi.fn(), background: vi.fn(), backgroundId: vi.fn(),
}));
vi.mock('../app-pages/bindings', () => ({ bindings: h.bindings }));
vi.mock('./app-bridge', () => ({ answerBoundPage: h.answer, answerBackgroundCall: h.background, stopPageWatches: h.stop, deliverWindowEvent: h.broadcast }));
vi.mock('./app-projection-bridge', () => ({ appProjections: { closePage: h.closePictures } }));
vi.mock('./app-workspace-account', () => ({ windowWorkspaceRequest: () => ({ page: h.request }) }));
vi.mock('../app-pages/partitions', () => ({ configuredAppSessions: h.partitions }));
vi.mock('./app-window', () => ({ applyPageRequest: h.refresh, applyRevision: vi.fn() }));
vi.mock('./apps-root', () => ({
  windowAppSelection: () => h.owner,
  appsService: () => ({ isInstalled: h.installed, isEnabled: h.enabled, grantedHosts: h.hosts }),
}));
vi.mock('./app-background-registry', () => ({ appBackgroundWebContentsId: h.backgroundId }));
vi.mock('./app-surface-events', () => ({ hearOn: () => h.hear }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));

const page = { extensionId: 'demo', pageId: 12, workspace: null, resourceChat: 'chat', operator: { kind: 'person' } } as SurfaceBinding;

beforeEach(() => {
  h.bindings.set(page.pageId, page);
  h.request.mockImplementation(servePageCall);
  windowOverLink({ appBridge: request => answerPageLink(request, 'A') });
});
afterEach(async () => {
  releasePageDocument(page.pageId);
  h.bindings.clear();
  h.partitions.clear();
  await Promise.resolve();
  await Promise.resolve();
  windowOverLink(null);
  vi.resetAllMocks();
});

it('derives caller identity from the document, keeps dispatch context, and waits for a human decision', async () => {
  vi.useFakeTimers();
  try {
    const answer = Promise.withResolvers<unknown>();
    h.answer.mockReturnValueOnce(answer.promise);
    const args = { extensionId: 'unrelated', gesture: false };
    const chat = { chat: null, members: [] };
    const call = handPageCall(page, true, 'dispatch', args, chat);
    await vi.advanceTimersByTimeAsync(40_000);
    answer.resolve({ ok: true, value: 'confirmed' });
    await expect(call).resolves.toEqual({ ok: true, value: 'confirmed' });
    expect(h.answer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ extensionId: 'demo' }), true, 'dispatch', args, expect.any(Function), chat);
  } finally { vi.useRealTimers(); }
});

it('stops account watches on navigation and never sends a late update to the new document', async () => {
  h.answer.mockResolvedValue({ ok: true });
  await handPageCall(page, true, 'cloudSubscribe', {});
  const emit = h.answer.mock.calls[0]![4] as (event: unknown) => void;
  emit({ type: 'cloudHeard' });
  expect(h.hear).toHaveBeenCalledOnce();
  releasePageDocument(page.pageId);
  await vi.waitFor(() => expect(h.stop).toHaveBeenCalledExactlyOnceWith(page.pageId));
  expect(h.closePictures).toHaveBeenCalledExactlyOnceWith(page.pageId);
  emit({ type: 'cloudHeard' });
  expect(h.hear).toHaveBeenCalledOnce();
});

it('reconciles live grants after a disconnect and leaves unchanged partitions alone', async () => {
  for (const id of ['gone', 'off', 'changed', 'same']) h.partitions.set(id, { bundle: { networkHosts: ['a.example'] } });
  h.installed.mockImplementation((id: string) => id !== 'gone');
  h.enabled.mockImplementation((id: string) => id !== 'off');
  h.hosts.mockImplementation((id: string) => id === 'same' ? ['a.example'] : []);
  await answerPageLink({ kind: 'reconnected' }, 'A');
  expect(h.refresh.mock.calls).toEqual([
    [{ kind: 'disable', appId: 'gone' }],
    [{ kind: 'disable', appId: 'off' }],
    [{ kind: 'permissions', appId: 'changed' }],
  ]);
});

it('keeps the watch across a local link replacement, then tears it down on navigation', async () => {
  let attempts = 0;
  windowOverLink({ appBridge: async request => {
    if (request.kind === 'reconnected') return null;
    if (request.kind === 'closed' && ++attempts === 1) throw Object.assign(new Error('link ended'), { code: 'window_absent' });
    return answerPageLink(request, 'A');
  } });
  h.answer.mockResolvedValue({ ok: true });
  await handPageCall(page, true, 'cloudSubscribe', {});
  expect(h.stop).not.toHaveBeenCalled();
  resumePageLinks();
  expect(attempts).toBe(2);
  releasePageDocument(page.pageId);
  await vi.waitFor(() => expect(h.stop).toHaveBeenCalledExactlyOnceWith(page.pageId));
});

it('rejects a background account and a result returned after navigation', async () => {
  await expect(answerPageLink({ kind: 'views' }, 'B')).rejects.toThrow('not showing');
  h.answer.mockImplementationOnce(() => {
    releasePageDocument(page.pageId);
    return { ok: true };
  });
  await expect(handPageCall(page, true, 'promptsList', {})).rejects.toThrow('document closed');
});

it('retargeting the same document while a request is running does not cancel a completed action', async () => {
  h.request.mockImplementationOnce(async (call: PageCall) => {
    const reply = await servePageCall(call);
    h.bindings.set(page.pageId, { ...page, tabId: 'new' });
    return reply;
  });
  h.answer.mockResolvedValue({ ok: true, value: 1 });
  await expect(handPageCall(page, true, 'dispatch', {})).resolves.toEqual({ ok: true, value: 1 });
  expect(h.answer).toHaveBeenCalledOnce();
});

it('carries what the window’s background page asks to the account, and the account’s events back to it', async () => {
  h.background.mockReturnValue({ ok: true, value: 'kept' });
  await expect(handBackgroundCall('demo', 'writeData', { path: 'a' })).resolves.toEqual({ ok: true, value: 'kept' });
  expect(h.background).toHaveBeenCalledExactlyOnceWith('demo', 'writeData', { path: 'a' });
  h.backgroundId.mockReturnValue(40);
  await answerPageLink({ kind: 'background', appId: 'demo', event: { type: 'from-view', message: 1 } }, 'A');
  expect(h.hear).toHaveBeenCalledExactlyOnceWith({ type: 'from-view', message: 1 });
});
