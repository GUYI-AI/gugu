import { autorun, observable } from 'mobx';
import { expect, it, vi } from 'vitest';
import { watchWorkspacePath, whileObserved } from './watch-directory';

const host = vi.hoisted(() => ({
  connected: false,
  listen: vi.fn((_machine: string, _event: { name: string }, _cb: (event: unknown) => void) => vi.fn()),
  back: new Set<(state: string) => void>(),
  watch: vi.fn(async (..._args: unknown[]) => {}),
  unwatch: vi.fn(async () => {}),
  emit: vi.fn(),
}));
vi.mock('@renderer/lib/machine-routing', () => ({ machineRegistry: { machineOf: () => 'other' } }));
vi.mock('@renderer/lib/ipc', () => ({ onMachineEvent: host.listen }));
vi.mock('@renderer/lib/machine-clients', () => ({
  machineClient: () => ({
    state: () => host.connected ? 'open' : 'closed',
    onStateChange: (cb: (state: string) => void) => { host.back.add(cb); return () => host.back.delete(cb); },
  }),
}));
vi.mock('./workspace-backend', () => ({
  workspaceEvents: { emit: host.emit, on: () => () => {} },
  workspaceRpc: () => ({
    files: host,
    gitWorktree: { getWorktreeSnapshot: async () => ({ success: true, data: {
      status: { sequence: 1, generation: 1, value: { kind: 'ok', staged: [], unstaged: [] } },
      head: { sequence: 1, generation: 1, value: { kind: 'branch', name: 'main' } },
    } }) },
  }),
}));

it('owns one remote topic through reconnects and does not reopen a released file', async () => {
  const open = () => watchWorkspacePath('project', 'workspace', 'note.md', host.emit);
  const first = open();
  const last = open();
  expect(host.watch).not.toHaveBeenCalled();
  const reconnect = async () => {
    host.connected = true;
    for (const cb of host.back) { cb('closed'); cb('open'); cb('open'); }
    await Promise.resolve();
  };
  await reconnect();
  expect(host.watch).toHaveBeenCalledOnce();
  expect(host.watch).toHaveBeenCalledWith('project', { workspaceId: 'workspace', kind: 'file', path: 'note.md' }, expect.any(String));
  const id = host.watch.mock.calls[0]![2];
  expect(host.listen).toHaveBeenCalledWith('other', { name: 'files:changes.' + id }, expect.any(Function));
  first();
  expect(host.unwatch).not.toHaveBeenCalled();
  await reconnect();
  expect(host.listen).toHaveBeenCalledOnce();
  expect(host.watch).toHaveBeenCalledTimes(2);
  expect(host.emit).toHaveBeenCalledTimes(3);
  host.listen.mock.calls[0]![2]({ ended: true });
  await Promise.resolve();
  expect(host.watch).toHaveBeenCalledTimes(3);
  expect(host.emit).toHaveBeenCalledTimes(4);
  last();
  expect(host.unwatch).toHaveBeenCalledExactlyOnceWith('project', id);
  expect(host.listen.mock.results[0]!.value).toHaveBeenCalledOnce();
  expect(host.back.size).toBe(0);
  await reconnect();
  expect(host.watch).toHaveBeenCalledTimes(3);
});

it('a snapshot does not watch Git and the last observer releases both mirrors', () => {
  const head = observable({ current: 0 });
  const status = observable({ current: 0 });
  const stop = vi.fn();
  const start = vi.fn(() => stop);
  const dispose = whileObserved([head, status], 'current', start);
  expect(head.current).toBe(0);
  expect(start).not.toHaveBeenCalled();
  const a = autorun(() => { void head.current; });
  const b = autorun(() => { void status.current; });
  expect(start).toHaveBeenCalledOnce();
  a();
  expect(stop).not.toHaveBeenCalled();
  b();
  expect(stop).toHaveBeenCalledOnce();
  dispose();
});

it('delivers overlapping folder and file subscriptions exactly once to their own readers', () => {
  host.connected = true;
  host.listen.mockClear();
  const directory = vi.fn(), file = vi.fn();
  const close = watchWorkspacePath('p', 'ws', 'docs', directory, 'folder');
  const off = watchWorkspacePath('p', 'ws', 'docs/file.md', file);
  const event = { workspaceId: 'ws', update: { kind: 'changes', changes: [{ path: 'docs/file.md' }] } };
  host.listen.mock.calls[0]![2](event);
  expect(file).not.toHaveBeenCalled();
  host.listen.mock.calls[1]![2](event);
  expect(directory).toHaveBeenCalledOnce();
  expect(file).toHaveBeenCalledOnce();
  close();
  off();
  expect(host.back.size).toBe(0);
});

it('provisioning two sessions starts no Git watch, and hiding the panel releases its watch', async () => {
  const { GitWorktreeStore } = await import('../stores/git-worktree-store');
  const { DiffViewStore } = await import('../diff-view/stores/diff-view-store');
  host.connected = true;
  host.watch.mockClear();
  host.unwatch.mockClear();
  const sessions = ['a', 'b'].map(id => {
    const git = new GitWorktreeStore('p', id, null);
    const diff = new DiffViewStore(git, { pullRequests: [], currentPr: undefined, getFiles: vi.fn() });
    git.start();
    return { git, diff };
  });
  try {
    await Promise.all(sessions.map(({ git }) => git.resync()));
    expect(host.watch).not.toHaveBeenCalled();
    for (const [index, { diff }] of sessions.entries()) {
      const hide = diff.showChanges();
      expect(host.watch).toHaveBeenCalledTimes(index + 1);
      hide();
      expect(host.unwatch).toHaveBeenCalledTimes(index + 1);
    }
    expect(host.back.size).toBe(0);
  } finally {
    for (const { git, diff } of sessions) { diff.dispose(); git.dispose(); }
  }
});
