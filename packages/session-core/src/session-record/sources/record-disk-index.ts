import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { constants, copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export function sourceIndexUnavailable(): Error { return Object.assign(new Error('Record decoder index needs rebuilding'), { code: SOURCE_INDEX_UNAVAILABLE }); }
import type { RecordEntry } from '../contract';
import type { RecordNode } from './record-tree';
import { deliverInSlices, readSlices, SOURCE_INDEX_UNAVAILABLE } from './shared';

/** Private working metadata; immutable generations commit beside the timeline checkpoint. Bodies stay in a separate scratch. */
export class RecordDiskIndex {
  private readonly db!: Database.Database;
  private readonly work: string;
  private spool: Database.Database | null = null;
  private generation?: string;
  private dirty = false;
  private readonly statements = new Map<string, Database.Statement>();
  leaf: string | null = null;
  fresh = false;
  revision = 0;
  constructor(private readonly file?: string, generation?: string, workDir = tmpdir()) {
    mkdirSync(workDir, { recursive: true });
    const work = this.work = mkdtempSync(join(workDir, 'record-index-'));
    try {
      const path = join(work, 'index.sqlite');
      if (generation) {
        if (!file || !/^[0-9a-f-]{36}$/.test(generation)) throw sourceIndexUnavailable();
        copyFileSync(`${file}.${generation}.sqlite`, path, constants.COPYFILE_FICLONE);
      }
      this.db = new Database(path);
      this.db.exec(`PRAGMA cache_size=-1024; PRAGMA temp_store=FILE; PRAGMA mmap_size=0;
        PRAGMA journal_mode=OFF; PRAGMA locking_mode=EXCLUSIVE;`);
      if (!generation) this.db.exec(`CREATE TABLE facts(scope TEXT, key TEXT, value TEXT, revision INTEGER, PRIMARY KEY(scope,key,revision));
        CREATE TABLE forks(at TEXT PRIMARY KEY, parent TEXT, met INTEGER DEFAULT 0, opened INTEGER DEFAULT 0);
        CREATE INDEX fork_parent ON forks(parent); CREATE TABLE checkpoint(value TEXT);`);
      else {
        const saved = this.state<{ generation: string; state?: { revision: number } }>();
        if (saved.generation !== generation || !Number.isSafeInteger(saved.state?.revision)) throw sourceIndexUnavailable();
      }
      this.generation = generation;
      this.db.exec('BEGIN');
    } catch (error) { this.db?.close(); rmSync(work, { recursive: true, force: true }); throw error; }
  }
  state<T>(): T { return JSON.parse((this.db.prepare('SELECT value FROM checkpoint').get() as { value: string }).value) as T; }
  get restored(): boolean { return Boolean(this.generation); }
  save(state: unknown): string | undefined {
    if (!this.file) return undefined;
    if (!this.dirty && this.generation) return this.generation;
    const generation = randomUUID(), target = `${this.file}.${generation}.sqlite`, temporary = `${target}.tmp`;
    mkdirSync(dirname(target), { recursive: true });
    this.db.prepare('DELETE FROM checkpoint').run();
    this.db.prepare('INSERT INTO checkpoint VALUES (?)').run(JSON.stringify({ generation, state }));
    this.db.exec('COMMIT');
    try { this.db.prepare('VACUUM INTO ?').run(temporary); renameSync(temporary, target); }
    finally { this.db.exec('BEGIN'); rmSync(temporary, { force: true }); }
    this.generation = generation; this.dirty = false;
    return generation;
  }
  private query(sql: string) {
    let statement = this.statements.get(sql);
    if (!statement) { statement = this.db.prepare(sql); this.statements.set(sql, statement); }
    return statement;
  }
  put(scope: string, key: string, value: unknown = true): void {
    this.dirty = true;
    this.query('INSERT OR REPLACE INTO facts VALUES (?,?,?,?)').run(scope, key, JSON.stringify(value), this.revision);
  }
  get<T>(scope: string, key: string): T | undefined {
    const row = this.query('SELECT value FROM facts WHERE scope=? AND key=? AND revision<=? ORDER BY revision DESC LIMIT 1').get(scope, key, this.revision) as { value: string } | undefined;
    return row ? JSON.parse(row.value) as T : undefined;
  }
  has(scope: string, key?: string): boolean {
    return Boolean(key === undefined ? this.query('SELECT 1 FROM facts WHERE scope=? AND revision<=? LIMIT 1').get(scope, this.revision)
      : this.query('SELECT 1 FROM facts WHERE scope=? AND key=? AND revision<=? LIMIT 1').get(scope, key, this.revision));
  }
  keys(scope: string, revision = this.revision): string[] {
    return (this.query('SELECT key FROM facts WHERE scope=? AND revision<=? GROUP BY key ORDER BY MIN(rowid)').all(scope, revision) as { key: string }[]).map(row => row.key);
  }
  values<T>(scope: string): T[] { return this.keys(scope).map(key => this.get<T>(scope, key)!); }
  set(scope: string): { has(key: string): boolean; add(key: string): unknown } {
    return { has: key => this.has(scope, key), add: key => { this.put(scope, key); return this.set(scope); } };
  }
  reset(keepForks = false): void {
    this.dirty = true; this.discardEntries();
    this.db.exec(`DELETE FROM facts; ${keepForks ? 'UPDATE forks SET met=0, opened=0' : 'DELETE FROM forks'};`);
    this.leaf = null; this.fresh = false; this.revision = 0;
  }
  restoreForks(): void {
    this.db.prepare(`UPDATE forks SET
      met=COALESCE(json_extract((SELECT value FROM facts WHERE scope='forks' AND key=forks.at AND revision<=? ORDER BY revision DESC LIMIT 1),'$.met'),0),
      opened=COALESCE(json_extract((SELECT value FROM facts WHERE scope='forks' AND key=forks.at AND revision<=? ORDER BY revision DESC LIMIT 1),'$.opened'),0)`).run(this.revision, this.revision);
  }
  keep(node: RecordNode): boolean {
    this.dirty = true;
    for (let after: string | null = null;;) {
      const fork = this.query('SELECT at,met FROM forks WHERE (at=? OR parent=?) AND (? IS NULL OR at>?) ORDER BY at LIMIT 1')
        .get(node.id, node.parent, after, after) as { at: string; met: number } | undefined;
      if (!fork) break;
      after = fork.at;
      if (fork.at === node.id) { this.query('UPDATE forks SET opened=0 WHERE at=?').run(fork.at); this.put('forks', fork.at, { met: fork.met, opened: 0 }); }
      else if (!fork.met) { this.query('UPDATE forks SET met=1,opened=1 WHERE at=?').run(fork.at); this.put('forks', fork.at, { met: 1, opened: 1 }); }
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
    if (!entries.length) return;
    if (!this.spool) { this.spool = new Database(''); this.spool.exec(`PRAGMA cache_size=-1024; PRAGMA temp_store=FILE;
      PRAGMA journal_mode=OFF; CREATE TABLE entries(id INTEGER PRIMARY KEY, owner TEXT, value TEXT); CREATE INDEX entry_owner ON entries(owner,id); BEGIN;`); }
    this.spool.prepare('INSERT INTO entries(owner,value) VALUES (?,?)').run(owner, JSON.stringify(entries));
  }
  discardEntries(): void { this.spool?.close(); this.spool = null; }
  *batches(owner = '', after = 0, stopped = () => false): Generator<[number, RecordEntry[]]> {
    while (this.spool && !stopped()) {
      const row = this.spool.prepare('SELECT id,value FROM entries WHERE owner=? AND id>? ORDER BY id LIMIT 1').get(owner, after) as { id: number; value: string } | undefined;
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
  close(): void { if (this.db.open) { this.discardEntries(); this.db.close(); rmSync(this.work, { recursive: true, force: true }); } }
}
