import { execFileSync } from '@gugu/core/local/childProcess';
import { createRequire } from 'node:module';
import { Emitter } from '@gugu/session-shared';
import type { Scope } from '@gugu/session-wire/util';
import type { WatchOnError } from './backend';

type Observation = { stop(): void; startedAt(): number | null };
export type ObserveExit = (notify: () => void) => Observation;
export type Stream = { ready(): Promise<void>; dispose(): Promise<void> };

export function observeFseventsd(nativePath: string | undefined): ObserveExit {
  return notify => {
    if (!nativePath) throw new Error('Missing GUGU_FS_WATCH_NATIVE for fseventsd exit notifications');
    const native = createRequire(import.meta.url)(nativePath) as {
      observeExit(pid: number, notify: () => void): () => void;
      daemonStart(pid: number): number | null;
    };
    const pid = Number(execFileSync('/usr/bin/pgrep', ['-x', 'fseventsd'], { encoding: 'utf8' }).trim());
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Cannot identify the fseventsd process');
    return { stop: native.observeExit(pid, notify), startedAt: () => native.daemonStart(pid) };
  };
}

// A successful open can start fseventsd on demand. Observe its exit and check
// the birth time before allowing the shared WatchStream to publish readiness.
export function daemonMonitor(observe: ObserveExit, onError: WatchOnError) {
  type Generation = { observer: Observation; birth: number };
  const exits = new Emitter<Generation>();
  let current: Generation | undefined;

  function retire(generation: Generation) {
    if (current !== generation) return;
    current = undefined;
    generation.observer.stop();
    exits.emit(generation);
  }

  function register(): Generation | undefined {
    // Register before the birth check so an exit during verification cannot be
    // missed. A cancelled observation can still have a queued native callback.
    let generation: Generation | null = null;
    const observer = observe(() => { if (generation) retire(generation); });
    let birth;
    try { birth = observer.startedAt(); }
    finally { if (birth == null) observer.stop(); }
    if (birth === null) return;
    generation = { observer, birth };
    return generation;
  }

  return (scope: Scope, opened: number, restart: () => void) => {
    try {
      let changed = false;
      if (current && current.observer.startedAt() !== current.birth) {
        retire(current);
        changed = true;
      }
      // If the process disappeared during registration, resolve its successor
      // once. Surface a second disappearance to all readers.
      current ??= register();
      if (!current && !changed) {
        changed = true;
        current = register();
      }
      if (!current) throw new Error('fseventsd disappeared twice during registration');
      const bound = current;
      const off = exits.subscribe(generation => { if (generation === bound) restart(); });
      scope.add(() => {
        off();
        if (!exits.size && current) retire(current);
      });
      if (changed || bound.birth > opened) restart();
    } catch (error) {
      onError('Cannot open file watch with fseventsd exit monitoring', error);
      throw error;
    }
  };
}
