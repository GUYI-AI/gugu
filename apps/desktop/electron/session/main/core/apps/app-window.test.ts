import { lstatSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { sessionDataDirFor } from '../../../../../shared/session-layout';
import { afterEach, expect, it, vi } from 'vitest';
import { answerAppWindow } from './app-link-answers';
import { windowOverLink } from '../../../../../../../tests/support/windowOverLink';
import { notifyAppWatchers } from './app-window-link';

const state = vi.hoisted(() => ({
  root: '', remove: vi.fn(), configure: vi.fn(),
  current: { accountId: 'A' } as { accountId: string } | null,
  files: vi.fn(), members: vi.fn(), mounts: vi.fn(), devices: vi.fn(), clear: vi.fn(), bytes: vi.fn(),
}));
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, lstatSync: vi.fn(fs.lstatSync) };
});
vi.mock('./apps-root', () => ({
  windowAppSelection: () => state.current,
  appsRoot: () => join(sessionDataDirFor(state.root, state.current!.accountId), 'apps'),
  appsService: () => ({
    get: () => ({ manifest: { apiVersion: 1 }, rootDir: '/own/app' }),
    isInstalled: () => false, isEnabled: () => true, grantedHosts: () => [],
  }),
}));
vi.mock('./app-session', () => ({ clearAppStorage: state.clear, clearAppSessionData: state.remove, configureAppSession: state.configure, appSessionBytes: state.bytes }));
vi.mock('./app-bridge', () => ({
  notifyGroupWorkspaceChanged: state.files,
  groupMountsChanged: state.mounts,
  chatMembersChanged: state.members,
  chatsWithPages: () => ['group'],
  notifyWatchedChatsChanged: state.devices,
}));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));

afterEach(() => {
  windowOverLink(null);
  state.current = { accountId: 'A' };
  if (state.root) rmSync(state.root, { recursive: true, force: true });
  state.root = '';
  vi.clearAllMocks();
});

it('notifies both sets of watchers only when the account and the page are in distinct processes', async () => {
  const changes = [{ chatId: 'group', itemIds: ['file'] }];
  await notifyAppWatchers({ kind: 'workspace', changes });
  expect(state.files).toHaveBeenCalledExactlyOnceWith(changes);
  windowOverLink({ appPage: request => answerAppWindow(request, 'A') });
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

it('cannot start a queued clear on a different selection or show a new page during an earlier clear', async () => {
  const clear = { kind: 'clear', appId: 'example' };
  const barrier = Promise.withResolvers<void>();
  state.clear.mockReturnValueOnce(barrier.promise);
  const active = answerAppWindow(clear, 'A');
  const activeRejected = expect(active).rejects.toMatchObject({ code: 'account_not_shown' });
  await vi.waitFor(() => expect(state.clear).toHaveBeenCalledTimes(1));
  const queued = answerAppWindow(clear, 'A');
  const queuedRejected = expect(queued).rejects.toMatchObject({ code: 'account_not_shown' });
  state.current = { accountId: 'B' };
  const open = answerAppWindow({ kind: 'activate', appId: 'example' }, 'B');
  await Promise.resolve();
  expect(state.configure).not.toHaveBeenCalled();
  barrier.resolve();
  await Promise.all([activeRejected, queuedRejected, open]);
  expect(state.configure).toHaveBeenCalledOnce();
  expect(state.clear).toHaveBeenCalledTimes(1);
  await expect(answerAppWindow(clear, 'A')).rejects.toMatchObject({ code: 'account_not_shown' });
  expect(state.clear).toHaveBeenCalledTimes(1);
});

it('only the final uninstall may remove device storage and a later reinstall survives a late request', async () => {
  state.root = mkdtempSync(join(tmpdir(), 'partition-'));
  const installation = (account: string) => join(sessionDataDirFor(state.root, account), 'apps', 'example');
  const remove = { kind: 'remove', appId: 'example' };
  const partition = new Set(['B data']);
  state.remove.mockImplementation(async () => { partition.clear(); });
  mkdirSync(installation('B'), { recursive: true });
  await expect(answerAppWindow(remove, 'A')).resolves.toBe(true);
  expect(state.remove).not.toHaveBeenCalled();
  expect([...partition]).toEqual(['B data']);
  state.current = { accountId: 'B' };
  rmSync(installation('B'), { recursive: true });
  await expect(answerAppWindow(remove, 'B')).resolves.toBe(true);
  expect(state.remove).toHaveBeenCalledExactlyOnceWith('example');
  expect(partition.size).toBe(0);
  mkdirSync(installation('B'));
  partition.add('B reinstalled');
  await expect(answerAppWindow(remove, 'B')).resolves.toBe(true);
  expect([...partition]).toEqual(['B reinstalled']);
  expect(state.remove).toHaveBeenCalledOnce();
});

it('keeps a legacy installation on another account without migrating it or retaining unrelated partitions', async () => {
  state.root = mkdtempSync(join(tmpdir(), 'partition-'));
  const other = sessionDataDirFor(state.root, 'B');
  const legacy = join(other, 'task-extensions', 'example');
  mkdirSync(legacy, { recursive: true });
  state.remove.mockResolvedValue(undefined);
  await expect(answerAppWindow({ kind: 'remove', appId: 'example' }, 'A')).resolves.toBe(true);
  expect(state.remove).not.toHaveBeenCalled();
  expect(lstatSync(legacy).isDirectory()).toBe(true);
  expect(lstatSync(join(other, 'apps'), { throwIfNoEntry: false })).toBeUndefined();
  await expect(answerAppWindow({ kind: 'remove', appId: 'unrelated' }, 'A')).resolves.toBe(true);
  expect(state.remove).toHaveBeenCalledExactlyOnceWith('unrelated');
});

it('rejects reclamation when an installation cannot be checked', async () => {
  state.root = mkdtempSync(join(tmpdir(), 'partition-'));
  mkdirSync(sessionDataDirFor(state.root, 'B'), { recursive: true });
  const denied = Object.assign(new Error('Access denied'), { code: 'EACCES' });
  vi.mocked(lstatSync).mockImplementationOnce(() => { throw denied; });
  await expect(answerAppWindow({ kind: 'remove', appId: 'example' }, 'A')).rejects.toBe(denied);
  expect(state.remove).not.toHaveBeenCalled();
});

it('refuses what is not a request, and a name that is no App', async () => {
  await expect(answerAppWindow(null, 'A')).rejects.toThrow('Invalid App window request');
  for (const kind of ['remove', 'clear', 'bytes'] as const) await expect(answerAppWindow({ kind, appId: '../notes' }, 'A')).rejects.toThrow('Invalid App id');
  expect(state.remove).not.toHaveBeenCalled();
  expect(state.clear).not.toHaveBeenCalled();
});
