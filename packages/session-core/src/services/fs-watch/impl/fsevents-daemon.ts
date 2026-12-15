import { execFileSync } from '@gugu/core/local/childProcess';
import { createRequire } from 'node:module';
import { getPriority } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { RESUBSCRIBE_DELAY_MS, MAX_RESUBSCRIBE_DELAY_MS } from './native-watch';
import { Emitter } from '@gugu/session-shared';
import type { WatchOnError } from './backend';

type Observation = { stop(): void; check(): void };
export type ObserveExit = (notify: () => void) => Observation;
export type BeginStream = () => Promise<() => boolean>;

class MissingObserver extends Error {
  readonly code = 'MODULE_NOT_FOUND';
}

function loadObserver(nativePath: string | undefined) {
  if (!nativePath) throw new MissingObserver('Missing GUGU_FS_WATCH_NATIVE for fseventsd exit notifications');
  try {
    const native = createRequire(import.meta.url)(nativePath);
    if (typeof native.observeExit !== 'function') throw new Error('Missing observeExit export');
    return native as { observeExit(pid: number, notify: () => void): () => void };
  } catch (cause) {
    throw new MissingObserver('Cannot load the fseventsd observer from window-controls.node', { cause });
  }
}

export function observeFseventsd(nativePath: string | undefined): ObserveExit {
  return notify => {
    const native = loadObserver(nativePath);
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
  const exits = new Emitter<Observation>();
  let current: Observation | undefined;
  let pending: Promise<Observation> | undefined;
  let controller: AbortController | undefined;

  function retire(generation: Observation) {
    if (current !== generation) return;
    current = undefined;
    pending = undefined;
    generation.stop();
    exits.emit(generation);
  }

  // Only a failed registration waits. Every stream shares the same pending attempt,
  // including streams that have never been ready.
  async function acquire(signal: AbortSignal): Promise<Observation> {
    let wait = RESUBSCRIBE_DELAY_MS;
    for (;;) {
      signal.throwIfAborted();
      try {
        const generation = observe(() => retire(generation));
        current = generation;
        return generation;
      } catch (error) {
        onError('Cannot observe fseventsd exits', error);
        if (error instanceof MissingObserver) throw error;
        await delay(wait, undefined, { signal });
        wait = Math.min(wait * 2, MAX_RESUBSCRIBE_DELAY_MS);
      }
    }
  }

  return () => {
    let bound: Observation | undefined;
    const begin: BeginStream = async () => {
      bound = undefined;
      if (!exits.size) throw new Error('File watch scope closed');
      controller ??= new AbortController();
      const generation = await (pending ??= acquire(controller.signal));
      return () => {
        if (current !== generation) return false;
        try {
          generation.check();
          bound = generation;
          return true;
        } catch {
          retire(generation);
          return false;
        }
      };
    };
    return {
      begin,
      follow(restart: () => void) {
        const off = exits.subscribe(generation => { if (bound === generation) restart(); });
        return () => {
          off();
          if (exits.size) return;
          controller?.abort();
          controller = undefined;
          current?.stop();
          current = undefined;
          pending = undefined;
        };
      },
    };
  };
}
