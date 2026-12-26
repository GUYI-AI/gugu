import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, type WorkerOptions } from 'node:worker_threads';
import { desktopWorkers } from './desktop-workers.mts';

type DesktopWorkerId = keyof typeof desktopWorkers;

export function desktopWorkerPath(id: DesktopWorkerId): string {
  // @@@4865 ❌ 别写成 `new URL(`./${file}`, import.meta.url)`:Vite 构建会把这个形状当**资源引用**,
  // 改写成 `import.meta.glob(...)[path]` 查表 —— 而 worker 文件是构建产物不是源码,查表得 undefined,
  // 运行时 spawn 的是 dist-electron/undefined(MBP 实机:ACP worker「Runtime exited before ready」)。
  // 主进程与三个 worker 是同一次 lib 构建的入口,全部平铺在 dist-electron/,按本 chunk 所在目录拼即可。
  return join(dirname(fileURLToPath(import.meta.url)), desktopWorkers[id].file);
}

type DesktopThreadId = { [K in DesktopWorkerId]: (typeof desktopWorkers)[K] extends { heapMb: number } ? K : never }[DesktopWorkerId];

/**
 * @@@worker-heap - a worker thread of the main process, its heap capped at its `heapMb`. All isolates of the main process
 * (its main thread and every worker thread) share one pointer cage of about 4 GB. An uncapped thread sizes its heap as if
 * the cage were its own, and when the cage runs out, whichever thread is allocating aborts the whole app (Beta 12-12 and
 * 12-13: SIGABRT on the `session-index` thread). Measured in the shipped Electron: main holding 2.5 GB, an uncapped worker
 * aborted the process at 844 MB; capped at 512 MB, the worker alone ended (ERR_WORKER_OUT_OF_MEMORY: 'error', then 'exit').
 */
export function startDesktopWorker(id: DesktopThreadId, options: Omit<WorkerOptions, 'name' | 'resourceLimits'> = {}): Worker {
  return new Worker(desktopWorkerPath(id), { ...options, name: id, resourceLimits: { maxOldGenerationSizeMb: desktopWorkers[id].heapMb } });
}
