import lockfile from 'proper-lockfile';

// signal-exit 3 (loaded by proper-lockfile) installs SIGTRAP. Returning from a
// libuv handler for a synchronous hardware trap re-executes the fault forever;
// JS cannot safely recover. Keep its exit/SIGINT/SIGTERM lock cleanup intact.
// There is no signal exclusion option in proper-lockfile 4 / signal-exit 3.
for (const signal of ['SIGTRAP', 'SIGILL', 'SIGBUS', 'SIGFPE', 'SIGSEGV'] as const) {
  process.removeAllListeners(signal);
}

export default lockfile;

// Installation and cleanup must fail fast on the same work lock. Team intents
// and launcher publication tolerate different waits on their shared files.
const retryIntervalMs = { immediate: 0, checkpoint: 50, teamIntent: 50, launcherPublication: 500 } as const;
export function lockLocalFile(file: string, policy: keyof typeof retryIntervalMs, onCompromised: (error: Error) => void) {
  const delay = retryIntervalMs[policy];
  return lockfile.lock(file, {
    realpath: false, stale: 30_000, update: 10_000, onCompromised,
    retries: delay === 0 ? 0 : { retries: 80, factor: 1, minTimeout: delay, maxTimeout: delay },
  });
}
