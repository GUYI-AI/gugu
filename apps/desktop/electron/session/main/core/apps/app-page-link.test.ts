import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SurfaceBinding } from '../app-pages/bindings';
import { answerPageLink, handPageCall, releasePageDocument, servePageCall, setPageLink, type PageCall } from './app-page-link';

const h = vi.hoisted(() => ({
  bindings: new Map<number, SurfaceBinding>(), owner: { accountId: 'A' }, request: vi.fn(), answer: vi.fn(),
  stop: vi.fn(), hear: vi.fn(), broadcast: vi.fn(),
}));
vi.mock('../app-pages/bindings', () => ({ bindings: h.bindings }));
vi.mock('./app-bridge', () => ({ answerBoundPage: h.answer, stopPageWatches: h.stop, deliverWindowEvent: h.broadcast }));
vi.mock('./app-workspace-account', () => ({ windowWorkspaceRequest: () => ({ page: h.request }) }));
vi.mock('./apps-root', () => ({ windowAppSelection: () => h.owner }));
vi.mock('./app-surface-events', () => ({ hearOn: () => h.hear }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));

const page = { extensionId: 'demo', pageId: 12, workspace: null, resourceChat: 'chat', operator: { kind: 'person' } } as SurfaceBinding;

beforeEach(() => {
  h.bindings.set(page.pageId, page);
  h.request.mockImplementation(servePageCall);
  setPageLink(request => answerPageLink(JSON.parse(JSON.stringify(request)), 'A'));
});
afterEach(async () => {
  releasePageDocument(page.pageId);
  h.bindings.clear();
  await Promise.resolve();
  await Promise.resolve();
  setPageLink(null);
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
  emit({ type: 'cloudHeard' });
  expect(h.hear).toHaveBeenCalledOnce();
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
