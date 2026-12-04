import Database from 'better-sqlite3';
import { createHash, randomUUID } from 'node:crypto';
import { rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { SessionRecordSourceOptions } from '@gugu/session-core/session-record';

export const DECODER_ROOT = 'decoder';
const OWNER_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const INDEX_NAME = /^decoder(?:-[0-9a-f]{16})*(?:-children)?$/;
export const DECODER_FILE = /^decoder(?:-[0-9a-f]{16})*(?:-children)?\.[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.sqlite(?:\.tmp)?$/;
type PinContract = NonNullable<SessionRecordSourceOptions['decoderPins']>;
type DecoderWriterPins = PinContract & { workDirectory: string; close(): void };

export function decoderChildPrefix(parent: string, id: string): string {
  return `${parent}-${createHash('sha256').update(id).digest('hex').slice(0, 16)}`;
}

export function decoderFile(stem: string, generation: string): string {
  if (!INDEX_NAME.test(stem) || !OWNER_ID.test(generation)) throw new Error('Invalid session decoder generation name');
  return `${stem}.${generation}.sqlite`;
}

function scratch(directory: string, owner: string): string {
  return join(directory, '.work', `writer-${owner}`);
}

function lockFile(directory: string, owner: string): string {
  if (!OWNER_ID.test(owner)) throw new Error('Invalid session decoder owner');
  return join(directory, `writer-${owner}.lock.sqlite`);
}

/** Call while holding the display lease. The separate SQLite lock identifies a live writer across workers. */
export function openDecoderWriterPins(directory: string, protect: PinContract['protect'], requestMaintenance?: () => void): DecoderWriterPins {
  const owner = randomUUID();
  const file = lockFile(directory, owner);
  const db = new Database(join(directory, 'directory.sqlite'), { fileMustExist: true });
  let lock: Database.Database | undefined;
  try {
    lock = new Database(file, { timeout: 0 });
    lock.exec('CREATE TABLE owner_anchor (id INTEGER PRIMARY KEY); INSERT INTO owner_anchor VALUES (1); BEGIN');
    lock.prepare('SELECT id FROM owner_anchor WHERE id = 1').get();
    db.pragma('foreign_keys = ON');
    db.pragma('synchronous = NORMAL');
    db.prepare('INSERT INTO display_decoder_owners VALUES (?)').run(owner);
    return bindPins({ directory, owner, db, lock, protect, requestMaintenance });
  } catch (error) {
    lock?.close();
    db.close();
    throw error;
  }
}

function bindPins({ directory, owner, db, lock, protect, requestMaintenance }: {
  directory: string; owner: string; db: Database.Database; lock: Database.Database; protect: PinContract['protect'];
  requestMaintenance?: () => void;
}): DecoderWriterPins {
  const generation = db.prepare(`
    INSERT INTO display_decoder_active VALUES (?, ?, ?)
    ON CONFLICT(owner, stem) DO UPDATE SET file = excluded.file WHERE file <> excluded.file
  `);
  const child = db.prepare(`
    INSERT INTO display_decoder_child_cursor VALUES (?, ?, ?, ?)
    ON CONFLICT(owner, stem, child) DO UPDATE SET json = excluded.json
  `);
  const clear = db.prepare('DELETE FROM display_decoder_child_cursor WHERE owner = ? AND stem = ?');
  return {
    generation: (indexFile, id) => {
      const stem = basename(indexFile);
      if (generation.run(owner, stem, decoderFile(stem, id)).changes) requestMaintenance?.();
    },
    childCursor: (indexFile, id, cursor) => child.run(owner, basename(indexFile), id, JSON.stringify(cursor)),
    clearChildren: indexFile => clear.run(owner, basename(indexFile)),
    protect,
    workDirectory: scratch(directory, owner),
    close() {
      try {
        rmSync(scratch(directory, owner), { recursive: true, force: true });
        db.prepare('DELETE FROM display_decoder_owners WHERE owner = ?').run(owner);
      } finally { db.close(); lock.close(); }
      rmSync(lockFile(directory, owner), { force: true });
    },
  };
}

/** Reap stale owners only while holding the exclusive display lease. */
export function retireDecoderWriters(db: Database.Database, directory: string): void {
  const owners = db.prepare<[], { owner: string }>('SELECT owner FROM display_decoder_owners');
  const remove = db.prepare('DELETE FROM display_decoder_owners WHERE owner = ?');
  for (const { owner } of owners.all()) {
    const path = lockFile(directory, owner);
    if (!canReap(path)) continue;
    rmSync(scratch(directory, owner), { recursive: true, force: true });
    // A crash after unlink leaves a stale owner whose absent private lock is also proof of death.
    rmSync(path, { force: true });
    remove.run(owner);
  }
}

export function reapOrphanDecoderLock(db: Database.Database, directory: string, file: string): void {
  if (!file.startsWith('writer-') || !file.endsWith('.lock.sqlite')) return;
  const owner = file.slice(7, -12);
  if (!OWNER_ID.test(owner) || db.prepare('SELECT 1 FROM display_decoder_owners WHERE owner = ?').get(owner)) return;
  const path = lockFile(directory, owner);
  if (canReap(path)) rmSync(path, { force: true });
}

function canReap(path: string): boolean {
  let lock: Database.Database | undefined;
  try {
    lock = new Database(path, { fileMustExist: true, timeout: 0 });
    lock.exec('BEGIN EXCLUSIVE');
    return true;
  } catch (error) {
    if (error instanceof Database.SqliteError && error.code.startsWith('SQLITE_BUSY')) return false;
    if (error instanceof Database.SqliteError && error.code === 'SQLITE_CANTOPEN') {
      try { statSync(path); }
      catch (statError) { if ((statError as NodeJS.ErrnoException).code === 'ENOENT') return true; throw statError; }
    }
    throw error;
  } finally { lock?.close(); }
}

