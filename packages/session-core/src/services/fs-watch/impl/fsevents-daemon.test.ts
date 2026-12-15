import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { daemonMonitor, observeFseventsd, type ObserveExit } from './fsevents-daemon';
import { nativeWatchBackend } from './native-backend';
import { createWatchService } from './watch-service';
import { createScope } from '@gugu/session-wire/util';

const scope = () => createScope({ label: 'daemon' });
const stream = () => ({ ready: async () => {}, dispose: vi.fn(async () => {}) });
const observation = () => ({ stop: vi.fn(), startedAt: vi.fn<() => number | null>(() => 0) });

it.each([false, true])('keeps the initial reader when the daemon changes during open (recursive=%s)', async recursive => {
  const generation = observation();
  generation.startedAt.mockReturnValueOnce(null);
  const observeExit = vi.fn().mockReturnValueOnce(generation).mockReturnValue(observation());
  const close = vi.fn(async () => {});
  const subscribe = vi.fn(async () => ({ unsubscribe: close }));
  const directory = vi.fn(() => ({ ready: async () => {}, dispose: close }));
  const backend = nativeWatchBackend({ observeExit, subscribe, directory, platform: 'darwin' });
  const owner = scope();
  try {
    await backend.subscribe({ root: tmpdir(), recursive, coarse: false, ignore: [] },
      { events: vi.fn(), resync: vi.fn() }, owner);
    expect(recursive ? subscribe : directory).toHaveBeenCalledTimes(2);
    expect(generation.stop).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  } finally { await owner.dispose(); }
  expect(close).toHaveBeenCalledTimes(2);
});

it('shares an exit observer and discards a stream opened before the replacement was born', async () => {
  const first = observation(), second = observation();
  const observe = vi.fn<ObserveExit>().mockReturnValueOnce(first).mockReturnValue(second);
  const start = daemonMonitor(observe, vi.fn());
  const a = scope(), b = scope();
  const open = vi.fn(stream), resync = vi.fn();
  try {
    await Promise.all([start(a, open, resync), start(b, open, resync)]);
    expect(observe).toHaveBeenCalledOnce();
    second.startedAt.mockReturnValueOnce(Date.now() + 1000);
    observe.mock.calls[0]![0]();
    await vi.waitFor(() => expect(resync).toHaveBeenCalledTimes(2));
    expect(observe).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenCalledTimes(5);
    expect(first.stop).toHaveBeenCalledOnce();
    await a.dispose();
    expect(second.stop).not.toHaveBeenCalled();
  } finally { await a.dispose(); await b.dispose(); }
  expect(second.stop).toHaveBeenCalledOnce();
  for (const result of open.mock.results) expect(result.value.dispose).toHaveBeenCalledOnce();
});

it('reports an inaccessible PID once and closes the candidate without retrying', async () => {
  const fail = Object.assign(new Error('access denied'), { code: 'EPERM' });
  const denied = observation();
  denied.startedAt.mockImplementation(() => { throw fail; });
  const warn = vi.fn(), owner = scope(), open = vi.fn(stream);
  try {
    await expect(daemonMonitor(() => denied, warn)(owner, open, vi.fn())).rejects.toBe(fail);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('fseventsd'), fail);
    expect(open).toHaveBeenCalledOnce();
    expect(open.mock.results[0]!.value.dispose).toHaveBeenCalledOnce();
  } finally { await owner.dispose(); }
});

it('reports a missing native module and rejects readiness', async () => {
  const warn = vi.fn(), owner = scope();
  const start = daemonMonitor(observeFseventsd(join(tmpdir(), 'absent', 'window-controls.node')), warn);
  try {
    await expect(start(owner, stream, vi.fn())).rejects.toMatchObject({ code: 'MODULE_NOT_FOUND' });
    expect(warn).toHaveBeenCalledOnce();
  } finally { await owner.dispose(); }
});

it('releases the last reader during initial open without registering an observer afterward', async () => {
  const opened = Promise.withResolvers<void>(), blocked = Promise.withResolvers<void>();
  const observeExit = vi.fn(observation);
  const dispose = vi.fn(async () => { blocked.resolve(); });
  const service = createWatchService({ backend: nativeWatchBackend({
    observeExit, directory: () => ({ ready() { opened.resolve(); return blocked.promise; }, dispose }),
  }) });
  try {
    const reader = service.watch(tmpdir(), vi.fn(), { recursive: false });
    await opened.promise;
    await reader.release();
    await reader.ready();
    expect(dispose).toHaveBeenCalledOnce();
    expect(observeExit).not.toHaveBeenCalled();
  } finally { blocked.resolve(); await service.dispose(); }
}, 5000);

it('one stream can detach during a handover while the other streams are still opening', async () => {
  const observe = vi.fn<ObserveExit>(() => observation());
  const start = daemonMonitor(observe, vi.fn());
  const owners = [scope(), scope(), scope()];
  const gap = Promise.withResolvers<void>(), resync = vi.fn();
  let waiting = false;
  const open = vi.fn(() => ({ ...stream(), ready: () => waiting ? gap.promise : Promise.resolve() }));
  try {
    await Promise.all(owners.map(owner => start(owner, open, resync)));
    waiting = true;
    observe.mock.calls[0]![0]();
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(6));
    await owners[0]!.dispose();
    gap.resolve();
    await vi.waitFor(() => expect(resync).toHaveBeenCalledTimes(2));
    expect(observe).toHaveBeenCalledTimes(2);
  } finally {
    gap.resolve();
    await Promise.all(owners.map(owner => owner.dispose()));
  }
});
