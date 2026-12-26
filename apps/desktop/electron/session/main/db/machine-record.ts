import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';
import { inArray, sql } from 'drizzle-orm';
import { db } from './client';
import Database from 'better-sqlite3';
import { CURRENT_DB_FILENAME, RENAMED_FROM_DB_FILENAME } from './default-path';
import { sessionDataAccountId, sessionDataDir } from './session-data-dir';
import { accountProcessModeOn } from '../../../../shared/account-process-mode';
import { isAccountSessionDir } from '../../../../shared/session-layout';
import { dataPath, type DataName } from '@gugu/core/local/state/localData';

// @@@machine-record - What belongs to this computer rather than to an account (device preferences, dependency choices)
// lives in a JSON file under userData: the session database holds one account's data (session-data-dir.ts). On a computer
// that kept it in the session database, the first read adopts that copy once: it is written here, then deleted there.

interface MachineRecordAdoption<T> {
  found: Partial<T>;
  /** Deletes the adopted copy; called after the file holds it. */
  remove(): void;
}

export class MachineRecord<T extends Record<string, unknown>> {
  private loaded: { path: string; value: Partial<T> } | undefined;

  constructor(private readonly file: DataName, private readonly adopt: () => MachineRecordAdoption<T>) {}

  get<K extends keyof T & string>(key: K): T[K] | null {
    return (this.load()[key] as T[K] | undefined) ?? null;
  }

  /** `undefined` deletes the key. */
  set<K extends keyof T & string>(key: K, value: T[K] | undefined): void {
    const next = { ...this.load() };
    if (value === undefined) delete next[key];
    else next[key] = value;
    this.write(next);
  }

  private path(): string {
    return dataPath(app.getPath('userData'), this.file);
  }

  private load(): Partial<T> {
    const path = this.path();
    if (this.loaded?.path === path) return this.loaded.value;
    if (existsSync(path)) {
      // A malformed file throws: the caller reports it, nothing is reset behind the person's back.
      this.loaded = { path, value: JSON.parse(readFileSync(path, 'utf8')) as Partial<T> };
      return this.loaded.value;
    }
    const adoption = this.adopt();
    this.write(adoption.found);
    adoption.remove();
    return this.loaded!.value;
  }

  private write(value: Partial<T>): void {
    const path = this.path();
    mkdirSync(app.getPath('userData'), { recursive: true });
    writeFileSync(`${path}.tmp`, JSON.stringify(value));
    renameSync(`${path}.tmp`, path);
    this.loaded = { path, value };
  }
}

function hasTable(name: string): boolean {
  return db.all(sql`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ${name}`).length > 0;
}

/** Rows of one key-value table, adopted under the record keys they map to (`rows` maps database key → record key). */
export function adoptRows<T extends Record<string, unknown>>(
  table: typeof import('./schema').appSettings | typeof import('./schema').kv,
  tableName: 'app_settings' | 'kv',
  rows: Record<string, keyof T & string>
): MachineRecordAdoption<T> {
  if (accountProcessModeOn()) return adoptFromSharedDatabase<T>(tableName, rows);
  // @@@machine-record-account-dir - Adopted once, so only from an account's own database: one build (#5730) opened a
  // server's sessions in a new database at its userData root, and the record adopted nothing from it while the account's
  // database kept the rows.
  const dir = sessionDataDir();
  if (!isAccountSessionDir(dir, sessionDataAccountId())) {
    throw new Error(`A machine record adopts rows only from an account's session directory, not ${dir}`);
  }
  if (!hasTable(tableName)) return { found: {}, remove: () => undefined };
  const keys = Object.keys(rows);
  const found: Partial<T> = {};
  for (const row of db.select().from(table).where(inArray(table.key, keys)).all()) {
    found[rows[row.key]!] = parsedValue(row.value) as T[keyof T & string];
  }
  return { found, remove: () => { db.delete(table).where(inArray(table.key, keys)).run(); } };
}

// @@@machine-record-account-process - A window whose accounts run in their own processes opens no account's session
// database. The rows a record adopts were kept before it existed (#5726), when every account shared one database at
// userData's root; that one is still the window's until the window splits it into the accounts' directories
// (session-data-dir.ts @@@session-upgrade), and the window adopts before it splits (account-process-host.ts). Read-only:
// the split carries the rows along with the rest, unread once this record holds them.
function adoptFromSharedDatabase<T extends Record<string, unknown>>(
  tableName: 'app_settings' | 'kv',
  rows: Record<string, keyof T & string>
): MachineRecordAdoption<T> {
  const found: Partial<T> = {};
  const adoption = { found, remove: () => undefined };
  const file = [CURRENT_DB_FILENAME, RENAMED_FROM_DB_FILENAME].map(name => join(app.getPath('userData'), name)).find(existsSync);
  if (!file) return adoption;
  const source = new Database(file, { readonly: true, fileMustExist: true });
  try {
    if (!source.prepare('SELECT 1 FROM sqlite_master WHERE type = \'table\' AND name = ?').get(tableName)) return adoption;
    const keys = Object.keys(rows);
    const picked = source.prepare(`SELECT key, value FROM ${tableName} WHERE key IN (${keys.map(() => '?').join(', ')})`).all(...keys) as { key: string; value: string }[];
    for (const row of picked) found[rows[row.key]!] = parsedValue(row.value) as T[keyof T & string];
  } finally { source.close(); }
  return adoption;
}

// Values are JSON, except a migration marker, which holds a bare timestamp.
function parsedValue(value: string): unknown {
  try { return JSON.parse(value); } catch { return value; }
}
