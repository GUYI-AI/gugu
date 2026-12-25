import { readdirSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createScope } from '@gugu/session-wire/util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WatchEvent } from '../api';
import type { WatchKey, WatchSink } from './backend';
import { nativeWatchBackend } from './native-backend';
import { createWatchService } from './watch-service';

/** 一个 sink:记下收到的事件和 resync 次数。 */
function recordingSink() {
  const events: WatchEvent[] = [];
  let resyncs = 0;
  const sink: WatchSink = {
    restart() { throw new Error('Unexpected restart'); },
    fail(error) { throw error; },
    events: (batch) => {
      events.push(...batch);
    },
    resync: () => {
      resyncs += 1;
    },
  };
  return { sink, events, resyncs: () => resyncs };
}

/**
 * 单层目录监听由测试扮演:按目录记下 deliver,由用例按 inotify 的报法交事件。真 fs.watch 在 macOS 上也走 fseventsd,
 * 负载下晚几分钟或干脆不送(#7371),而这里判的是「整棵树的订阅收哪些目录的事件」,不是投递。
 */
function directoryWatches() {
  const byRoot = new Map<string, (events: WatchEvent[]) => void>();
  return {
    directory: (root: string, deliver: (events: WatchEvent[]) => void) => {
      byRoot.set(root, deliver);
      return { ready: async () => {}, dispose: async () => void byRoot.delete(root) };
    },
    /** inotify 在那个目录上报了一个名字。 */
    saw: (dir: string, event: WatchEvent) => byRoot.get(dir)!([event]),
  };
}


const key = (root: string, over: Partial<WatchKey> = {}): WatchKey => ({ root, ignore: [], recursive: true, coarse: false, ...over });

describe('nativeWatchBackend on a one-watch-per-directory platform', () => {
  let root: string;
  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), 'gugu-tree-by-dirs-')));
    await mkdir(path.join(root, 'dist'), { recursive: true });
    await mkdir(path.join(root, 'node_modules', 'x'), { recursive: true });
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it.runIf(process.platform === 'linux')('holds the deleted inode through native unsubscribe and closes it with the scope', async () => {
    const dir = path.join(root, 'dist');
    const { dev, ino } = statSync(dir);
    const held = () => readdirSync('/proc/self/fd').filter(fd => {
      const stat = statSync('/proc/self/fd/' + fd, { throwIfNoEntry: false });
      return stat?.dev === dev && stat.ino === ino;
    }).length;
    const counts: number[] = [];
    const backend = nativeWatchBackend({ subscribe: async () => ({
      unsubscribe: async () => {
        await Promise.resolve();
        counts.push(held());
      },
    }) });
    const scope = createScope({ label: 'test' });
    try {
      await backend.subscribe(key(dir), recordingSink().sink, scope);
      await rmdir(dir);
      await mkdir(dir);
    } finally { await scope.dispose(); }
    expect(counts).toEqual([1]);
    expect(held()).toBe(0);
  });

  it('a whole-tree subscription hears the directories someone watches, minus its own ignores', async () => {
    const watches = directoryWatches();
    const backend = nativeWatchBackend({
      platform: 'linux',
      directory: watches.directory,
      // 一个目录一个 watch 的平台上,整棵树的订阅不开递归监听(父提交的递归监听会看见没人盯着的 deep/)。
      subscribe: async () => {
        throw new Error('a whole-tree subscription opened a recursive watch');
      },
    });
    const scope = createScope({ label: 'test' });
    const feed = recordingSink();
    const git = recordingSink();
    await backend.subscribe(key(root, { ignore: ['**/node_modules/**'], coarse: true }), feed.sink, scope);
    await backend.subscribe(key(root, { ignore: ['dist/**'], coarse: true }), git.sink, scope);
    // 打开着的文件所在的目录:dist/ 与 node_modules/x
    const dist = path.join(root, 'dist');
    const x = path.join(root, 'node_modules', 'x');
    await backend.subscribe(key(dist, { recursive: false }), recordingSink().sink, scope);
    await backend.subscribe(key(x, { recursive: false }), recordingSink().sink, scope);

    const outTxt = path.join(dist, 'out.txt');
    const iJs = path.join(x, 'i.js');
    watches.saw(dist, { kind: 'create', path: outTxt });
    watches.saw(x, { kind: 'create', path: iJs });

    expect(feed.events).toEqual([{ kind: 'create', path: outTxt }]);
    expect(git.events).toEqual([{ kind: 'create', path: iJs }]);
    await scope.dispose();
  });

  it('nudge reaches only the coarse whole-tree subscriptions under the root', async () => {
    const backend = nativeWatchBackend({ platform: 'linux', subscribe: async () => ({ unsubscribe: async () => {} }) });
    const scope = createScope({ label: 'test' });
    const feed = recordingSink();
    const git = recordingSink();
    const elsewhere = recordingSink();
    await backend.subscribe(key(root), feed.sink, scope);
    await backend.subscribe(key(root, { coarse: true }), git.sink, scope);
    await backend.subscribe(key(path.join(tmpdir(), 'gugu-not-this-root'), { coarse: true }), elsewhere.sink, scope);

    expect(await backend.nudge?.(root)).toBe(true);
    expect([feed.resyncs(), git.resyncs(), elsewhere.resyncs()]).toEqual([0, 1, 0]);
    expect(await backend.nudge?.()).toBe(true);
    expect([feed.resyncs(), git.resyncs(), elsewhere.resyncs()]).toEqual([0, 2, 1]);
    // 这个根下面没有按目录兑现的订阅:什么都不缺,调用方别跟着做重活。
    expect(await backend.nudge?.(path.join(tmpdir(), 'gugu-nobody-here'))).toBe(false);
    await scope.dispose();
  });

  // 一个根就看得到整棵树的平台:nudge 从不兑现,调用方因此什么都不多做(与改动前逐字一致)。
  it('never honors a nudge on a platform whose one root sees the whole tree', async () => {
    const backend = nativeWatchBackend({ platform: 'darwin', subscribe: async () => ({ unsubscribe: async () => {} }) });
    const scope = createScope({ label: 'test' });
    await backend.subscribe(key(root, { coarse: true }), recordingSink().sink, scope);
    expect(await backend.nudge?.(root)).toBe(false);
    await scope.dispose();
  });
});

/** Parcel stand-in: one entry per subscribe call, and a log of subscribe/unsubscribe in order. */
function parcelTrees() {
  const log: string[] = [];
  const live = new Map<string, (err: Error | null, events: Array<{ type: 'create' | 'update' | 'delete'; path: string }>) => void>();
  const subscribe = async (dir: string, deliver: (err: Error | null, events: Array<{ type: 'create' | 'update' | 'delete'; path: string }>) => void) => {
    log.push('open ' + path.basename(dir));
    live.set(dir, deliver);
    return { unsubscribe: async () => { live.delete(dir); log.push('close ' + path.basename(dir)); } };
  };
  return { log, live, subscribe: subscribe as never };
}

describe.runIf(process.platform === 'linux')('one Parcel subscription per outermost Linux tree', () => {
  let root: string, inner: string;
  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), 'gugu-parcel-trees-')));
    inner = path.join(root, 'docs');
    await mkdir(path.join(inner, 'sub'), { recursive: true });
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const reader = () => {
    const heard: string[] = [];
    return { heard, onEvents: (events: WatchEvent[]) => heard.push(...events.map(event => path.relative(root, event.path))), onResync: () => heard.push('resync') };
  };

  it('serves a nested tree from the outer subscription, events and resyncs filtered to its root', async () => {
    const parcel = parcelTrees();
    const service = createWatchService({ backend: nativeWatchBackend({ platform: 'linux', subscribe: parcel.subscribe }) });
    const outer = reader(), nested = reader();
    try {
      const a = service.watch(root, outer.onEvents, { onResync: outer.onResync });
      await a.ready();
      const b = service.watch(inner, nested.onEvents, { onResync: nested.onResync });
      await b.ready();
      expect(parcel.log).toEqual(['open ' + path.basename(root)]);
      parcel.live.get(root)!(null, [{ type: 'create', path: path.join(root, 'top.md') }, { type: 'create', path: path.join(inner, 'sub', 'a.md') }]);
      expect(outer.heard).toEqual(['top.md', 'docs/sub/a.md']);
      expect(nested.heard).toEqual(['docs/sub/a.md']);
      parcel.live.get(root)!(new Error('File system must be re-scanned'), []);
      await vi.waitFor(() => expect(nested.heard.at(-1)).toBe('resync'));
      expect(outer.heard.at(-1)).toBe('resync');
    } finally { await service.dispose(); }
    expect(parcel.live.size).toBe(0);
  });

  it('closes a nested subscription before its new outer tree opens, then the nested readers resync', async () => {
    const parcel = parcelTrees();
    const service = createWatchService({ backend: nativeWatchBackend({ platform: 'linux', subscribe: parcel.subscribe }) });
    const nested = reader();
    try {
      const b = service.watch(inner, nested.onEvents, { onResync: () => { nested.onResync(); parcel.log.push('nested resync'); } });
      await b.ready();
      parcel.live.get(inner)!(null, [{ type: 'create', path: path.join(inner, 'before.md') }]);
      const a = service.watch(root, () => {});
      await a.ready();
      await vi.waitFor(() => expect(parcel.log).toContain('nested resync'));
      expect(parcel.log).toEqual(['open docs', 'close docs', 'open ' + path.basename(root), 'nested resync']);
      expect([...parcel.live.keys()]).toEqual([root]);
      parcel.live.get(root)!(null, [{ type: 'update', path: path.join(inner, 'after.md') }]);
      expect(nested.heard).toEqual(['docs/before.md', 'resync', 'docs/after.md']);
    } finally { await service.dispose(); }
  });

  it('gives a nested tree its own subscription after the outer one closes, then its readers resync', async () => {
    const parcel = parcelTrees();
    const service = createWatchService({ backend: nativeWatchBackend({ platform: 'linux', subscribe: parcel.subscribe }) });
    const nested = reader();
    try {
      const a = service.watch(root, () => {});
      await a.ready();
      const b = service.watch(inner, nested.onEvents, { onResync: () => { nested.onResync(); parcel.log.push('nested resync'); } });
      await b.ready();
      await a.release();
      await vi.waitFor(() => expect(parcel.log).toContain('nested resync'));
      expect(parcel.log).toEqual(['open ' + path.basename(root), 'close ' + path.basename(root), 'open docs', 'nested resync']);
      parcel.live.get(inner)!(null, [{ type: 'update', path: path.join(inner, 'after.md') }]);
      expect(nested.heard).toEqual(['resync', 'docs/after.md']);
    } finally { await service.dispose(); }
    expect(parcel.live.size).toBe(0);
  });

  it('resyncs a nested tree once the outer tree reports its root, after Parcel watches it again', async () => {
    const parcel = parcelTrees();
    const service = createWatchService({ backend: nativeWatchBackend({ platform: 'linux', subscribe: parcel.subscribe }) });
    const nested = reader();
    try {
      await service.watch(root, () => {}).ready();
      await service.watch(inner, nested.onEvents, { onResync: nested.onResync }).ready();
      parcel.live.get(root)!(null, [{ type: 'update', path: inner }, { type: 'create', path: path.join(inner, 'a.md') }]);
      parcel.live.get(root)!(null, [{ type: 'create', path: path.join(inner, 'b.md') }]);
      expect(nested.heard).toEqual(['docs', 'docs/a.md', 'resync', 'docs/b.md']);
    } finally { await service.dispose(); }
  });

  it('refuses nested trees whose ignore globs differ instead of opening overlapping subscriptions', async () => {
    const parcel = parcelTrees();
    const backend = nativeWatchBackend({ platform: 'linux', subscribe: parcel.subscribe });
    const scope = createScope({ label: 'test' });
    try {
      await backend.subscribe(key(root, { ignore: ['**/node_modules/**'] }), recordingSink().sink, scope);
      await expect(backend.subscribe(key(inner), recordingSink().sink, scope)).rejects.toThrow(/same ignore globs/);
      // A tree inside the outer tree's ignored part never overlaps it.
      const hidden = path.join(root, 'node_modules', 'pkg');
      await mkdir(hidden, { recursive: true });
      await backend.subscribe(key(hidden), recordingSink().sink, scope);
      expect(parcel.log).toEqual(['open ' + path.basename(root), 'open pkg']);
    } finally { await scope.dispose(); }
  });
});
