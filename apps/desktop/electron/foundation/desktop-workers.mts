// @@@desktop-workers — the one list of worker entries. desktopWorkerPath (desktop-worker.ts) spawns them;
// the build derives its entries from this list (scripts/build/product-build-entries.mts) and checks every
// `file` landed in dist-electron. `entry` is relative to apps/desktop/electron/session/. An .mts with no
// imports, so node build scripts load it as ESM too. `heapMb` marks a worker thread of the main process and caps its heap
// (startDesktopWorker, desktop-worker.ts); the others are child processes, each with a heap of its own.
export const desktopWorkers = {
  // Starts one program, for `run-program.ts`.
  'run-program': { entry: '../foundation/run-program-worker.ts', file: 'run-program.js', heapMb: 64 },
  'database-maintenance': { entry: 'main/db/maintenance-worker.ts', file: 'database-maintenance.js', heapMb: 64 },
  // A market skill's folder written from its archive (`unpack-worker-client.ts`).
  'unpack-bundle': { entry: 'main/core/apps/unpack-worker.ts', file: 'unpack-bundle.js', heapMb: 256 },
  'codex-task-scan': { entry: 'main/core/session-import/codex-task-worker.ts', file: 'codex-task-scan.js' },
  // Claude Code's managed model policy, read once per app run (#4019): the Agent SDK it loads is too big to keep in the app.
  'claude-managed-settings': { entry: 'main/core/agents/claude-managed-settings-worker.ts', file: 'claude-managed-settings.js' },
  'cursor-import': { entry: '../external-import/cursor-worker.ts', file: 'cursor-import.js' },
  'local-session-preview': { entry: '../sessionpage/local-session-preview-worker.ts', file: 'local-session-preview.js', heapMb: 64 },
  // Three folds at most at a time (`fold-schedule.ts`). A child process (@@@fold-process, `fold-client.ts`): out of
  // memory, it ends alone.
  'session-timeline-fold': { entry: 'main/core/session-timeline/fold-worker.ts', file: 'session-timeline-fold.js' },
  'git-status': {
    entry: 'main/core/git/status/worker.ts',
    file: 'git-status.js',
    heapMb: 128,
  },
  'session-index': { entry: 'main/core/session-index/worker.ts', file: 'session-index.js', heapMb: 256 },
  'task-turn-search': {
    entry: 'main/core/search/session-turn-search-worker.ts',
    file: 'task-turn-search.js',
    heapMb: 128,
  },
  acp: {
    entry: 'main/core/acp/runtime-process/entry.ts',
    file: 'acp-runtime.js',
  },
  // One for each running sandboxed session (`session-runtime/src/box/process.ts`), started by the `acp` worker.
  'sandbox-box': { entry: 'main/core/acp/runtime-process/box-entry.ts', file: 'sandbox-box.js' },
  'agent-config': {
    entry: 'main/core/agent-config/runtime-process/entry.ts',
    file: 'agent-config-runtime.js',
  },
  'fs-watch': {
    entry: 'main/core/fs-watch/runtime-process/entry.ts',
    file: 'fs-watch-runtime.js',
  },
  // #6334 用量页的 token 扫描。与上面三个不同:它是 worker_threads 线程(纯计算 + 读文件,不需要进程隔离),
  // 不是 fork 子进程;但构建形态一样 —— 同一次 lib 构建的平铺入口,按本 chunk 同目录解析。
  'usage-token-scan': {
    entry: 'main/core/usage/token-scan-worker/entry.ts',
    file: 'usage-token-scan.js',
    heapMb: 256,
  },
} as const;
