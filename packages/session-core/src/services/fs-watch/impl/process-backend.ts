import { keyId } from './watch-key-id';
import { eventFromUpdate } from '@gugu/session-wire';
import type { ProcessHost } from '@gugu/session-wire/process';
import type { Scope } from '@gugu/session-wire/util';
import { lazyWorker } from '@gugu/session-wire/worker';
import { fsWatchContract, type FsWatchStreamEvent } from '../api';
import type { WatchBackend, WatchOnError } from './backend';

type ProcessWatchBackendOptions = {
  entry: string;
  scope?: Scope;
  host?: ProcessHost;
  env?: Record<string, string | undefined>;
  shutdownGraceMs?: number;
  onError?: WatchOnError;
};

export function processWatchBackend(options: ProcessWatchBackendOptions): WatchBackend {
  const onError = options.onError ?? (() => {});
  const worker = lazyWorker({
    name: 'fs-watch',
    contract: fsWatchContract,
    entry: options.entry,
    scope: options.scope,
    host: options.host,
    env: options.env,
    shutdownGraceMs: options.shutdownGraceMs,
  });

  return {
    async confirmReady(key) {
      const handle = await worker.get();
      const result = await handle.client.ready(key);
      if (result.kind === 'error') throw watchError(result);
    },
    async subscribe(key, sink, scope) {
      const handle = await worker.get();
      const ready = createDeferred<void>();
      void ready.promise.catch(() => {});
      let awaitingInitialReady = true;
      const detach = await handle.client.events.handle(key).attach(
        (update) => {
          const event = eventFromUpdate<FsWatchStreamEvent>(update);
          switch (event.kind) {
            case 'events':
              sink.events(event.events);
              break;
            case 'resync':
              sink.resync();
              break;
            case 'ready':
              if (awaitingInitialReady) {
                awaitingInitialReady = false;
                ready.resolve();
              } else {
                sink.resync();
              }
              break;
            case 'error': {
              const error = watchError(event);
              if (awaitingInitialReady) {
                awaitingInitialReady = false;
                ready.reject(error);
              } else {
                sink.fail(error);
              }
              break;
            }
          }
        },
        {
          // Generic topic gaps fire after the parent has reattached, but fs-watch needs a
          // stronger barrier: resync only after the child reports the native watcher is ready.
          onReattachError: (error, context) => {
            const mode = context.retrying ? 'retrying' : 'terminal';
            onError(`watch ${keyId(key)} reattach ${mode}`, error);
          },
        }
      );
      scope.add(detach);
      scope.add(() => {
        if (awaitingInitialReady) {
          awaitingInitialReady = false;
          ready.reject(new Error(`Fs watch ${keyId(key)} disposed before ready`));
        }
      });

      try {
        await ready.promise;
      } catch (error) {
        detach();
        throw error;
      }
    },
    async nudge(root) {
      const handle = await worker.get();
      return await handle.client.nudge({ root });
    },
    async dispose() {
      await worker.dispose();
    },
  };
}

function createDeferred<T>(): {
  promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
  reject(error: unknown): void;
} {
  let resolve: (value: T | PromiseLike<T>) => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

function watchError(event: Extract<FsWatchStreamEvent, { kind: 'error' }>): Error {
  return Object.assign(new Error(event.message), event.code === undefined ? {} : { code: event.code });
}
