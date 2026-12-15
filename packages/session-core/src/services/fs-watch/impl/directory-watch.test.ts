import { mkdtemp, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import type { FSWatcher } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createScope } from '@gugu/session-wire/util';
import { DirectoryWatch } from './directory-watch';
import { observeFseventsd } from './fsevents-daemon';
import { nativeWatchBackend } from './native-backend';

const handles = vi.hoisted(() => [] as FSWatcher[]);
vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>();
  return {
    ...fs,
    watch(root: string, options: { recursive: boolean }) {
      const handle = fs.watch(root, options);
      handles.push(handle);
      return handle;
    },
  };
});

it('reports an unexpected close, reattaches once, resyncs and receives the next edit', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gugu-closed-watch-'));
  const changed = vi.fn(), resync = vi.fn(), failed = vi.fn();
  handles.length = 0;
  const watch = new DirectoryWatch(root, changed, resync, failed);
  try {
    await watch.ready();
    const first = handles[0]!;
    first.emit('change', 'change', null);
    first.emit('change', 'rename', '');
    expect(resync).toHaveBeenCalledTimes(2);
    first.close();
    await vi.waitFor(() => expect(resync).toHaveBeenCalledTimes(3), { timeout: 5000 });
    expect(failed).toHaveBeenCalledOnce();
    expect(handles).toHaveLength(2);
    const file = join(root, 'new.txt');
    await writeFile(file, 'changed');
    await vi.waitFor(() => expect(changed.mock.calls.flat(2)).toContainEqual(expect.objectContaining({ path: file })), { timeout: 10000 });
    await watch.dispose();
    expect(failed).toHaveBeenCalledOnce();
    expect(handles).toHaveLength(2);
  } finally {
    await watch.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

it.runIf(process.platform === 'linux')('follows the original directory name after a move, ignoring the moved inode', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gugu-moved-watch-'));
  const dir = join(root, 'docs'), moved = join(root, 'moved');
  await mkdir(dir);
  const changed = vi.fn(), resync = vi.fn();
  const watch = new DirectoryWatch(dir, changed, resync, vi.fn());
  try {
    await watch.ready();
    await rename(dir, moved);
    await mkdir(dir);
    await vi.waitFor(() => expect(resync).toHaveBeenCalled(), { timeout: 5000 });
    await writeFile(join(moved, 'old.txt'), 'old');
    await writeFile(join(dir, 'new.txt'), 'new');
    await vi.waitFor(() => expect(changed.mock.calls.flat(2)).toContainEqual(expect.objectContaining({ path: join(dir, 'new.txt') })));
    expect(changed.mock.calls.flat(2)).not.toContainEqual(expect.objectContaining({ path: join(dir, 'old.txt') }));
  } finally {
    await watch.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

it('shares the daemon observer, rebuilds shallow and recursive streams and releases the last observer', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gugu-daemon-'));
  const scope = createScope({ label: 'daemon' });
  const shallow = scope.child('directory');
  const observeExit = vi.fn((_exit: () => void) => vi.fn());
  const unsubscribe = vi.fn(async () => {});
  const subscribe = vi.fn(async () => ({ unsubscribe }));
  const onError = vi.fn();
  const backend = nativeWatchBackend({ platform: 'darwin', observeExit, subscribe, onError });
  const directory = { events: vi.fn(), resync: vi.fn() };
  const tree = { events: vi.fn(), resync: vi.fn() };
  const key = { root, recursive: false, coarse: false, ignore: [] };
  handles.length = 0;
  try {
    expect(observeExit).not.toHaveBeenCalled();
    await backend.subscribe(key, directory, shallow);
    await backend.subscribe({ ...key, recursive: true }, tree, scope);
    expect(observeExit).toHaveBeenCalledOnce();
    const firstExit = observeExit.mock.calls[0]![0];
    firstExit();
    expect(observeExit.mock.results[0]!.value).toHaveBeenCalledOnce();
    await vi.waitFor(() => {
      expect(directory.resync).toHaveBeenCalledOnce();
      expect(tree.resync).toHaveBeenCalledOnce();
    }, { timeout: 5000 });
    expect(observeExit).toHaveBeenCalledTimes(2);
    expect(handles).toHaveLength(2);
    expect(subscribe).toHaveBeenCalledTimes(2);
    expect(unsubscribe).toHaveBeenCalledOnce();
    handles[0]!.emit('change', 'change', 'old');
    handles[1]!.emit('change', 'change', 'new');
    expect(directory.events).toHaveBeenCalledExactlyOnceWith([{ kind: 'update', path: join(root, 'new') }]);
    await shallow.dispose();
    firstExit(); // A queued callback cannot retire the new observer.
    expect(observeExit.mock.results[1]!.value).not.toHaveBeenCalled();
    observeExit.mock.calls[1]![0]();
    await vi.waitFor(() => expect(tree.resync).toHaveBeenCalledTimes(2), { timeout: 5000 });
    expect(handles).toHaveLength(2);
    expect(onError).not.toHaveBeenCalled();
  } finally {
    await scope.dispose();
    await rm(root, { recursive: true, force: true });
  }
  expect(observeExit).toHaveBeenCalledTimes(3);
  for (const result of observeExit.mock.results) expect(result.value).toHaveBeenCalledOnce();
  expect(unsubscribe).toHaveBeenCalledTimes(3);
});

it('reports a missing native module through the worker diagnostic while the directory is readable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gugu-no-addon-'));
  const scope = createScope({ label: 'missing addon' });
  const onError = vi.fn();
  const backend = nativeWatchBackend({ observeExit: observeFseventsd(join(root, 'window-controls.node')), onError });
  try {
    await backend.subscribe({ root, recursive: false, coarse: false, ignore: [] }, { events: vi.fn(), resync: vi.fn() }, scope);
    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('fseventsd'), expect.objectContaining({ code: 'MODULE_NOT_FOUND' }));
  } finally {
    await scope.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
