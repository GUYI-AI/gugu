import { execFileSync } from '@gugu/core/local/childProcess';
import { createRequire } from 'node:module';
import { getPriority } from 'node:os';
import { Emitter } from '@gugu/session-shared';
import type { WatchOnError } from './backend';

type Observation = { stop(): void; check(): void };
export type ObserveExit = (notify: () => void) => Observation;
export type BeginStream = () => () => void;

export function observeFseventsd(nativePath: string | undefined): ObserveExit {
  return notify => {
    if (!nativePath) throw new Error('Missing GUGU_FS_WATCH_NATIVE for fseventsd exit notifications');
    const native = createRequire(import.meta.url)(nativePath) as {
      observeExit(pid: number, notify: () => void): () => void;
    };
    // Resolve once for the first active stream and once after each natural exit.
    const pid = Number(execFileSync('/usr/bin/pgrep', ['-x', 'fseventsd'], { encoding: 'utf8' }).trim());
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Cannot identify the fseventsd process');
    return {
      stop: native.observeExit(pid, notify),
      // A read-only PID lookup catches an exit whose notification is still queued on the JS thread.
      check: () => { getPriority(pid); },
    };
  };
}

// Both libuv's shared directory stream and independent recursive streams can silently
// stop on a daemon handover. Observe one process for all streams in this worker.
export function daemonMonitor(observe: ObserveExit, onError: WatchOnError) {
  const exits = new Emitter<void>();
  let current: Observation | undefined;
  const retire = (generation: Observation) => {
    if (current !== generation) return;
    current = undefined;
    generation.stop();
    exits.emit();
  };
  const begin: BeginStream = () => {
    if (!exits.size) throw new Error('File watch scope closed');
    if (!current) {
      try {
        const generation = observe(() => retire(generation));
        current = generation;
      } catch (error) {
        onError('Cannot observe fseventsd exits. Check the macOS window-controls.node build', error);
        throw error;
      }
    }
    const generation = current;
    return () => {
      if (current !== generation) throw new Error('fseventsd changed while opening a stream');
      try {
        generation.check();
      } catch (error) {
        retire(generation);
        throw error;
      }
    };
  };
  return {
    begin,
    follow(restart: () => void) {
      const off = exits.subscribe(restart);
      return () => {
        off();
        if (exits.size) return;
        current?.stop();
        current = undefined;
      };
    },
  };
}
