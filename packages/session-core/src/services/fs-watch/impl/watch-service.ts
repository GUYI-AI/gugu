import { statSync } from 'node:fs';
import { dirname } from 'node:path';
import { WatchStream } from './watch-stream';
import { createManagedSource, createScope, type Scope } from '@gugu/session-wire/util';
import type { IWatchService, WatchEvent } from '../api';
import type { WatchBackend, WatchKey, WatchOnError } from './backend';
import { realpathOrResolve } from './paths';

type CreateWatchServiceOptions = {
  backend: WatchBackend;
  scope?: Scope;
  graceMs?: number;
  onError?: WatchOnError;
};

export function createWatchService(options: CreateWatchServiceOptions): IWatchService {
  const serviceScope = options.scope
    ? options.scope.child('fs-watch-service')
    : createScope({ label: 'fs-watch-service' });
  const consumers = new Set<Scope>();
  let disposed = false;

  // Only the owner of the native streams handles a name change. Replaying it
  // after IPC or consumer batching could close a replacement that is already live.
  const treesByName = new Map<string, Set<WatchStream>>();
  const renamed = (batch: WatchEvent[]) => {
    const stale = new Set<WatchStream>();
    for (const event of batch) {
      if (event.kind === 'update') continue;
      for (const stream of treesByName.get(event.path) ?? []) stale.add(stream);
    }
    for (const stream of stale) stream.restart();
  };

  const channels = createManagedSource<WatchKey, WatchStream>({
    key: watchKey,
    scope: serviceScope,
    label: 'channels',
    graceMs: options.graceMs ?? 0,
    onError: (error, key) => options.onError?.(`watch ${key}`, error),
    create: async (key, scope) => {
      const linux = process.platform === 'linux' && !options.backend.confirmReady;
      const stream = new WatchStream(scope, key, options.backend, linux && !key.recursive ? renamed : undefined, options.onError);
      if (linux && key.recursive && !key.coarse) {
        // Moving an ancestor also detaches the subtree. Index the names that
        // existing parent watches may report, without opening any extra watches.
        for (let name = key.root; name !== dirname(name); name = dirname(name)) {
          const active = treesByName.get(name) ?? new Set<WatchStream>();
          treesByName.set(name, active);
          active.add(stream);
          scope.add(() => {
            active.delete(stream);
            if (!active.size) treesByName.delete(name);
          });
        }
      }
      return stream;
    },
  });

  return {
    watch(root, onEvents, watchOptions = {}) {
      if (disposed || serviceScope.disposed) throw new Error('FsWatchService disposed');

      const key = normalizeWatchKey(root, watchOptions.ignore, watchOptions.recursive ?? true, watchOptions.coarse ?? false);
      const lease = channels.acquire(key);
      const consumerScope = serviceScope.child('consumer');
      consumers.add(consumerScope);
      consumerScope.add(() => {
        consumers.delete(consumerScope);
      });

      let released = false;
      const attached = lease.ready().then((channel) => {
        if (released || consumerScope.disposed) return;
        consumerScope.add(
          channel.events.subscribe(
            withDebounce(onEvents, watchOptions.debounceMs ?? 0, consumerScope)
          )
        );
        if (watchOptions.onResync)
          consumerScope.add(channel.resync.subscribe(watchOptions.onResync));
        if (watchOptions.onError) consumerScope.add(channel.errors.subscribe(watchOptions.onError));
        return channel;
      });

      return {
        ready: async () => (await attached)?.ready(),
        release: async () => {
          if (released) return;
          released = true;
          await consumerScope.dispose();
          await lease.release();
        },
      };
    },
    async nudge(root) {
      if (disposed) return false;
      return (await options.backend.nudge?.(root === undefined ? undefined : realpathOrResolve(root))) ?? false;
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      const activeConsumers = [...consumers];
      consumers.clear();
      await Promise.allSettled(activeConsumers.map((consumer) => consumer.dispose()));
      await channels.dispose();
      await options.backend.dispose?.();
      await serviceScope.dispose();
    },
  };
}

function normalizeWatchKey(
  root: string,
  ignore: string[] | undefined,
  recursive: boolean,
  coarse: boolean
): WatchKey {
  // Explicit Linux subtrees have a stable name. The stream owns the change of
  // inode so a new reader must join the same close before acquiring its replacement.
  const path = realpathOrResolve(root);
  const namedTree = process.platform === 'linux' && recursive && !coarse;
  const stat = namedTree ? undefined : statSync(path, { throwIfNoEntry: false });
  return {
    root: path,
    ...(stat && { identity: stat.dev + ':' + stat.ino }),
    ignore: [...(ignore ?? [])].sort(),
    recursive,
    // 单层订阅没有「粗粒度」可言:归一成 false,免得同一个目录开出两个句柄。
    coarse: recursive && coarse,
  };
}

function watchKey(key: WatchKey): string {
  return JSON.stringify(key);
}

function withDebounce(
  onEvents: (events: WatchEvent[]) => void,
  debounceMs: number,
  scope: Scope
): (events: WatchEvent[]) => void {
  if (debounceMs <= 0) return onEvents;

  let pending: WatchEvent[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clear = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    pending = [];
  };
  scope.add(clear);

  return (events) => {
    pending.push(...events);
    if (timer) return;

    timer = setTimeout(() => {
      timer = null;
      const batch = pending;
      pending = [];
      if (batch.length > 0) onEvents(batch);
    }, debounceMs);
  };
}
