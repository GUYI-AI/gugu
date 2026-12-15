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

// Opening a stream asks launchd to start the daemon. A pending exit notification can
// arrive after that open, so also compare the observed process birth with the open.
export function daemonMonitor(observe: ObserveExit, onError: WatchOnError) {
  const exits = new Emitter<Observation>();
  let current: Observation | undefined;
  const retire = (generation: Observation) => {
    if (current !== generation) return;
    current = undefined;
    generation.stop();
    exits.emit(generation);
  };
  const confirm = (opened: number) => {
    if (!current) {
      const next = observe(() => retire(next));
      current = next;
    }
    const started = current.startedAt();
    if (started === null) retire(current);
    else if (started <= opened) return current;
    return undefined;
  };

  return async (scope: Scope, open: () => Stream, resync: () => void) => {
    let stream: Stream | undefined;
    let bound: Observation | undefined;
    const close = async () => {
      const previous = stream;
      stream = undefined;
      bound = undefined;
      await previous?.dispose();
    };
    const connect = async () => {
      while (!scope.disposed) {
        const opened = Date.now();
        stream = open();
        await stream.ready();
        if (scope.disposed) return;
        bound = confirm(opened);
        if (bound) return;
        await close();
      }
    };
    const off = exits.subscribe(generation => {
      if (bound !== generation) return;
      void close().then(connect).then(() => {
        if (!scope.disposed && bound) resync();
      }).catch(async error => {
        onError('Cannot restore file watch after fseventsd exit', error);
        await close();
      });
    });
    scope.add(async () => {
      off();
      if (!exits.size) {
        current?.stop();
        current = undefined;
      }
      await close();
    });
    try {
      await connect();
    } catch (error) {
      onError('Cannot open file watch with fseventsd exit monitoring', error);
      await close();
      throw error;
    }
  };
}
