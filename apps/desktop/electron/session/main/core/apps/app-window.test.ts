import { afterEach, expect, it, vi } from 'vitest';
import { answerAppWindow } from './app-window';
import { notifyAppWatchers, setAppWindowCall } from './app-window-link';

const state = vi.hoisted(() => ({
  current: { accountId: 'A' } as { accountId: string } | null,
  files: vi.fn(), members: vi.fn(), mounts: vi.fn(), devices: vi.fn(), clear: vi.fn(), bytes: vi.fn(),
}));
vi.mock('./apps-root', () => ({ windowAppSelection: () => state.current }));
vi.mock('./app-session', () => ({ clearAppStorage: state.clear, appSessionBytes: state.bytes }));
vi.mock('./app-bridge', () => ({
  notifyGroupWorkspaceChanged: state.files,
  groupMountsChanged: state.mounts,
  chatMembersChanged: state.members,
  chatsWithPages: () => ['group'],
  notifyWatchedChatsChanged: state.devices,
}));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));

afterEach(() => {
  setAppWindowCall(null);
  state.current = { accountId: 'A' };
  vi.clearAllMocks();
});

it('notifies both sets of watchers only when the account and the page are in distinct processes', async () => {
  const changes = [{ chatId: 'group', itemIds: ['file'] }];
  await notifyAppWatchers({ kind: 'workspace', changes });
  expect(state.files).toHaveBeenCalledExactlyOnceWith(changes);
  setAppWindowCall((request) => answerAppWindow(request, 'A'));
  await notifyAppWatchers({ kind: 'workspace', changes });
  expect(state.files).toHaveBeenCalledTimes(3);
  await notifyAppWatchers({ kind: 'members', changes: [], renamed: ['name'] });
  expect(state.members).toHaveBeenCalledTimes(2);
  expect(state.members).toHaveBeenCalledWith('group', [{ memberId: 'name', left: false, renamed: true }]);
  await notifyAppWatchers({ kind: 'mounts' });
  await notifyAppWatchers({ kind: 'devices' });
  await notifyAppWatchers({ kind: 'skipped' });
  expect(state.mounts).toHaveBeenCalledTimes(4);
  expect(state.devices).toHaveBeenCalledTimes(4);
  expect(state.members).toHaveBeenCalledTimes(4);
});

it('requires the visible account and rejects a late answer even after returning to that account', async () => {
  const clear = { kind: 'clear', appId: 'example' };
  await expect(answerAppWindow(clear, 'B')).rejects.toThrow(/not showing/);
  await expect(answerAppWindow({ ...clear, appId: '' }, 'A')).rejects.toThrow(/Invalid App/);
  const result = Promise.withResolvers<number>();
  state.bytes.mockReturnValueOnce(result.promise);
  const pending = answerAppWindow({ ...clear, kind: 'bytes' }, 'A');
  state.current = null;
  await expect(answerAppWindow(clear, 'A')).rejects.toThrow(/not showing/);
  state.current = { accountId: 'A' };
  result.resolve(4096);
  await expect(pending).rejects.toThrow(/Account changed/);
  expect(state.clear).not.toHaveBeenCalled();
});
