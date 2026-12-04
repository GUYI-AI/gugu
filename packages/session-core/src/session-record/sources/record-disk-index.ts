import Database from '#record-disk-sqlite';
import type BetterSqlite3 from 'better-sqlite3';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { deserialize, serialize } from 'node:v8';

export function sourceIndexUnavailable(): Error { return Object.assign(new Error('Record decoder index needs rebuilding'), { code: SOURCE_INDEX_UNAVAILABLE }); }
import type { RecordEntry } from '../contract';
import type { RecordNode } from './record-tree';
import { deliverInSlices, readSlices, SOURCE_INDEX_UNAVAILABLE, type RecordDecoderPins } from './shared';

type DecoderDatabase = InstanceType<typeof Database>;

/** Private working metadata; immutable generations commit beside the timeline checkpoint. Bodies stay in a separate scratch. */
export class RecordDiskIndex {
  private readonly db!: DecoderDatabase;
  private readonly work: string;
  private readonly path: string;
  private spool = false;
  private generation?: string;
  private dirty = false;
  private branched = false;
  private readonly statements = new Map<string, BetterSqlite3.Statement>();
  leaf: string | null = null;
  fresh = false;
  revision = 0;
  constructor(private readonly file?: string, generation?: string, workDir = tmpdir(),
    private readonly pins?: RecordDecoderPins) {
    mkdirSync(workDir, { recursive: true });
    const work = this.work = mkdtempSync(join(workDir, 'record-index-'));
    try {
      const path = this.path = join(work, 'index.sqlite');
      if (generation) {
        if (!file || !/^[0-9a-f-]{36}$/.test(generation)) throw sourceIndexUnavailable();
        copyFileSync(`${file}.${generation}.sqlite`, path, constants.COPYFILE_FICLONE);
      }
      this.db = new Database(path);
      // Every record line probes the 'seen' keys at random: a 1.55 GB record's index is about 17 MB, and with a 1 MB page
      // cache most probes went to the file. 8 MB halves that time; a larger cache measured no faster. The cache is native
      // memory, filled only as pages are read, at most 8 MB per open index.
      this.db.exec(`PRAGMA cache_size=-8192; PRAGMA temp_store=FILE; PRAGMA mmap_size=0;
        PRAGMA journal_mode=OFF; PRAGMA locking_mode=EXCLUSIVE;`);
      if (!generation) this.db.exec(`CREATE TABLE facts(scope TEXT, key TEXT, value TEXT, revision INTEGER, PRIMARY KEY(scope,key,revision));
        CREATE TABLE forks(at TEXT PRIMARY KEY, parent TEXT, met INTEGER DEFAULT 0, opened INTEGER DEFAULT 0);
        CREATE INDEX fork_parent ON forks(parent); CREATE TABLE checkpoint(value TEXT);`);
      else {
        const saved = this.state<{ generation: string; state?: { revision: number } }>();
        if (saved.generation !== generation || !Number.isSafeInteger(saved.state?.revision)) throw sourceIndexUnavailable();
      }
      if (file && generation) this.pins?.generation(file, generation);
      this.generation = generation;
      this.branched = Boolean(this.db.prepare('SELECT 1 FROM forks LIMIT 1').get());
      this.db.exec('BEGIN');
    } catch (error) { this.db?.close(); rmSync(work, { recursive: true, force: true }); throw error; }
  }
  state<T>(): T { return JSON.parse((this.db.prepare('SELECT value FROM checkpoint').get() as { value: string }).value) as T; }
  get restored(): boolean { return Boolean(this.generation); }
  save(state: unknown, refresh = false): string | undefined {
    if (!this.file) return undefined;
    if (!refresh && !this.dirty && this.generation) return this.generation;
    const generation = randomUUID(), target = `${this.file}.${generation}.sqlite`, temporary = `${target}.tmp`;
    mkdirSync(dirname(target), { recursive: true });
    this.db.prepare('DELETE FROM checkpoint').run();
    this.db.prepare('INSERT INTO checkpoint VALUES (?)').run(JSON.stringify({ generation, state }));
    this.db.exec('COMMIT');
    // Committed with no journal, the working file is the complete database: a clone shares its blocks instead of
    // rewriting every page at each checkpoint.
    try { copyFileSync(this.path, temporary, constants.COPYFILE_FICLONE); renameSync(temporary, target); }
    finally { this.db.exec('BEGIN'); rmSync(temporary, { force: true }); }
    this.pins?.generation(this.file, generation);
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
  has(scope: string, key: string): boolean {
    return Boolean(this.query('SELECT 1 FROM facts WHERE scope=? AND key=? AND revision<=? LIMIT 1').get(scope, key, this.revision));
  }
  visit(key: string, replay = false): boolean {
    if (replay && key) {
      const row = this.query("SELECT revision FROM facts WHERE scope='seen' AND key=? ORDER BY revision LIMIT 1").get(key) as { revision: number } | undefined;
      if (!row || row.revision > this.revision + 1) throw sourceIndexUnavailable();
      if (row.revision <= this.revision) return false;
      this.revision++; return true;
    }
    const fresh = !key || this.query(`INSERT OR REPLACE INTO facts SELECT 'seen',?,'true',? WHERE NOT EXISTS
      (SELECT 1 FROM facts WHERE scope='seen' AND key=? AND revision<=?)`).run(key, this.revision + 1, key, this.revision).changes > 0;
    if (fresh) { this.revision++; this.dirty = true; }
    return fresh;
  }
  keys(scope: string, revision = this.revision): string[] {
    return (this.query('SELECT key FROM facts WHERE scope=? AND revision<=? GROUP BY key ORDER BY MIN(rowid)').all(scope, revision) as { key: string }[]).map(row => row.key);
  }
  /** Visit insertion-ordered keys in bounded pages so callers can await or write between keys. */
  *orderedKeys(scope: string): Generator<string> {
    const page = this.query(`SELECT rowid AS slot, key FROM facts AS fact
      WHERE rowid>? AND scope=? AND revision<=? AND rowid=(
        SELECT MIN(rowid) FROM facts WHERE scope=fact.scope AND key=fact.key AND revision<=?
      ) ORDER BY rowid LIMIT 64`);
    let after = 0;
    for (;;) {
      const rows = page.all(after, scope, this.revision, this.revision) as { slot: number; key: string }[];
      if (!rows.length) return;
      for (const row of rows) yield row.key;
      after = rows[rows.length - 1]!.slot;
    }
  }
  values<T>(scope: string): T[] { return this.keys(scope).map(key => this.get<T>(scope, key)!); }
  set(scope: string): { has(key: string): boolean; add(key: string): unknown } {
    return { has: key => this.has(scope, key), add: key => { this.put(scope, key); return this.set(scope); } };
  }
  reset(keepForks = false, keepSeen = false): void {
    this.dirty = true; this.discardEntries();
    this.db.exec(`DELETE FROM facts ${keepSeen ? "WHERE scope!='seen'" : ''}; ${keepForks ? 'UPDATE forks SET met=0, opened=0' : 'DELETE FROM forks'};`);
    if (!keepForks) this.branched = false;
    this.leaf = null; this.fresh = false; this.revision = 0;
  }
  rewind(revision: number): void {
    if (revision === this.revision) return;
    this.db.prepare("DELETE FROM facts WHERE revision>? AND scope!='seen'").run(revision);
    this.revision = revision; this.dirty = true;
    this.restoreForks();
  }
  restoreForks(): void {
    this.db.prepare(`UPDATE forks SET
      met=COALESCE(json_extract((SELECT value FROM facts WHERE scope='forks' AND key=forks.at AND revision<=? ORDER BY revision DESC LIMIT 1),'$.met'),0),
      opened=COALESCE(json_extract((SELECT value FROM facts WHERE scope='forks' AND key=forks.at AND revision<=? ORDER BY revision DESC LIMIT 1),'$.opened'),0)`).run(this.revision, this.revision);
  }
  keep(node: RecordNode): boolean {
    this.dirty = true;
    for (let after: string | null = null; this.branched;) {
      const fork = this.query('SELECT at,met FROM forks WHERE (at=? OR parent=?) AND (? IS NULL OR at>?) ORDER BY at LIMIT 1')
        .get(node.id, node.parent, after, after) as { at: string; met: number } | undefined;
      if (!fork) break;
      after = fork.at;
      if (fork.at === node.id) { this.query('UPDATE forks SET opened=0 WHERE at=?').run(fork.at); this.put('forks', fork.at, { met: fork.met, opened: 0 }); }
      else if (!fork.met) { this.query('UPDATE forks SET met=1,opened=1 WHERE at=?').run(fork.at); this.put('forks', fork.at, { met: 1, opened: 1 }); }
    }
    if (this.branched && this.query('SELECT 1 FROM forks WHERE opened=1 LIMIT 1').get()) return false;
    if (node.kind !== 'line' && node.parent !== null && this.leaf !== null && node.parent !== this.leaf
      && (!this.branched || !this.query('SELECT 1 FROM forks WHERE at=?').get(node.id))) {
      this.query('INSERT INTO forks(at,parent) VALUES (?,?)').run(node.id, node.parent); this.fresh = this.branched = true;
    }
    this.leaf = node.id;
    return true;
  }
  append(entries: RecordEntry[], owner = ''): void {
    if (!entries.length) return;
    if (!this.spool) { mkdirSync(join(this.work, 'entries')); this.spool = true; }
    const value = serialize(entries), header = Buffer.allocUnsafe(4);
    header.writeUInt32LE(value.length);
    appendFileSync(this.bodyFile(owner), Buffer.concat([header, value]));
  }
  private bodyFile(owner: string): string { return join(this.work, 'entries', createHash('sha256').update(owner).digest('hex')); }
  discardEntries(): void { if (this.spool) rmSync(join(this.work, 'entries'), { recursive: true, force: true }); this.spool = false; }
  *batches(owner = '', after = 0, stopped = () => false): Generator<[number, RecordEntry[]]> {
    if (!this.spool || !existsSync(this.bodyFile(owner))) return;
    const file = openSync(this.bodyFile(owner), 'r'), header = Buffer.allocUnsafe(4);
    try { while (this.spool && !stopped()) {
      const got = readSync(file, header, 0, 4, after);
      if (!got) return;
      if (got !== 4) throw new Error('Incomplete record entry frame');
      const value = Buffer.allocUnsafe(header.readUInt32LE());
      for (let offset = 0; offset < value.length;) {
        const read = readSync(file, value, offset, value.length - offset, after + 4 + offset);
        if (!read) throw new Error('Incomplete record entry batch');
        offset += read;
      }
      after += 4 + value.length;
      yield [after, deserialize(value) as RecordEntry[]];
    } } finally { closeSync(file); }
  }
  async drain(deliver: (entries: RecordEntry[]) => unknown, stopped: () => boolean, owner = '', after = 0): Promise<number> {
    const pause = readSlices();
    for (const [id, entries] of this.batches(owner, after, stopped)) {
      if (stopped()) break;
      await deliverInSlices(entries, deliver, stopped, pause);
      after = id;
    }
    return after;
  }
  close(): void { if (this.db.isOpen) { this.discardEntries(); this.db.close(); rmSync(this.work, { recursive: true, force: true }); } }
}
