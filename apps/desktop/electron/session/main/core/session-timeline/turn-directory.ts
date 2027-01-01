import { existsSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { RecordImageRef, StoredEcho, TurnFacts } from '@gugu/session-core/session-record';
import type { TranscriptTurn } from '@gugu/session-core/acp';

/** Its version is in its name: another build's directory is not read, and stays for that build. */
const DIRECTORY = 'directory-1.sqlite';
/** How long an operation waits for the other process that has the directory open (the fold writes, the index reads). */
const BUSY_MS = 5_000;

const SCHEMA = `
  CREATE TABLE meta (id TEXT NOT NULL, wrote INTEGER NOT NULL);
  CREATE TABLE segments (segment INTEGER PRIMARY KEY, bytes INTEGER NOT NULL);
  CREATE TABLE turns (seq INTEGER PRIMARY KEY, id TEXT NOT NULL, segment INTEGER NOT NULL, at INTEGER NOT NULL, size INTEGER NOT NULL, began REAL, wrote INTEGER NOT NULL);
  CREATE INDEX turns_wrote ON turns (wrote);
  CREATE INDEX turns_id ON turns (id);
  CREATE TABLE gone (id TEXT NOT NULL, wrote INTEGER NOT NULL);
  CREATE INDEX gone_wrote ON gone (wrote);
  CREATE TABLE names (name INTEGER NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (name, seq)) WITHOUT ROWID;
  CREATE TABLE said (name TEXT NOT NULL, seq INTEGER NOT NULL, n INTEGER NOT NULL, native INTEGER NOT NULL, id TEXT NOT NULL, PRIMARY KEY (name, seq, n)) WITHOUT ROWID;
  CREATE INDEX said_seq ON said (seq);
  CREATE TABLE outline (seq INTEGER PRIMARY KEY, turn TEXT NOT NULL);
  CREATE TABLE pictures (item TEXT PRIMARY KEY, refs TEXT NOT NULL) WITHOUT ROWID;
  PRAGMA user_version = 1;
`;

/** A turn's line in its segment file, and what the turn is looked up by. */
export type TurnLine = { seq: number; at: number; size: number; facts: TurnFacts };
export type TurnSpan = { seq: number; segment: number; at: number; size: number };
/** A turn's line by its id; `wrote`: its place among everything written to the directory. */
export type WrittenTurn = TurnSpan & { id: string; wrote: number };

/** The directory is not the one it was: removed or damaged, it was started again, and covers nothing yet. */
export class DirectoryRenewed extends Error {
  constructor(dir: string) { super(`the directory of the stored turns at ${dir} was started again`); }
}

/**
 * @@@turn-directory - what is known of a generation's stored turns without reading them (`<generation>/directory-1.sqlite`):
 * where each one's line is, when it ran, the names it goes by, what the person said in it, and its outline. A page, a
 * jump to a message, an input's echo, the outline and the search index are each a lookup here and a read of the lines
 * they show, whatever the session's length. The segment files stay the turns' only home: the directory is written from
 * their lines, each file as far as `segments.bytes`, so a file it does not cover (stored by an older build, or cut off
 * between the two writes) is read on from there, once, when something in it is asked for.
 *
 * Opened for each operation: a generation is removed whole while others may read it. What a caller knows of a directory
 * (the segments it covers) is of the one it asked first: an operation that finds another in its place throws
 * `DirectoryRenewed` instead of answering from it.
 */
export class TurnDirectory {
  private key: string | null = null;

  constructor(private readonly dir: string) {}

  /** Throws unless the directory is there and the one asked before. */
  check(): void { this.use(() => undefined); }

  /** How much of a segment's file the directory covers; 0: none of it. */
  covered(segment: number): number {
    return this.use((db) => (db.prepare('SELECT bytes FROM segments WHERE segment = ?').pluck().get(segment) as number | undefined) ?? 0);
  }

  /**
   * The lines a segment's file has from `from` to `to`, unless the directory no longer covers it exactly to `from`.
   * `afresh`: the file is not the one covered before: what the directory has of the segment goes first.
   */
  write(segment: number, from: number, to: number, lines: readonly TurnLine[], pictures: readonly [string, readonly RecordImageRef[]][], afresh = false): boolean {
    return this.use((db) => db.transaction(() => {
      const covered = (db.prepare('SELECT bytes FROM segments WHERE segment = ?').pluck().get(segment) as number | undefined) ?? 0;
      if (!afresh && covered !== from) return false;
      let wrote = db.prepare('SELECT wrote FROM meta').pluck().get() as number;
      const gone = db.prepare('INSERT INTO gone VALUES (?, ?)');
      const drop = db.prepare('DELETE FROM turns WHERE seq = ?');
      if (afresh) for (const { seq, id } of db.prepare('SELECT seq, id FROM turns WHERE segment = ?').all(segment) as { seq: number; id: string }[]) { gone.run(id, ++wrote); drop.run(seq); }
      const idAt = db.prepare('SELECT id FROM turns WHERE seq = ?').pluck();
      const turn = db.prepare('INSERT OR REPLACE INTO turns VALUES (?, ?, ?, ?, ?, ?, ?)');
      const name = db.prepare('INSERT OR IGNORE INTO names VALUES (?, ?)');
      const unsay = db.prepare('DELETE FROM said WHERE seq = ?');
      const say = db.prepare('INSERT OR IGNORE INTO said VALUES (?, ?, ?, ?, ?)');
      const outline = db.prepare('INSERT OR REPLACE INTO outline VALUES (?, ?)');
      for (const { seq, at, size, facts } of lines) {
        const before = idAt.get(seq) as string | undefined;
        if (before !== undefined && before !== facts.id) gone.run(before, ++wrote);
        turn.run(seq, facts.id, segment, at, size, facts.from, ++wrote);
        // A name the turn had when it was written before stays: the reader of a turn found by one checks it (`TurnFold.find`).
        for (const one of facts.names) name.run(nameKey(one), seq);
        unsay.run(seq);
        facts.echoes.forEach((echo, n) => {
          const native = Number(echo.native);
          for (const id of echo.ids) say.run(`i:${id}`, seq, n, native, echo.id);
          for (const source of echo.sources) say.run(`s:${source}`, seq, n, native, echo.id);
        });
        outline.run(seq, JSON.stringify(facts.outline));
      }
      const picture = db.prepare('INSERT OR REPLACE INTO pictures VALUES (?, ?)');
      for (const [item, refs] of pictures) picture.run(item, JSON.stringify(refs));
      db.prepare('INSERT OR REPLACE INTO segments VALUES (?, ?)').run(segment, to);
      db.prepare('UPDATE meta SET wrote = ?').run(wrote);
      return true;
    }).immediate());
  }

  spans(from: number, to: number): TurnSpan[] {
    return this.use((db) => db.prepare('SELECT seq, segment, at, size FROM turns WHERE seq >= ? AND seq < ? ORDER BY seq').all(from, to) as TurnSpan[]);
  }

  outline(from: number, to: number): TranscriptTurn[] {
    return this.use((db) => (db.prepare('SELECT turn FROM outline WHERE seq >= ? AND seq < ? ORDER BY seq').pluck().all(from, to) as string[])
      .map((turn) => JSON.parse(turn) as TranscriptTurn));
  }

  began(segment: number): { seq: number; from: number | null }[] {
    return this.use((db) => db.prepare('SELECT seq, began AS "from" FROM turns WHERE segment = ? ORDER BY seq').all(segment) as { seq: number; from: number | null }[]);
  }

  /** The newest place in `from`…`below` a turn was written at under `name`. */
  find(name: string, from: number, below: number): number | null {
    return this.use((db) => db.prepare('SELECT max(seq) FROM names WHERE name = ? AND seq >= ? AND seq < ?').pluck().get(nameKey(name), from, below) as number | null);
  }

  pictures(item: string): RecordImageRef[] | undefined {
    const refs = this.use((db) => db.prepare('SELECT refs FROM pictures WHERE item = ?').pluck().get(item) as string | undefined);
    return refs === undefined ? undefined : JSON.parse(refs) as RecordImageRef[];
  }

  echoes({ id, sources }: { id: string; sources: readonly string[] }, from: number, to: number): StoredEcho[] {
    const names = [...new Set(sources)].map((one) => `s:${one}`);
    // An input is there by its id, or by every one of its sources in one message.
    const rows = this.use((db) => db.prepare(`
      SELECT said.seq, turns.id AS turn, said.id, said.native FROM (
        SELECT seq, n FROM said WHERE name = ? AND seq >= ? AND seq < ?
        ${names.length ? `UNION SELECT seq, n FROM said WHERE name IN (${names.map(() => '?').join()}) AND seq >= ? AND seq < ? GROUP BY seq, n HAVING count(*) = ${names.length}` : ''}
      ) AS hit JOIN said ON said.seq = hit.seq AND said.n = hit.n JOIN turns ON turns.seq = said.seq
      GROUP BY said.seq, said.n ORDER BY said.seq, said.n`)
      .all(`i:${id}`, from, to, ...(names.length ? [...names, from, to] : [])) as { seq: number; turn: string; id: string; native: number }[]);
    return rows.map((one) => ({ ...one, native: one.native === 1 }));
  }

  /**
   * What was written after `after` (`cursor` of an earlier call; 0: everything), oldest write first, and the ids that no
   * place has any more. `key`: this directory; a cursor of another is not one of its.
   */
  since(key: string | null, after: number): { key: string; cursor: number; whole: boolean; written: WrittenTurn[]; gone: string[] } {
    return this.use((db) => db.transaction(() => {
      const meta = db.prepare('SELECT id, wrote FROM meta').get() as { id: string; wrote: number };
      const from = key === meta.id ? after : 0;
      return {
        key: meta.id, cursor: meta.wrote, whole: key !== meta.id,
        written: db.prepare('SELECT seq, id, segment, at, size, wrote FROM turns WHERE wrote > ? ORDER BY wrote').all(from) as WrittenTurn[],
        gone: db.prepare('SELECT DISTINCT id FROM gone WHERE wrote > ? AND id NOT IN (SELECT id FROM turns)').pluck().all(from) as string[],
      };
    })());
  }

  /** Where the turns of these ids are; one that no place has is left out. */
  byId(ids: readonly string[]): WrittenTurn[] {
    return this.use((db) => {
      const one = db.prepare('SELECT seq, id, segment, at, size, wrote FROM turns WHERE id = ? ORDER BY seq DESC LIMIT 1');
      return ids.flatMap((id) => (one.get(id) as WrittenTurn | undefined) ?? []);
    });
  }

  private use<T>(run: (db: Database.Database) => T): T {
    try { return this.open(run); }
    catch (error) {
      const code = (error as { code?: string }).code;
      if (code !== 'SQLITE_CORRUPT' && code !== 'SQLITE_NOTADB') throw error;
      // It holds nothing the segment files do not: written again from them.
      for (const suffix of ['', '-journal']) rmSync(join(this.dir, `${DIRECTORY}${suffix}`), { force: true });
      return this.open(run);
    }
  }

  private open<T>(run: (db: Database.Database) => T): T {
    if (!existsSync(this.dir)) throw Object.assign(new Error(`no stored turns at ${this.dir}`), { code: 'ENOENT' });
    const db = new Database(join(this.dir, DIRECTORY), { timeout: BUSY_MS });
    try {
      if (db.pragma('user_version', { simple: true }) !== 1) {
        db.transaction(() => {
          if (db.pragma('user_version', { simple: true }) === 1) return;
          db.exec(SCHEMA);
          db.prepare('INSERT INTO meta VALUES (?, 0)').run(randomUUID());
        }).immediate();
      }
      const key = db.prepare('SELECT id FROM meta').pluck().get() as string;
      if ((this.key ??= key) !== key) throw new DirectoryRenewed(this.dir);
      return run(db);
    } finally { db.close(); }
  }
}

/**
 * A name as the directory keys it: 53 bits of it (cyrb53). A turn goes by hundreds of names (each item's id), and two of
 * them that share a key are told apart when the turn is read.
 */
function nameKey(name: string): number {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let at = 0; at < name.length; at += 1) {
    const code = name.charCodeAt(at);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return 4294967296 * (2097151 & b) + (a >>> 0);
}
