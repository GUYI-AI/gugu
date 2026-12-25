/**
 * What tests/support/file-start-reset.ts does first in each file, kept in one place: cancel the timers and remove the
 * listeners that the files before this one in the worker left behind (recorded there).
 */
export function cancelPendingFromEarlierFiles(): void {
  const start = (globalThis as { __guguWorkerStart?: { pending: Set<() => void> } }).__guguWorkerStart!
  for (const undo of start.pending) undo()
  start.pending.clear()
}
