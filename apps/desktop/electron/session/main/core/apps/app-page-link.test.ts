import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SurfaceBinding } from '../app-pages/bindings';
import { answerPageLink, handPageCall, releasePageDocument, servePageCall, setPageLink } from './app-page-link';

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

it('takes the caller from the document and transports only a single-use id through the renderer', async () => {
  const result = { ok: true, value: ['item'] };
  h.answer.mockResolvedValue(result);
  const data = { extensionId: 'unrelated', gesture: true };
  await expect(handPageCall(page, false, 'promptsList', data)).resolves.toEqual(result);
  expect(h.answer).toHaveBeenCalledWith(expect.objectContaining({ extensionId: 'demo' }), false, 'promptsList', data, expect.any(Function));
  const [id] = h.request.mock.calls[0]!;
  expect(h.request).toHaveBeenCalledWith(expect.any(String));
  await expect(servePageCall(id)).rejects.toThrow('changed');
  expect(h.answer).toHaveBeenCalledOnce();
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

it('refuses a different account, replacement page and replies from a previous selection', async () => {
  await expect(answerPageLink({ kind: 'views' }, 'B')).rejects.toThrow('not showing');
  h.request.mockImplementationOnce(async (id: string) => {
    h.bindings.set(page.pageId, { ...page });
    await servePageCall(id);
  });
  await expect(handPageCall(page, true, 'callProgram', {})).rejects.toThrow('page changed');
  expect(h.answer).not.toHaveBeenCalled();
  h.bindings.set(page.pageId, page);
  h.answer.mockImplementationOnce(() => {
    h.owner = { accountId: 'A' };
    return { ok: true };
  });
  await expect(handPageCall(page, true, 'promptsList', {})).rejects.toThrow('account changed');
});

it('does not accept a renderer result in place of the answer from the account process', async () => {
  h.request.mockResolvedValue({ ok: true });
  await expect(handPageCall(page, true, 'callProgram', {})).rejects.toThrow('did not answer');
});
