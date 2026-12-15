import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';
import { inArray, sql } from 'drizzle-orm';
import { desktopAccountFacts, HOST_DEPENDENCIES_FILE, machineChanges, readMachineFile, type MachineFacts } from '../../../foundation/machine-facts';
import { db } from './client';
import { accountProcessModeOn } from '../../../../shared/account-process-mode';

// @@@machine-record - What belongs to this computer rather than to an account (device preferences, dependency choices)
// lives in a JSON file under userData: the session database holds one account's data (session-data-dir.ts). On a computer
// that kept it in the session database, the first read adopts that copy once: it is written here, then deleted there.

export interface MachineRecordAdoption<T> {
  found: Partial<T>;
  /** Deletes the adopted copy; called after the file holds it. */
  remove(): void;
}

export class MachineRecord<T extends Record<string, unknown>> {
  private loaded: { path: string; value: Partial<T> } | undefined;

  constructor(
    private readonly file: string,
    private readonly adopt: () => MachineRecordAdoption<T>,
    private readonly replica?: (facts: MachineFacts) => Partial<T>,
  ) {}

  assertWritable(): void {
    if (desktopAccountFacts()) throw new Error('Machine records are read-only in an account process');
  }

  get<K extends keyof T & string>(key: K): T[K] | null {
    return (this.load()[key] as T[K] | undefined) ?? null;
  }

  /** `undefined` deletes the key. */
  set<K extends keyof T & string>(key: K, value: T[K] | undefined): void {
    this.assertWritable();
    const next = { ...this.load() };
    if (value === undefined) delete next[key];
    else next[key] = value;
    this.write(next);
  }

  private path(): string {
    return join(app.getPath('userData'), this.file);
  }

  private load(): Partial<T> {
    const facts = desktopAccountFacts();
    if (facts) {
      if (!this.replica) throw new Error('This machine record belongs to the window');
      return this.replica(facts);
    }
    const path = this.path();
    if (this.loaded?.path === path) return this.loaded.value;
    const value = readMachineFile<T>(path);
    if (value !== undefined) {
      this.loaded = { path, value };
      return value;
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
    if (this.file === HOST_DEPENDENCIES_FILE) machineChanges.emit('dependenciesWritten');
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
  // A window whose accounts run in their own processes has no session database to adopt from: an older copy sits in an
  // account's database, which only that account's process opens (session-data-dir.ts). Its record starts empty.
  if (accountProcessModeOn() || !hasTable(tableName)) return { found: {}, remove: () => undefined };
  const keys = Object.keys(rows);
  const found: Partial<T> = {};
  for (const row of db.select().from(table).where(inArray(table.key, keys)).all()) {
    // Values are JSON, except a migration marker, which holds a bare timestamp.
    let value: unknown = row.value;
    try { value = JSON.parse(row.value); } catch { /* the marker */ }
    found[rows[row.key]!] = value as T[keyof T & string];
  }
  return { found, remove: () => { db.delete(table).where(inArray(table.key, keys)).run(); } };
}
