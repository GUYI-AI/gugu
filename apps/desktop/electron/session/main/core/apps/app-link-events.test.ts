import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SurfaceBinding } from '../app-pages/bindings';
import { windowOverLink } from '../../../../../../../tests/support/windowOverLink';
import { answerAppLink, sendAppLink } from './app-link-events';
import { deliverToApp, flushQueuedSurfaceEvents } from './app-surface-events';

const h = vi.hoisted(() => ({
  bindings: new Map<number, SurfaceBinding>(), selection: { accountId: 'A' },
  page: vi.fn(), background: vi.fn(), session: vi.fn(), send: vi.fn(),
}));
vi.mock('../app-pages/bindings', () => ({ bindings: h.bindings }));
vi.mock('electron', () => ({ webContents: { fromId: (id: number) => ({
  isDestroyed: () => false, send: id === 9 ? h.background : h.page,
}) } }));
vi.mock('./apps-root', () => ({ windowAppSelection: () => h.selection }));
vi.mock('./app-background-registry', () => ({ appBackgroundWebContentsId: () => 9, postAppBackground: (_id: number, event: unknown) => { h.background('', event); return true; } }));
vi.mock('./app-surface-events', async (load) => ({ ...await load<typeof import('./app-surface-events')>(), deliverToSessionFilePage: h.session }));

const link = { kind: 'app' as const, appId: 'notes', tab: 'main', path: 'p', query: { mark: 'one' }, opened: { chat: 'room' } };
const chat = { kind: 'chatFile' as const, appId: 'notes', tabKind: 'notes.main', chatId: 'room', itemId: 'file', at: { line: '7' } };
const binding = (itemId: string | null = null) => ({
  resourceChat: 'room', itemId, filePath: null, workspace: null, tabName: 'main', extensionId: 'notes',
}) as SurfaceBinding;

beforeEach(() => {
  h.selection = { accountId: 'A' };
  h.send.mockImplementation((request: unknown) => answerAppLink(request, 'A'));
  windowOverLink({ appLink: h.send });
});
afterEach(() => {
  windowOverLink(null);
  h.bindings.clear();
  vi.clearAllMocks();
});

it('delivers the gugu link to the account background once and only to the selected window pages', async () => {
  h.bindings.set(1, binding());
  h.bindings.set(2, binding('other'));
  await sendAppLink(link);
  const event = { type: 'link', tab: 'main', query: link.query, path: 'p', file: null };
  expect(h.background).toHaveBeenCalledExactlyOnceWith(expect.any(String), event);
  expect(h.page).toHaveBeenCalledExactlyOnceWith(expect.any(String), event);
  expect(h.send).toHaveBeenCalledOnce();
});

it('waits only for the specified chat file and hands the queue over once in order', async () => {
  h.bindings.set(1, binding('other'));
  await sendAppLink(chat);
  await sendAppLink({ ...chat, at: { line: '9' } });
  flushQueuedSurfaceEvents(1, binding('other'));
  expect(h.page).not.toHaveBeenCalled();
  flushQueuedSurfaceEvents(1, binding('file'), true);
  flushQueuedSurfaceEvents(1, binding('file'));
  expect(h.page.mock.calls.map(([, event]) => event.query.line)).toEqual(['7', '9']);
  expect(h.background).not.toHaveBeenCalled();
});

it('immediately delivers a chat place to an already open matching file', async () => {
  h.bindings.set(1, binding('file'));
  await sendAppLink(chat);
  expect(h.page).toHaveBeenCalledExactlyOnceWith(expect.any(String), { type: 'link', tab: 'main', file: 'file', path: '', query: chat.at });
  expect(h.background).not.toHaveBeenCalled();
});

it('resolves a session file in the window and waits for the page receipt', async () => {
  const task = { kind: 'sessionFile' as const, appId: 'notes', tabKind: 'notes.main', at: { line: '8' }, sessionId: 'task', filePath: '/project/one.md' };
  const done = Promise.withResolvers<void>();
  h.session.mockReturnValueOnce(done.promise);
  const delivery = sendAppLink(task);
  await vi.waitFor(() => expect(h.session).toHaveBeenCalledExactlyOnceWith(
    { extensionId: 'notes', tabKind: 'notes.main' }, task.at, task.sessionId, task.filePath,
  ));
  h.selection = { accountId: 'A' };
  done.resolve();
  await expect(delivery).rejects.toThrow('Account changed');
  expect(h.background).not.toHaveBeenCalled();
});

it('does not deliver a queued place after A → B → A, even for the same file', async () => {
  await sendAppLink(chat);
  h.selection = { accountId: 'B' };
  await expect(answerAppLink(chat, 'A')).rejects.toThrow('not showing');
  h.selection = { accountId: 'A' };
  flushQueuedSurfaceEvents(1, binding('file'));
  expect(h.page).not.toHaveBeenCalled();
});

it('never accepts notification clicks on the link channel or replays them to the background', async () => {
  const event = { type: 'notificationClicked' as const, tag: 't' };
  await expect(answerAppLink(event, 'A')).rejects.toThrow();
  deliverToApp('notes', event, null);
  expect(h.background).toHaveBeenCalledExactlyOnceWith(expect.any(String), event);
  expect(h.send).not.toHaveBeenCalled();
  expect(h.page).not.toHaveBeenCalled();
});

it("refuses a link that names no App, or a file tab of another App", async () => {
  await expect(answerAppLink({ ...link, appId: '../notes' }, 'A')).rejects.toThrow();
  for (const tabKind of ['mail.main', 'notes.']) await expect(answerAppLink({ ...chat, tabKind }, 'A')).rejects.toThrow('Invalid App file tab');
  flushQueuedSurfaceEvents(1, binding('file'));
  expect(h.page).not.toHaveBeenCalled();
});
