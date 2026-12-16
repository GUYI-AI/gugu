import { keyId } from './watch-key-id';
import { createEventStreamHost } from '@gugu/session-wire';
import { createController, type Controller } from '@gugu/session-wire/api';
import type { Scope } from '@gugu/session-wire/util';
import { fsWatchContract, type FsWatchKey } from '../api';
import type { IWatchService, WatchHandle } from '../api';
import type { ObserveExit } from './fsevents-daemon';
import { nativeWatchBackend } from './native-backend';
import { createWatchService } from './watch-service';

type CreateFsWatchControllerOptions = {
  scope: Scope;
  onError?: (context: string, error: unknown) => void;
  service?: IWatchService;
  observeExit?: ObserveExit;
};

type ActiveWatch = {
  handle: WatchHandle;
};

export function createFsWatchController(options: CreateFsWatchControllerOptions): Controller {
  const activeWatches = new Map<string, ActiveWatch>();
  const events = createEventStreamHost(fsWatchContract.events, {
    onActive: (key) => {
      void activateWatch(key);
    },
    onIdle: (key) => {
      void releaseWatch(key);
    },
  });
  const service =
    options.service ??
    createWatchService({
      backend: nativeWatchBackend({ onError: options.onError, observeExit: options.observeExit }),
      scope: options.scope,
      onError: options.onError,
    });

  options.scope.add(async () => {
    events.dispose();
    await Promise.allSettled([...activeWatches.values()].map((watch) => watch.handle.release()));
    activeWatches.clear();
    await service.dispose();
  });

  return createController(fsWatchContract, {
    events,
    ready: async key => {
      const current = activeWatches.get(keyId(key));
      if (!current) throw new Error('Watch no longer active');
      try {
        await current.handle.ready();
        return { kind: 'ready' as const };
      } catch (error) {
        return watchError(error, key);
      }
    },
    nudge: ({ root }) => service.nudge(root),
  });

  async function activateWatch(key: FsWatchKey): Promise<void> {
    const id = keyId(key);
    if (activeWatches.has(id)) return;

    let watch: ActiveWatch | undefined;
    try {
      const handle = service.watch(
        key.root,
        (batch) => events.emit(key, { kind: 'events', events: batch }),
        {
          ignore: key.ignore,
          // key 的每一个维度都必须原样过界:这里漏一个,worker 侧就会按默认值另开一种订阅,
          // 而调用方拿到的 handle 看不出差别 —— recursive 漏传时单层监听会变成整根递归。
          recursive: key.recursive,
          coarse: key.coarse,
          onResync: () => events.emit(key, { kind: 'resync' }),
          onError: error => {
            if (activeWatches.get(id) === watch) events.emit(key, watchError(error, key));
          },
        }
      );
      watch = { handle };
      activeWatches.set(id, watch);

      await handle.ready();
      if (activeWatches.get(id) === watch) events.emit(key, { kind: 'ready' });
    } catch (error) {
      if (!watch || activeWatches.get(id) === watch) {
        if (watch) activeWatches.delete(id);
        events.emit(key, watchError(error, key));
      }
      try {
        await watch?.handle.release();
      } catch (releaseError) {
        options.onError?.(`release failed watch ${id}`, releaseError);
      }
      options.onError?.(`watch ${keyId(key)}`, error);
    }
  }

  async function releaseWatch(key: FsWatchKey): Promise<void> {
    const id = keyId(key);
    const watch = activeWatches.get(id);
    if (!watch) return;
    activeWatches.delete(id);
    try {
      await watch.handle.release();
    } catch (error) {
      options.onError?.(`release watch ${id}`, error);
    }
  }
}

function watchError(error: unknown, key: FsWatchKey) {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  const message = error instanceof Error ? error.message : `Failed to watch ${key.root}: ${String(error)}`;
  return { kind: 'error' as const, message, ...(typeof code === 'string' ? { code } : {}) };
}
