import Database from 'better-sqlite3';
import type { RecordEntry } from '../contract';
import type { RecordNode } from './record-tree';
import { deliverInSlices, readSlices } from './shared';

/** Disposable, file-backed scratch: SQLite unlinks it on close, including failed/aborted opens. */
export class RecordDiskIndex {
  private readonly db = new Database('');
  private readonly statements = new Map<string, Database.Statement>();
  leaf: string | null = null;
  fresh = false;
  revision = 0;
  constructor() {
    try { this.db.exec(`PRAGMA cache_size=-1024; PRAGMA temp_store=FILE; PRAGMA mmap_size=0;
      PRAGMA journal_mode=OFF;
      CREATE TABLE facts(scope TEXT, key TEXT, value TEXT, revision INTEGER, PRIMARY KEY(scope,key));
      CREATE TABLE forks(at TEXT PRIMARY KEY, parent TEXT, met INTEGER DEFAULT 0, opened INTEGER DEFAULT 0);
      CREATE INDEX fork_parent ON forks(parent);
      CREATE TABLE entries(id INTEGER PRIMARY KEY, owner TEXT, value TEXT); CREATE INDEX entry_owner ON entries(owner,id); BEGIN;`);
    } catch (error) { this.close(); throw error; }
  }
  private query(sql: string) {
    let statement = this.statements.get(sql);
    if (!statement) { statement = this.db.prepare(sql); this.statements.set(sql, statement); }
    return statement;
  }
  put(scope: string, key: string, value: unknown = true): void {
    this.query('INSERT INTO facts VALUES (?,?,?,?) ON CONFLICT(scope,key) DO UPDATE SET value=excluded.value,revision=MIN(facts.revision,excluded.revision)').run(scope, key, JSON.stringify(value), this.revision);
  }
  get<T>(scope: string, key: string): T | undefined {
    const row = this.query('SELECT value FROM facts WHERE scope=? AND key=?').get(scope, key) as { value: string } | undefined;
    return row ? JSON.parse(row.value) as T : undefined;
  }
  has(scope: string, key?: string): boolean {
    return Boolean(key === undefined ? this.query('SELECT 1 FROM facts WHERE scope=? LIMIT 1').get(scope)
      : this.query('SELECT 1 FROM facts WHERE scope=? AND key=?').get(scope, key));
  }
  keys(scope: string, revision = this.revision): string[] {
    return (this.query('SELECT key FROM facts WHERE scope=? AND revision<=? ORDER BY rowid').all(scope, revision) as { key: string }[]).map(row => row.key);
  }
  values<T>(scope: string): T[] { return this.keys(scope).map(key => this.get<T>(scope, key)!); }
  set(scope: string): { has(key: string): boolean; add(key: string): unknown } {
    return { has: key => this.has(scope, key), add: key => { this.put(scope, key); return this.set(scope); } };
  }
  reset(keepForks = false): void {
    this.db.exec(`DELETE FROM facts; DELETE FROM entries; ${keepForks ? 'UPDATE forks SET met=0, opened=0' : 'DELETE FROM forks'};`);
    this.leaf = null; this.fresh = false; this.revision = 0;
  }
  keep(node: RecordNode): boolean {
    for (const fork of this.query('SELECT at,parent,met FROM forks WHERE at=? OR parent=?').iterate(node.id, node.parent) as Iterable<{ at: string; parent: string; met: number }>) {
      if (fork.at === node.id) this.query('UPDATE forks SET opened=0 WHERE at=?').run(fork.at);
      else if (!fork.met) this.query('UPDATE forks SET met=1,opened=1 WHERE at=?').run(fork.at);
    }
    if (this.query('SELECT 1 FROM forks WHERE opened=1 LIMIT 1').get()) return false;
    if (node.kind !== 'line' && node.parent !== null && this.leaf !== null && node.parent !== this.leaf
      && !this.query('SELECT 1 FROM forks WHERE at=?').get(node.id)) {
      this.query('INSERT INTO forks(at,parent) VALUES (?,?)').run(node.id, node.parent); this.fresh = true;
    }
    this.leaf = node.id;
    return true;
  }
  append(entries: RecordEntry[], owner = ''): void {
    if (entries.length) this.query('INSERT INTO entries(owner,value) VALUES (?,?)').run(owner, JSON.stringify(entries));
  }
  discardEntries(): void { this.db.exec('DELETE FROM entries'); }
  *batches(owner = '', after = 0, stopped = () => false): Generator<[number, RecordEntry[]]> {
    while (!stopped()) {
      const row = this.query('SELECT id,value FROM entries WHERE owner=? AND id>? ORDER BY id LIMIT 1').get(owner, after) as { id: number; value: string } | undefined;
      if (!row) return;
      after = row.id;
      yield [after, JSON.parse(row.value) as RecordEntry[]];
    }
  }
  async drain(deliver: (entries: RecordEntry[]) => void, stopped: () => boolean, owner = '', after = 0): Promise<number> {
    const pause = readSlices();
    for (const [id, entries] of this.batches(owner, after, stopped)) {
      if (stopped()) break;
      await deliverInSlices(entries, deliver, stopped, pause);
      after = id;
    }
    return after;
  }
  close(): void { if (this.db.open) this.db.close(); }
}
