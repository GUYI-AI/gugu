import Database from 'better-sqlite3';
import { opendir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { DECODER_FILE, reapOrphanDecoderLock, retireDecoderWriters } from './display-decoder-pins';
import { markDisplayDecoderReferences } from './display-decoder-references';
import { reclaimDisplayDirectoryPages } from './display-directory-space';
import { enqueueOrphanDisplaySegment, enqueueRetiredDecoder, retireDisplayHistory,
  unlinkRetiredDisplayDecoders, unlinkRetiredDisplaySegments } from './display-generation-gc';
import { tryWithDisplayGcLease, withDisplayReadLease, type DisplayLeaseSession } from './display-lease';
import { sessionDisplayDirectory } from './display-store';

const BUSY_RETRY_MS = 250;
const NEXT_BATCH_MS = 10;
const SCAN_BATCH = 64;

type Sweep = AsyncGenerator<string, void>;
type Work = { updated: boolean; sweep?: Sweep; decoderSweep?: Sweep; decoderBatch?: string[]; delay: number; wake?: ReturnType<typeof setTimeout> };
type Slice = { worked: boolean; retryAt?: number; decoder?: true };
type Report = (session: DisplayLeaseSession, error: unknown) => void;

/** Coalesce repeated commits. A busy reader need not trigger a write when it releases. */
export function createDisplayMaintenance(report: Report): (session: DisplayLeaseSession) => void {
  const pending = new Map<string, Work>();

  function schedule(session: DisplayLeaseSession): void {
    const key = sessionDisplayDirectory(session.userData, session.sessionId);
    const running = pending.get(key);
    if (running) {
      running.updated = true;
      if (running.wake && running.delay > BUSY_RETRY_MS) {
        clearTimeout(running.wake);
        running.delay = NEXT_BATCH_MS;
        queue(session, key, running);
      }
      return;
    }
    const work: Work = { updated: false, delay: 0 };
    beginSweep(work, key);
    pending.set(key, work);
    queue(session, key, work);
  }

  function queue(session: DisplayLeaseSession, directory: string, work: Work): void {
    work.wake = setTimeout(() => {
      work.wake = undefined;
      void maintain(session, directory, work);
    }, work.delay).unref();
  }

  async function maintain(session: DisplayLeaseSession, directory: string, work: Work): Promise<void> {
    try {
      if (!await exists(join(directory, 'directory.sqlite'))) {
        pending.delete(directory);
        await stopSweep(work);
        return;
      }
      const result = await tryWithDisplayGcLease(session, () => maintainSlice(directory, work));
      const slice = result.acquired && result.value.decoder ? await reclaimDecoders(session, directory, work) : result;
      if (!slice.acquired) work.delay = BUSY_RETRY_MS;
      else if (slice.value.worked || work.sweep || work.decoderSweep) work.delay = NEXT_BATCH_MS;
      else if (work.updated) {
        work.updated = false;
        beginSweep(work, directory);
        work.delay = NEXT_BATCH_MS;
      } else if (slice.value.retryAt !== undefined) work.delay = Math.max(NEXT_BATCH_MS, slice.value.retryAt - Date.now());
      else { pending.delete(directory); return; }
      queue(session, directory, work);
    } catch (error) {
      if (error instanceof Database.SqliteError && error.code.startsWith('SQLITE_BUSY')) {
        work.delay = BUSY_RETRY_MS;
        queue(session, directory, work);
        return;
      }
      pending.delete(directory);
      await stopSweep(work).catch(() => {});
      report(session, error);
    }
  }

  return schedule;
}

function beginSweep(work: Work, directory: string): void {
  work.sweep = segmentFiles(directory);
  work.decoderSweep = segmentFiles(directory);
}

async function stopSweep(work: Work): Promise<void> {
  await Promise.all([work.sweep?.return(), work.decoderSweep?.return()]);
  work.sweep = undefined;
  work.decoderSweep = undefined;
  work.decoderBatch = undefined;
}

async function exists(file: string): Promise<boolean> {
  try { await stat(file); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}

async function* segmentFiles(directory: string): Sweep {
  for await (const entry of await opendir(directory)) yield entry.isFile() ? entry.name : '';
}

async function maintainSlice(directory: string, work: Work): Promise<Slice> {
  const file = join(directory, 'directory.sqlite');
  // The permanent delete may have won between the initial stat and lock acquisition.
  if (!await exists(file)) {
    await stopSweep(work);
    return { worked: false };
  }
  const db = new Database(file, { fileMustExist: true, timeout: 0 });
  try {
    db.pragma('foreign_keys = ON');
    db.pragma('synchronous = FULL');
    await scanOrphans(db, directory, work);
    const retired = retireDisplayHistory(db);
    const unlinked = await unlinkRetiredDisplaySegments(db, directory);
    if (retired || unlinked || work.sweep) return { worked: true };
    retireDecoderWriters(db, directory);
    if (work.decoderSweep || work.decoderBatch || hasReadyDecoders(db)) return { worked: false, decoder: true };
    const space = reclaimDisplayDirectoryPages(db);
    const retry = db.prepare<[], { retryAt: number }>('SELECT retryAt FROM display_pending_unlink ORDER BY retryAt LIMIT 1').get();
    const deadlines = [space.retryAt, retry?.retryAt].filter(deadline => deadline !== undefined);
    return { worked: space.worked, retryAt: deadlines.length ? Math.min(...deadlines) : undefined };
  } finally { db.close(); }
}

async function scanOrphans(db: Database.Database, directory: string, work: Work): Promise<void> {
  if (!work.sweep) return;
  for (let i = 0; i < SCAN_BATCH; i += 1) {
    const entry = await work.sweep.next();
    if (entry.done) { work.sweep = undefined; return; }
    enqueueOrphanDisplaySegment(db, entry.value);
    reapOrphanDecoderLock(db, directory, entry.value);
  }
}

function hasReadyDecoders(db: Database.Database): boolean {
  return Boolean(db.prepare("SELECT 1 FROM display_pending_unlink WHERE kind = 'decoder' AND retryAt <= ? LIMIT 1").get(Date.now()));
}

async function reclaimDecoders(session: DisplayLeaseSession, directory: string, work: Work):
  Promise<{ acquired: false } | { acquired: true; value: Slice }> {
  const marked = await withDisplayReadLease(session, async () => {
    const file = join(directory, 'directory.sqlite');
    if (!await exists(file)) { await stopSweep(work); return null; }
    const connection = new Database(file, { fileMustExist: true, timeout: 0 });
    try {
      connection.pragma('synchronous = FULL');
      const files = work.decoderBatch ??= await decoderCandidates(work);
      if (!files.length && !hasReadyDecoders(connection)) {
        work.decoderBatch = undefined;
        connection.close();
        return null;
      }
      // A shared lease lets open conversations read while we walk historical decoder references.
      const version = connection.pragma('data_version', { simple: true });
      return { files, version, retained: markDisplayDecoderReferences(connection, directory), connection };
    } catch (error) { connection.close(); throw error; }
  });
  if (!marked) return { acquired: true, value: { worked: true } };
  const { connection } = marked;
  try {
    return await tryWithDisplayGcLease(session, async () => {
      // A concurrent publisher may have made a scanned file reachable since marking began.
      if (connection.pragma('data_version', { simple: true }) !== marked.version) return { worked: true };
      connection.transaction(() => {
        for (const file of marked.files) if (!marked.retained(file)) enqueueRetiredDecoder(connection, file);
      }).immediate();
      await unlinkRetiredDisplayDecoders(connection, directory, marked.retained);
      work.decoderBatch = undefined;
      return { worked: true };
    });
  } finally { connection.close(); }
}

async function decoderCandidates(work: Work): Promise<string[]> {
  const files: string[] = [];
  if (!work.decoderSweep) return files;
  for (let i = 0; i < SCAN_BATCH; i += 1) {
    const entry = await work.decoderSweep.next();
    if (entry.done) { work.decoderSweep = undefined; break; }
    if (DECODER_FILE.test(entry.value)) files.push(entry.value);
  }
  return files;
}
