import { signalProcessDescendantsSync } from '@gugu/session-core/acp/node'

/** Available before account startup too: snapshot before the host severs any parent chain. */
export function killServerDescendantsSync(workerPids: readonly number[] = []): void {
  // Windows tree termination includes each root. Only the registered workers are roots there.
  const roots = process.platform === 'win32' ? workerPids : [process.pid, ...workerPids]
  signalProcessDescendantsSync(roots, 'SIGKILL')
}
