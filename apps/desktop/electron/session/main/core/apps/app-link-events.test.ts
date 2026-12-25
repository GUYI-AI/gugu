import { afterEach, expect, it, vi } from 'vitest';
import type { SurfaceBinding } from '../app-pages/bindings';
import { sendAppLink } from './app-link-events';
import { flushQueuedSurfaceEvents } from './app-surface-events';

const h = vi.hoisted(() => ({
  bindings: new Map<number, SurfaceBinding>(), page: vi.fn(), background: vi.fn(), session: vi.fn(),
}));
vi.mock('../app-pages/bindings', () => ({ bindings: h.bindings }));
vi.mock('electron', () => ({ webContents: { fromId: (id: number) => ({
  isDestroyed: () => false, send: id === 9 ? h.background : h.page,
}) } }));
vi.mock('./app-background-registry', () => ({ appBackgroundWebContentsId: () => 9, postAppBackground: h.background }));
vi.mock('./app-bridge', () => ({ deliverToSessionFilePage: h.session }));

const link = { kind: 'app' as const, appId: 'notes', tab: 'main', path: 'p', query: { mark: 'one' }, opened: { chat: 'room' } };
const chat = { kind: 'chatFile' as const, appId: 'notes', tabKind: 'notes.main', chatId: 'room', itemId: 'file', at: { line: '7' } };
const binding = (itemId: string | null = null) => ({
  resourceChat: 'room', itemId, filePath: null, workspace: null, tabName: 'main', extensionId: 'notes',
}) as SurfaceBinding;

afterEach(() => {
  h.bindings.clear();
  vi.clearAllMocks();
});

it('delivers the gugu link once to the background and to the pages it opened', async () => {
  h.bindings.set(1, binding());
  h.bindings.set(2, binding('other'));
  await sendAppLink(link);
  const event = { type: 'link', tab: 'main', query: link.query, path: 'p', file: null };
  expect(h.background).toHaveBeenCalledExactlyOnceWith(expect.any(String), event);
  expect(h.page).toHaveBeenCalledExactlyOnceWith(expect.any(String), event);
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

it('hands a session file to its page', async () => {
  await sendAppLink({ kind: 'sessionFile', appId: 'notes', tabKind: 'notes.main', at: { line: '8' }, sessionId: 'task', filePath: '/project/one.md' });
  expect(h.session).toHaveBeenCalledExactlyOnceWith({ extensionId: 'notes', tabKind: 'notes.main' }, { line: '8' }, 'task', '/project/one.md');
  expect(h.background).not.toHaveBeenCalled();
});
