import { mkdtemp, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import type { FSWatcher } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { DirectoryWatch } from './directory-watch';

const handles = vi.hoisted(() => [] as FSWatcher[]);
const onOpen = vi.hoisted(() => vi.fn<(handle: FSWatcher) => void>());
vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>();
  return {
    ...fs,
    watch(root: string, options: { recursive: boolean }) {
      const handle = fs.watch(root, options);
      handles.push(handle);
      onOpen(handle);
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
    const perStart = process.platform === 'darwin' ? 2 : 1;
    const first = handles[0]!;
    first.emit('change', 'change', null);
    first.emit('change', 'rename', '');
    expect(resync).toHaveBeenCalledTimes(2);
    first.close();
    await vi.waitFor(() => expect(resync).toHaveBeenCalledTimes(3), { timeout: 5000 });
    expect(failed).toHaveBeenCalledOnce();
    expect(handles).toHaveLength(2 * perStart);
    const file = join(root, 'new.txt');
    await writeFile(file, 'changed');
    await vi.waitFor(() => expect(changed.mock.calls.flat(2)).toContainEqual(expect.objectContaining({ path: file })), { timeout: 10000 });
    await watch.dispose();
    expect(failed).toHaveBeenCalledOnce();
    expect(handles).toHaveLength(2 * perStart);
  } finally {
    await watch.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

it('holds macOS readiness until the temporary directory watch closes, then receives the first edit', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gugu-watch-start-'));
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  const release = Promise.withResolvers<void>();
  const requested = vi.fn(), ready = vi.fn(), changed = vi.fn();
  handles.length = 0;
  onOpen.mockImplementation(handle => {
    if (handles.length !== 2) return;
    const close = handle.close.bind(handle);
    handle.close = () => { requested(); void release.promise.then(close); };
  });
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  const watch = new DirectoryWatch(root, changed, vi.fn(), vi.fn());
  try {
    const opening = watch.ready().then(ready);
    await vi.waitFor(() => expect(requested).toHaveBeenCalledOnce());
    expect(ready).not.toHaveBeenCalled();
    release.resolve();
    await opening;
    const file = join(root, 'first');
    await writeFile(file, 'first');
    await vi.waitFor(() => expect(changed.mock.calls.flat(2)).toContainEqual(expect.objectContaining({ path: file })));
  } finally {
    Object.defineProperty(process, 'platform', platform);
    onOpen.mockReset();
    release.resolve();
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
