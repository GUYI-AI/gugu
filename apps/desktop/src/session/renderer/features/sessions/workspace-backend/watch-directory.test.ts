import { autorun, observable } from 'mobx';
import { expect, it, vi } from 'vitest';
import { watchWorkspacePath, whileObserved } from './watch-directory';

const host = vi.hoisted(() => ({
  connected: false,
  listen: vi.fn(() => vi.fn()),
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
  workspaceEvents: { emit: host.emit },
  workspaceRpc: () => ({ files: host }),
}));

it('owns one remote topic through reconnects and does not reopen a released file', async () => {
  const open = () => watchWorkspacePath('project', 'workspace', 'note.md');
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
  expect(host.emit).toHaveBeenCalledTimes(2);
  last();
  expect(host.unwatch).toHaveBeenCalledExactlyOnceWith('project', id);
  expect(host.listen.mock.results[0]!.value).toHaveBeenCalledOnce();
  expect(host.back.size).toBe(0);
  await reconnect();
  expect(host.watch).toHaveBeenCalledTimes(2);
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
