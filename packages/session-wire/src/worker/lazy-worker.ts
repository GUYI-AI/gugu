import type { Connection, ContractDefinitions } from '../api';
import { spawnWorker, type WorkerHandle, type WorkerSpec } from './spawn-worker';

export type LazyWorkerOptions<Defs extends ContractDefinitions> = {
  onSpawned?: (handle: WorkerHandle<Defs>) => void | Promise<void>;
};

export type LazyWorker<Defs extends ContractDefinitions> = {
  get(): Promise<WorkerHandle<Defs>>;
  /**
   * 已经起着的那个 handle,或 `null` —— **不**顺手把它叫起来。
   *
   * 给「只在它本来就活着时才有事可做」的调用方用:收尾路径尤其如此。用 `get()` 去做收尾会把
   * 「没有东西要收」变成「先起一个进程,再对它收一次尾」,那是收尾自己制造了要收的东西。
   */
  peek(): Promise<WorkerHandle<Defs> | null>;
  /**
   * 一条只在**真有请求过去**时才把 worker 叫起来的连接:call / snapshot / attach 先 `get()`。
   *
   * 给「挂上就要有、用不用说不准」的一方用(渲染层的 wire、宿主里替 worker 答了一半方法的 client):
   * 只挂着、只调宿主自己答的方法,都不起进程。blob 通道总跟在一次 call 之后开(下载)或与它同开(上传),
   * 还没起过就开 ⇒ 响亮失败,❌ 替它起。
   */
  connection(): Connection;
  dispose(): Promise<void>;
};

export function lazyWorker<Defs extends ContractDefinitions>(
  spec: WorkerSpec<Defs> | (() => WorkerSpec<Defs> | Promise<WorkerSpec<Defs>>),
  options: LazyWorkerOptions<Defs> = {}
): LazyWorker<Defs> {
  let pending: Promise<WorkerHandle<Defs>> | null = null;
  let spawned: WorkerHandle<Defs> | null = null;
  const spawnWaiters = new Set<(handle: WorkerHandle<Defs>) => void>();

  const worker: LazyWorker<Defs> = {
    get() {
      if (pending) return pending;
      pending = Promise.resolve(typeof spec === 'function' ? spec() : spec)
        .then((resolvedSpec) => spawnWorker(resolvedSpec))
        .then(async (handle) => {
          try {
            await options.onSpawned?.(handle);
          } catch (error) {
            await handle.dispose();
            throw error;
          }
          spawned = handle;
          for (const waiting of spawnWaiters) waiting(handle);
          spawnWaiters.clear();
          return handle;
        })
        .catch((error: unknown) => {
          pending = null;
          throw error;
        });
      return pending;
    },
    async peek() {
      return (await pending?.catch(() => null)) ?? null;
    },
    connection() {
      const live = async () => (await worker.get()).connection;
      const opened = (): Connection => {
        if (!spawned) throw new Error('lazy worker connection: a blob channel opened before the worker was started');
        return spawned.connection;
      };
      return {
        call: async (path, input, options) => (await live()).call(path, input, options),
        snapshot: async (topic) => (await live()).snapshot(topic),
        attach: async (topic, push, options) => (await live()).attach(topic, push, options),
        openBlobConsumer: (channel) => opened().openBlobConsumer(channel),
        openBlobProducer: (channel, source, callbacks) => opened().openBlobProducer(channel, source, callbacks),
        // 还没起 ⇒ 没有可断的连接:记下,起来那一刻接到它上面(❌ 为了挂一个监听去起进程)。
        onDisconnect: (cb) => {
          if (spawned) return spawned.connection.onDisconnect(cb);
          let off: (() => void) | null = null;
          const waiting = (handle: WorkerHandle<Defs>) => { off = handle.connection.onDisconnect(cb); };
          spawnWaiters.add(waiting);
          return () => { spawnWaiters.delete(waiting); off?.(); };
        },
      };
    },
    async dispose() {
      const current = pending;
      pending = null;
      spawned = null;
      const handle = await current?.catch(() => null);
      await handle?.dispose();
    },
  };
  return worker;
}
