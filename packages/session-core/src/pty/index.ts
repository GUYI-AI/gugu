export {
  normalizeSignal,
  SIGNAL_BY_NUMBER,
  type PtySignal,
} from './exit-signals';
export { PosixPtyTerminator } from './posix-pty-terminator';
export {
  collectDescendantProcesses,
  collectLocalProcessInfosByPidAsync,
  collectLocalProcessTreeAsync,
  parseProcessTable,
  type PidPpidPair,
  type ProcessInfo,
  type ProcessTreeSnapshot,
} from './process-tree';
export { PtyRegistry } from './pty-registry';
export type { PtyRegistryOptions } from './pty-registry';
export { PtySession } from './pty-session';
export type { PtySessionOptions } from './pty-session';
export type { PtyDimensions, PtyExitInfo, PtyProcess, PtySpawner, PtySpawnSpec } from './types';
