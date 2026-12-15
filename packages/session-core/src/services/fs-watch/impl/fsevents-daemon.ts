import { execFileSync } from '@gugu/core/local/childProcess';
import { createRequire } from 'node:module';
import { Emitter } from '@gugu/session-shared';
import type { WatchOnError } from './backend';

export type ObserveExit = (notify: () => void) => () => void;

export function observeFseventsd(nativePath: string | undefined): ObserveExit {
  return notify => {
    if (!nativePath) throw new Error('Missing GUGU_FS_WATCH_NATIVE for fseventsd exit notifications');
    const native = createRequire(import.meta.url)(nativePath) as {
      observeExit(pid: number, notify: () => void): () => void;
    };
    // Resolve once for the first active stream and once after each natural exit.
    const pid = Number(execFileSync('/usr/bin/pgrep', ['-x', 'fseventsd'], { encoding: 'utf8' }).trim());
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Cannot identify the fseventsd process');
    return native.observeExit(pid, notify);
  };
}

// Both libuv's shared directory stream and independent recursive streams can silently
// stop on a daemon handover. Observe one process for all streams in this worker.
export function daemonMonitor(observe: ObserveExit, onError: WatchOnError) {
  const exits = new Emitter<void>();
  let stop: (() => void) | undefined;
  const arm = () => {
    if (stop || !exits.size) return;
    try {
      const cancel = observe(() => {
        if (stop !== cancel) return;
        stop = undefined;
        cancel();
        exits.emit();
        // Re-arm when a replacement stream is ready. Opening it can start an on-demand daemon.
      });
      stop = cancel;
    } catch (error) {
      onError('Cannot observe fseventsd exits. Check the macOS window-controls.node build', error);
    }
  };
  return {
    arm,
    follow(restart: () => void) {
      const off = exits.subscribe(restart);
      return () => {
        off();
        if (exits.size) return;
        stop?.();
        stop = undefined;
      };
    },
  };
}
