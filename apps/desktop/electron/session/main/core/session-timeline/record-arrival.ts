import { closeSync, existsSync, openSync, readSync, watch, type FSWatcher } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { log } from '@main/lib/logger';

/**
 * @@@record-arrival - an agent's record does not exist yet when its session starts (Claude Code writes the file after
 * the first prompt, about half a second later; a new working folder gets its folder then too). A reader that found no
 * record waits here for the file instead of asking again on a clock: the host learns it from the file system the moment
 * the file is there, and the waiter follows it.
 *
 * What is watched, and for how long:
 * - Only the one record file the harness reported itself (`nativeRecord`, e.g. Claude Code's `transcript_path`), one
 *   wait per conversation whoever asks (several viewers share it).
 * - One non-recursive watch on the file's nearest existing folder, taking only the next path segment towards the file;
 *   when that folder appears, the watch moves one level down. Each watch taken looks once more `WATCH_TAKES_HOLD_MS`
 *   later, for a change made before the platform's watch took hold.
 * - A wait always ends: the file is there (`arrived`), its session stopped or the service was reset (`stopped`), the
 *   window passed (`timeout`), or watching failed (`failed`, loud). Every end closes all of its watches.
 * - At most `MAX_WATCHES` watches are open at once in the process; one more fails the wait that asked for it.
 */
export type RecordArrivalEnd =
  | { kind: 'arrived'; path: string }
  | { kind: 'timeout' }
  | { kind: 'failed'; error: Error }
  | { kind: 'stopped'; reason: 'session' | 'reset' };

export const RECORD_WAIT_WINDOW_MS = 45_000;
export const MAX_WATCHES = 64;
/**
 * How long after a watch is taken it is surely watching. On macOS a folder watch is an FSEvents stream, started after
 * `watch()` returns, and a change made before it starts is never reported (12-05, mac1 at load 60, a folder made that
 * long after `watch()`, 30 trials each: missed 24 at 0 ms, 7 at 10 ms, none from 20 ms on).
 */
export const WATCH_TAKES_HOLD_MS = 250;

type Waiter = (end: RecordArrivalEnd) => void;
type Wait = { file: string; waiters: Set<Waiter>; watches: Map<string, FSWatcher>; timer: ReturnType<typeof setTimeout> };

const waits = new Map<string, Wait>();
let openWatches = 0;

/** The watches open now, across every wait (logged on every change, and read by tests). */
export function openRecordWatches(): number {
  return openWatches;
}

/**
 * A record file is there once its first line is whole: an agent can create it and write that line in more than one go,
 * and a record source reads a half-written first line as not written yet (`SessionRecordNotWrittenError`).
 */
function written(path: string): boolean {
  if (!existsSync(path)) return false;
  const fd = openSync(path, 'r');
  try {
    const head = Buffer.alloc(64 * 1024);
    return head.subarray(0, readSync(fd, head, 0, head.length, 0)).includes(0x0a);
  } finally {
    closeSync(fd);
  }
}

/** The nearest folder on the way to `file` that exists now; null when not even the filesystem root does. */
function nearestExisting(file: string): string | null {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    if (existsSync(dir)) return dir;
    if (dirname(dir) === dir) return null;
  }
}

function end(conversationId: string, wait: Wait, outcome: RecordArrivalEnd): void {
  if (waits.get(conversationId) !== wait) return;
  waits.delete(conversationId);
  clearTimeout(wait.timer);
  for (const watcher of wait.watches.values()) watcher.close();
  openWatches -= wait.watches.size;
  wait.watches.clear();
  log.info('sessionTimeline: record wait ended', { conversationId, end: outcome.kind, openWatches });
  if (outcome.kind === 'failed') log.error('sessionTimeline: watching for a record failed', { conversationId, error: outcome.error.message });
  for (const waiter of wait.waiters) waiter(outcome);
}

/** Watch the nearest existing folder on the way to `file`, for the next segment only; arrival ends the wait. */
function watchTowards(conversationId: string, wait: Wait, file: string): void {
  if (waits.get(conversationId) !== wait) return;
  if (written(file)) return end(conversationId, wait, { kind: 'arrived', path: file });
  const dir = nearestExisting(file);
  if (!dir) return end(conversationId, wait, { kind: 'failed', error: new Error(`no existing folder on the way to ${file}`) });
  const previous = wait.watches.get(file);
  if (previous) { previous.close(); openWatches -= 1; wait.watches.delete(file); }
  if (openWatches >= MAX_WATCHES) {
    return end(conversationId, wait, { kind: 'failed', error: new Error(`record watch limit reached (${MAX_WATCHES} open)`) });
  }
  const next = relative(dir, file).split(sep)[0]!;
  // Something changed in the watched folder: the file is written (arrived), or its next folder is there (the watch moves
  // one level down), or neither and this watch stays. ❌ judged by the event's name: macOS names some events after the
  // watched folder itself and none after the folder made in it (12-05, mac1: 9 of 60 trials).
  const look = () => {
    if (waits.get(conversationId) !== wait || wait.watches.get(file) !== watcher) return;
    if (written(file)) return end(conversationId, wait, { kind: 'arrived', path: file });
    if (dirname(file) !== dir && existsSync(join(dir, next))) watchTowards(conversationId, wait, file);
  };
  let watcher: FSWatcher;
  try {
    watcher = watch(dir, { persistent: false }, look);
  } catch (error) {
    return end(conversationId, wait, { kind: 'failed', error: error as Error });
  }
  watcher.on('error', (error) => end(conversationId, wait, { kind: 'failed', error }));
  wait.watches.set(file, watcher);
  openWatches += 1;
  log.info('sessionTimeline: watching for a record', { conversationId, dir, next, file: basename(file), openWatches });
  // Written between the first look and the watch taking hold: nothing would report it. Look now, and once more when the
  // watch surely holds (one look per watch taken, not a clock).
  look();
  setTimeout(look, WATCH_TAKES_HOLD_MS).unref?.();
}

/**
 * Wait for `file` (the record the harness reported) to be written; `onEnd` hears how the wait ended, once. A second call
 * for the same conversation joins the wait already open. Returns a function that leaves the wait (the wait itself goes
 * on for the others; the last one leaving does not end it, its window or session does).
 */
export function waitForRecord(conversationId: string, file: string, onEnd: Waiter, windowMs = RECORD_WAIT_WINDOW_MS): () => void {
  let wait = waits.get(conversationId);
  if (!wait) {
    if (!isAbsolute(file)) {
      onEnd({ kind: 'failed', error: new Error(`not a record path to wait for: ${JSON.stringify(file)}`) });
      return () => {};
    }
    const opened: Wait = { file, waiters: new Set(), watches: new Map(), timer: setTimeout(() => end(conversationId, opened, { kind: 'timeout' }), windowMs) };
    opened.timer.unref?.();
    wait = opened;
    waits.set(conversationId, opened);
    opened.waiters.add(onEnd);
    watchTowards(conversationId, opened, file);
    return () => { opened.waiters.delete(onEnd); };
  }
  const joined = wait;
  joined.waiters.add(onEnd);
  return () => { joined.waiters.delete(onEnd); };
}

/** The session stopped: its wait (if any) ends, and every watch it held closes. */
export function stopRecordWait(conversationId: string): void {
  const wait = waits.get(conversationId);
  if (wait) end(conversationId, wait, { kind: 'stopped', reason: 'session' });
}

/** The timeline service is reset (or the process leaves): every wait ends. */
export function stopAllRecordWaits(): void {
  for (const [conversationId, wait] of [...waits]) end(conversationId, wait, { kind: 'stopped', reason: 'reset' });
}
