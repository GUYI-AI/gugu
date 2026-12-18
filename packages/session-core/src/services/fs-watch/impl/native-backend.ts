import { constants, open } from 'node:fs/promises';
import path from 'node:path';
import type { Scope } from '@gugu/session-wire/util';
import { daemonMonitor, type ObserveExit, type Stream } from './fsevents-daemon';
import type { WatchEvent } from '../api';
import type { WatchBackend, WatchKey, WatchOnError, WatchSink } from './backend';
import { DirectoryWatch } from './directory-watch';
import { NativeWatch, type ParcelSubscribeFn } from './native-watch';
import { buildIgnoreFilter } from './paths';

type NativeWatchBackendOptions = {
  onError?: WatchOnError;
  subscribe?: ParcelSubscribeFn;
  observeExit?: ObserveExit;
  /** 测试用:按哪个平台兑现整棵树的订阅。默认 process.platform。 */
  platform?: NodeJS.Platform;
  /** 测试用:单层目录监听。默认 DirectoryWatch(node fs.watch;macOS 上它也走 fseventsd)。 */
  directory?: (
    root: string,
    deliver: (events: WatchEvent[]) => void,
    resync: () => void,
    onError: WatchOnError
  ) => { ready(): Promise<void>; dispose(): Promise<void> };
};

/** A named Linux tree: its own Parcel subscription, or a part of its host's. */
type ParcelTree = {
  key: WatchKey;
  sink: WatchSink;
  ignored: (target: string) => boolean;
  host?: ParcelTree;
  closed: Promise<void>;
};

/** 一个按目录兑现的整棵树订阅(Linux):它下面哪些目录被单层盯着,它就收哪些目录的事件。 */
type DirectoryBackedTree = { root: string; ignored: (target: string) => boolean; sink: WatchSink };

export function nativeWatchBackend(options: NativeWatchBackendOptions = {}): WatchBackend {
  const onError = options.onError ?? (() => {});
  const monitor = options.observeExit && daemonMonitor(options.observeExit, onError);
  const activate = async (scope: Scope, open: () => Stream, sink: WatchSink) => {
    const opened = Date.now();
    const stream = scope.use(open());
    await stream.ready();
    if (!scope.disposed) monitor?.(scope, opened, sink.restart);
  };
  // @@@tree-by-directories - Linux can synthesize coarse Git updates from active directories plus nudge.
  // An explicit folder watch promises descendants, so only that named subtree gets a native recursive watch.
  const byDirectories = (options.platform ?? process.platform) === 'linux';
  const trees = new Set<DirectoryBackedTree>();
  const within = (target: string, root: string) => target === root || target.startsWith(root + path.sep);

  const forwardToTrees = (events: WatchEvent[]) => {
    for (const tree of trees) {
      const mine = events.filter((event) => within(event.path, tree.root) && !tree.ignored(event.path));
      if (mine.length > 0) tree.sink.events(mine);
    }
  };

  // @@@one-parcel-tree - Parcel keeps one inotify instance per process, and its delete handling
  // erases every subscription with the deleted path, whichever watcher or descriptor owns it.
  // A nested Parcel subscription loses its directories whenever the outer one sees them deleted,
  // so a tree inside another tree is served from the outer subscription instead.
  // Identical ignore lists filter a nested path the same way from either root for the
  // `**/`-anchored globs callers pass. Changes run one at a time: a covered subscription
  // is closed before the outer one opens, and every moved tree is restarted, so its
  // readers catch up through the normal ready and resync.
  const parcelTrees = new Set<ParcelTree>();
  let topology: Promise<unknown> = Promise.resolve();
  const serialized = <T>(step: () => Promise<T>): Promise<T> => {
    const run = topology.then(step);
    topology = run.catch(() => {});
    return run;
  };
  const sameIgnore = (a: WatchKey, b: WatchKey) => a.ignore.join('\0') === b.ignore.join('\0');
  /** Whether outer's native subscription reaches into inner's tree. */
  const reaches = (outer: ParcelTree, inner: WatchKey) => within(inner.root, outer.key.root) && !outer.ignored(inner.root);
  const hostFor = (key: WatchKey) => {
    for (const tree of parcelTrees) {
      if (tree.host || !reaches(tree, key)) continue;
      if (!sameIgnore(tree.key, key)) {
        throw new Error(`nested trees need the same ignore globs (${tree.key.root} and ${key.root})`);
      }
      return tree;
    }
    return undefined;
  };

  const subscribeTree = (key: WatchKey, sink: WatchSink, scope: Scope) => serialized(async () => {
    if (scope.disposed) return;
    const host = hostFor(key);
    const tree: ParcelTree = { key, sink, ignored: buildIgnoreFilter(key.root, key.ignore), host, closed: Promise.resolve() };
    if (host) {
      parcelTrees.add(tree);
      scope.add(() => { parcelTrees.delete(tree); });
      return;
    }
    parcelTrees.add(tree);
    const covered = [...parcelTrees].filter((other) => other !== tree && !other.host && reaches(tree, other.key));
    for (const other of covered) {
      if (!sameIgnore(key, other.key)) {
        parcelTrees.delete(tree);
        throw new Error(`nested trees need the same ignore globs (${key.root} and ${other.key.root})`);
      }
    }
    for (const other of covered) other.sink.restart();
    await Promise.all(covered.map((other) => other.closed));
    if (scope.disposed) {
      parcelTrees.delete(tree);
      return;
    }
    let closed!: () => void;
    tree.closed = new Promise<void>((resolve) => { closed = resolve; });
    // Scope cleanups run in reverse: leave the registry first, then unsubscribe, release the
    // inode, and only then let the trees this one served reopen and find their next host.
    scope.add(() => {
      closed();
      for (const other of parcelTrees) if (other.host === tree) other.sink.restart();
    });
    const guests = () => [...parcelTrees].filter((other) => other.host === tree);
    try {
      // https://github.com/parcel-bundler/watcher/issues/293
      // @parcel/watcher 2.5.6 and 2.6.0 leave a stale mapping on EINVAL, then a
      // late IN_DELETE_SELF can erase the new watch by path. Keep this inode alive
      // through unsubscribe. Remove once Parcel handles already-removed watches and
      // retires self events by descriptor.
      const root = await open(key.root, constants.O_DIRECTORY | constants.O_RDONLY | constants.O_NOFOLLOW);
      scope.add(() => root.close());
      await activate(scope, () => new NativeWatch(
        key.root, key.ignore,
        (events) => {
          sink.events(events);
          for (const guest of guests()) {
            const mine = events.filter((event) => within(event.path, guest.key.root) && !guest.ignored(event.path));
            if (mine.length > 0) guest.sink.events(mine);
            // Parcel watches a recreated directory before it reports the name, which can trail
            // the rename that restarted this reader. Catch up again once the host covers it.
            if (mine.some((event) => event.path === guest.key.root)) guest.sink.resync();
          }
        },
        () => {
          sink.resync();
          for (const guest of guests()) guest.sink.resync();
        },
        onError, options.subscribe
      ), sink);
    } catch (error) {
      parcelTrees.delete(tree);
      throw error;
    }
    scope.add(() => { parcelTrees.delete(tree); });
  });

  return {
    async subscribe(key, sink, scope) {
      // 单层订阅走 node 的 fs.watch：@parcel/watcher 只会递归,拿它做单层等于把整棵树的
      // 代价付一遍(见 DirectoryWatch 的注释)。
      if (!key.recursive) {
        // ignore 是 watch key 的一维,这里若默默丢掉,调用方拿到的是一个「声明了剪枝、
        // 实际没剪」的订阅,而且两个只差 ignore 的 key 会各开一个完全一样的句柄。
        // 单层监听目前没有实现 glob 剪枝(fs.watch 不接受 ignore),所以只能挑明。
        if (key.ignore.length > 0) {
          throw new Error(
            `non-recursive watch does not support ignore globs (${key.root}: ${key.ignore.join(', ')})`
          );
        }
        const deliver = byDirectories
          ? (events: WatchEvent[]) => {
              sink.events(events);
              forwardToTrees(events);
            }
          : sink.events;
        const directory = options.directory ?? ((...args) => new DirectoryWatch(...args));
        return activate(scope, () => directory(key.root, deliver, sink.resync, onError), sink);
      }
      if (byDirectories && key.coarse) {
        const tree: DirectoryBackedTree = {
          root: key.root,
          ignored: buildIgnoreFilter(key.root, key.ignore),
          sink,
        };
        trees.add(tree);
        scope.add(() => {
          trees.delete(tree);
        });
        return;
      }
      if (byDirectories) return subscribeTree(key, sink, scope);
      return activate(scope, () => new NativeWatch(
        key.root, key.ignore, sink.events, sink.resync, onError, options.subscribe
      ), sink);
    },
    nudge(root) {
      let honored = false;
      for (const tree of trees) {
        if (root !== undefined && !within(tree.root, root) && !within(root, tree.root)) continue;
        honored = true;
        tree.sink.resync();
      }
      return honored;
    },
  };
}
