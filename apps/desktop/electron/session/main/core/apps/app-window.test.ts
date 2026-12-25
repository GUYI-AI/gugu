import { afterEach, expect, it, vi } from 'vitest';
import { configureAppPages, notifyAppWatchers, releaseAppPages } from './app-window';

const state = vi.hoisted(() => ({
  configured: new Set<string>(), enabled: true, configure: vi.fn(), release: vi.fn(), reload: vi.fn(), unbind: vi.fn(),
  files: vi.fn(), members: vi.fn(), mounts: vi.fn(), devices: vi.fn(),
}));
vi.mock('./apps-root', () => ({
  appsService: () => ({
    get: () => ({ manifest: { apiVersion: 1 }, rootDir: '/own/app' }), isEnabled: () => state.enabled, grantedHosts: () => ['a.example.com'],
  }),
}));
vi.mock('./app-session', () => ({
  configureAppSession: state.configure, isAppSessionConfigured: (id: string) => state.configured.has(id),
  releaseAppSession: state.release, reloadAppSurfaces: state.reload,
}));
vi.mock('./app-bridge', () => ({
  notifyGroupWorkspaceChanged: state.files, groupMountsChanged: state.mounts, chatMembersChanged: state.members,
  chatsWithPages: () => ['group'], notifyWatchedChatsChanged: state.devices, unbindAppSurfaces: state.unbind,
}));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));

afterEach(() => { state.configured.clear(); state.enabled = true; vi.clearAllMocks(); });

it('tells the pages and programs that watch, a renamed member in every chat with a page', async () => {
  const changes = [{ chatId: 'group', itemIds: ['file'] }];
  await notifyAppWatchers({ kind: 'workspace', changes });
  expect(state.files).toHaveBeenCalledExactlyOnceWith(changes);
  await notifyAppWatchers({ kind: 'members', changes: [], renamed: ['name'] });
  expect(state.members).toHaveBeenCalledExactlyOnceWith('group', [{ memberId: 'name', left: false, renamed: true }]);
  await notifyAppWatchers({ kind: 'skipped' });
  expect([state.mounts.mock.calls.length, state.devices.mock.calls.length, state.members.mock.calls.length]).toEqual([1, 1, 2]);
});

it('hardens an App for its grants when it opens, and loads its open pages again when they change', () => {
  configureAppPages('example', 'installed');
  expect(state.configure, 'no page of it is open').not.toHaveBeenCalled();
  configureAppPages('example', 'activate');
  expect(state.configure).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ extensionId: 'example', networkHosts: ['a.example.com'] }));
  expect(state.reload).not.toHaveBeenCalled();
  configureAppPages('example', 'permissions');
  expect(state.reload).toHaveBeenCalledExactlyOnceWith('example');
  state.enabled = false;
  expect(() => configureAppPages('example', 'activate')).toThrow('switched off');
});

it('lets the partition go only when a page of it was open', () => {
  releaseAppPages('example');
  expect(state.unbind).toHaveBeenCalledExactlyOnceWith('example');
  expect(state.release).not.toHaveBeenCalled();
  state.configured.add('example');
  releaseAppPages('example');
  expect(state.release).toHaveBeenCalledExactlyOnceWith('example');
});
