import { statSync } from 'node:fs';
import { Emitter } from '@gugu/session-shared';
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

type WatchChannel = {
  events: Emitter<WatchEvent[]>;
  resync: Emitter<void>;
};

export function createWatchService(options: CreateWatchServiceOptions): IWatchService {
  const serviceScope = options.scope
    ? options.scope.child('fs-watch-service')
    : createScope({ label: 'fs-watch-service' });
  const consumers = new Set<Scope>();
  let disposed = false;

  // A Linux recursive watcher is shared by path inside the native library. Finish
  // closing the old stream before a parent notifies readers to acquire its replacement.
  const roots = new Map<string, Set<WatchKey>>();
  const deliver = async (events: Emitter<WatchEvent[]>, batch: WatchEvent[]) => {
    const stale = new Set<WatchKey>();
    for (const event of batch) {
      if (event.kind === 'update') continue;
      for (const key of roots.get(event.path) ?? []) stale.add(key);
    }
    if (stale.size) await Promise.all([...stale].map(key => channels.invalidate(key)));
    events.emit(batch);
  };

  const channels = createManagedSource<WatchKey, WatchChannel>({
    key: watchKey,
    scope: serviceScope,
    label: 'channels',
    graceMs: options.graceMs ?? 0,
    onError: (error, key) => options.onError?.(`watch ${key}`, error),
    create: async (key, scope) => {
      if (process.platform === 'linux' && key.recursive && !key.coarse) {
        const keys = roots.get(key.root) ?? new Set<WatchKey>();
        roots.set(key.root, keys);
        keys.add(key);
        scope.add(() => {
          keys.delete(key);
          if (!keys.size) roots.delete(key.root);
        });
      }
      const events = new Emitter<WatchEvent[]>();
      const resync = new Emitter<void>();
      scope.add(() => {
        events.clear();
        resync.clear();
      });
      await options.backend.subscribe(
        key,
        {
          events: batch => {
            if (key.recursive || !roots.size) events.emit(batch);
            else void deliver(events, batch).catch(error => options.onError?.('renew watched directory', error));
          },
          resync: () => resync.emit(),
        },
        scope
      );
      return { events, resync };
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
      const ready = lease.ready().then((channel) => {
        if (released || consumerScope.disposed) return;
        consumerScope.add(
          channel.events.subscribe(
            withDebounce(onEvents, watchOptions.debounceMs ?? 0, consumerScope)
          )
        );
        if (watchOptions.onResync)
          consumerScope.add(channel.resync.subscribe(watchOptions.onResync));
      });

      return {
        ready: () => ready,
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
  // Both the process topic and the worker's native handle must distinguish a replacement at the same path.
  const path = realpathOrResolve(root);
  const stat = statSync(path, { throwIfNoEntry: false });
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
