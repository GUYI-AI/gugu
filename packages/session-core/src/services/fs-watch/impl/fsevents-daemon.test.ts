import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { observeFseventsd, type ObserveExit } from './fsevents-daemon';
import { nativeWatchBackend } from './native-backend';
import { createWatchService } from './watch-service';

const stream = () => ({ ready: async () => {}, dispose: vi.fn(async () => {}) });
const observation = (birth = 1) => ({ stop: vi.fn(), startedAt: vi.fn<() => number | null>(() => birth) });

function fixture(observeExit: ObserveExit, directory = vi.fn(stream)) {
  const warn = vi.fn();
  const subscribe = vi.fn(async () => ({ unsubscribe: directory().dispose }));
  const backend = nativeWatchBackend({ platform: 'darwin', onError: warn, observeExit, subscribe, directory });
  const service = createWatchService({ backend });
  const watch = (recursive = false, onResync = vi.fn(), onError = vi.fn()) =>
    service.watch(tmpdir(), vi.fn(), { recursive, onResync, onError });
  return { warn, directory, watch, dispose: () => service.dispose() };
}

it.each([false, true])('replaces an opening stream when the daemon exits during registration (recursive=%s)', async recursive => {
  const gone = observation();
  gone.startedAt.mockReturnValue(null);
  const observe = vi.fn<ObserveExit>(() => observation()).mockReturnValueOnce(gone);
  const f = fixture(observe);
  try {
    const reader = f.watch(recursive);
    await reader.ready();
    expect(gone.stop).toHaveBeenCalledOnce();
    expect(f.directory).toHaveBeenCalledTimes(2);
    expect(f.directory.mock.results[0]!.value.dispose).toHaveBeenCalledOnce();
    await reader.release();
    expect(f.directory.mock.results[1]!.value.dispose).toHaveBeenCalledOnce();
  } finally { await f.dispose(); }
});

it('bounds a missing birth time and reports the failed open', async () => {
  const observe = vi.fn<ObserveExit>(() => ({ stop: vi.fn(), startedAt: () => null }));
  const f = fixture(observe);
  try {
    await expect(f.watch().ready()).rejects.toThrow('disappeared twice');
    expect(observe).toHaveBeenCalledTimes(2);
    expect(f.warn).toHaveBeenCalledOnce();
    for (const result of observe.mock.results) expect(result.value.stop).toHaveBeenCalledOnce();
  } finally { await f.dispose(); }
});

it('retires a reused PID and ignores the delayed exit of its previous incarnation', async () => {
  const first = observation();
  const observe = vi.fn<ObserveExit>(() => observation(2)).mockReturnValueOnce(first);
  const f = fixture(observe);
  const resync = vi.fn();
  try {
    const a = f.watch(false, resync);
    await a.ready();
    first.startedAt.mockReturnValue(2);
    const b = f.watch(true);
    await b.ready();
    await a.ready();
    expect(first.stop).toHaveBeenCalledOnce();
    expect(resync).toHaveBeenCalledOnce();
    const count = f.directory.mock.calls.length;
    observe.mock.calls[0]![0]();
    await a.ready();
    expect(f.directory).toHaveBeenCalledTimes(count);
  } finally { await f.dispose(); }
});

it('holds late readers behind a shared close, and last release waits for it', async () => {
  const gate = Promise.withResolvers<void>();
  const close = vi.fn(() => gate.promise);
  const observe = vi.fn<ObserveExit>(() => observation());
  const f = fixture(observe, vi.fn(stream).mockReturnValueOnce({ ready: async () => {}, dispose: close }));
  try {
    const a = f.watch();
    await a.ready();
    observe.mock.calls[0]![0]();
    const b = f.watch();
    const seen = vi.fn();
    const ready = b.ready().then(seen, () => {});
    await a.release();
    const released = vi.fn();
    const done = b.release().then(released);
    await new Promise(resolve => setImmediate(resolve));
    expect(close).toHaveBeenCalledOnce();
    expect(seen).not.toHaveBeenCalled();
    expect(released).not.toHaveBeenCalled();
    gate.resolve();
    await Promise.all([ready, done]);
    expect(f.directory).toHaveBeenCalledOnce();
  } finally { gate.resolve(); await f.dispose(); }
});

it('rejects all readers and reports a permission error without trying another registration', async () => {
  const denied = Object.assign(new Error('permission denied'), { code: 'EPERM' });
  const observe = vi.fn<ObserveExit>(() => { throw denied; }).mockReturnValueOnce(observation());
  const f = fixture(observe);
  const error = vi.fn();
  try {
    const a = f.watch(false, vi.fn(), error);
    await a.ready();
    observe.mock.calls[0]![0]();
    const b = f.watch();
    await expect(b.ready()).rejects.toBe(denied);
    await expect(a.ready()).rejects.toBe(denied);
    expect(error).toHaveBeenCalledExactlyOnceWith(denied);
    expect(f.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('fseventsd'), denied);
    expect(observe).toHaveBeenCalledTimes(2);
  } finally { await f.dispose(); }
});

it('closes a candidate when the native module is missing', async () => {
  const f = fixture(observeFseventsd(join(tmpdir(), 'absent', 'window-controls.node')));
  try {
    await expect(f.watch().ready()).rejects.toMatchObject({ code: 'MODULE_NOT_FOUND' });
    expect(f.warn).toHaveBeenCalledOnce();
    expect(f.directory.mock.results[0]!.value.dispose).toHaveBeenCalledOnce();
  } finally { await f.dispose(); }
});

it.each(['gone', 'denied'])('ignores queued exits from an incomplete registration (%s)', async reason => {
  const failed = observation();
  const denied = Object.assign(new Error('permission denied'), { code: 'EPERM' });
  if (reason === 'gone') failed.startedAt.mockReturnValue(null);
  else failed.startedAt.mockImplementation(() => { throw denied; });
  const observe = vi.fn<ObserveExit>(() => observation()).mockReturnValueOnce(failed);
  const f = fixture(observe);
  try {
    const first = f.watch();
    if (reason === 'denied') await expect(first.ready()).rejects.toBe(denied);
    else await first.ready();
    const peer = f.watch(true);
    await peer.ready();
    const opens = f.directory.mock.calls.length;
    expect(failed.stop).toHaveBeenCalledOnce();
    expect(observe.mock.calls[0]![0]).not.toThrow();
    await peer.ready();
    expect(f.directory).toHaveBeenCalledTimes(opens);
    expect(observe.mock.results.at(-1)!.value.stop).not.toHaveBeenCalled();
  } finally { await f.dispose(); }
});
