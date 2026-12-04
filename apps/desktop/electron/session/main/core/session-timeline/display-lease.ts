import Database from 'better-sqlite3';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';

export type DisplayLeaseSession = { userData: string; sessionId: string };

export function assertDisplaySessionId(sessionId: string): void {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) throw new Error('Invalid session ID for display storage');
}

function leaseDirectory(userData: string): string {
  return join(userData, 'session-display-leases');
}

function leaseFile({ userData, sessionId }: DisplayLeaseSession): string {
  assertDisplaySessionId(sessionId);
  // The lease inode outlives the session's display directory, including permanent deletion.
  return join(leaseDirectory(userData), `${sessionId}.sqlite`);
}

function busy(error: unknown): boolean {
  return error instanceof Database.SqliteError && error.code.startsWith('SQLITE_BUSY');
}

function requireRollbackJournal(db: Database.Database): void {
  // An exclusive SQLite transaction in WAL mode still allows readers.
  if (db.pragma('journal_mode', { simple: true }) !== 'delete') {
    throw new Error('A session display lease requires SQLite delete journal mode');
  }
}

async function waitForLease<T>(take: () => T, signal?: AbortSignal): Promise<T> {
  for (;;) {
    signal?.throwIfAborted();
    try { return take(); }
    catch (error) {
      if (!busy(error)) throw error;
      await setTimeout(10, undefined, { signal });
    }
  }
}

/** The writable preparation path creates the gate before any read-only worker can use it. */
export async function initializeDisplayLease(session: DisplayLeaseSession): Promise<void> {
  const file = leaseFile(session);
  await mkdir(leaseDirectory(session.userData), { recursive: true, mode: 0o700 });
  await waitForLease(() => {
    const db = new Database(file, { timeout: 0 });
    try {
      requireRollbackJournal(db);
      if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'lease_anchor' AND type = 'table'").get()) return;
      db.transaction(() => {
        db.exec(`
          CREATE TABLE IF NOT EXISTS lease_anchor (id INTEGER PRIMARY KEY CHECK (id = 1));
          INSERT OR IGNORE INTO lease_anchor VALUES (1);
        `);
      }).immediate();
    } finally { db.close(); }
  });
}

/** The caller keeps this through completion of the actual file reads and any repair. */
export async function acquireDisplayReadLease(session: DisplayLeaseSession, signal?: AbortSignal): Promise<() => void> {
  const file = leaseFile(session);
  const db = await waitForLease(() => {
    const connection = new Database(file, { readonly: true, fileMustExist: true, timeout: 0 });
    try {
      connection.exec('BEGIN DEFERRED');
      // BEGIN and SELECT of a constant do not take a page-backed shared lock.
      connection.prepare('SELECT id FROM lease_anchor WHERE id = 1').get();
      requireRollbackJournal(connection);
      return connection;
    } catch (error) {
      connection.close();
      throw error;
    }
  }, signal);
  return () => db.close();
}

export async function withDisplayReadLease<T>(
  session: DisplayLeaseSession, work: () => Promise<T>, signal?: AbortSignal,
): Promise<T> {
  const release = await acquireDisplayReadLease(session, signal);
  try {
    signal?.throwIfAborted();
    return await work();
  }
  finally { release(); }
}

export async function tryWithDisplayGcLease<T>(
  session: DisplayLeaseSession, work: () => Promise<T>,
): Promise<{ acquired: false } | { acquired: true; value: T }> {
  const db = new Database(leaseFile(session), { fileMustExist: true, timeout: 0 });
  try {
    try { db.exec('BEGIN EXCLUSIVE'); }
    catch (error) {
      if (!busy(error)) throw error;
      return { acquired: false };
    }
    requireRollbackJournal(db);
    return { acquired: true, value: await work() };
  } finally {
    // A busy writer must not keep a pending lock while a reader awaits a repair worker.
    db.close();
  }
}
