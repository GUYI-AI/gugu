import Database from 'better-sqlite3';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DISPLAY_REPAIR_ROWS_SCHEMA } from './display-repair-schema';

let directory: string;
let db: Database.Database;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'gugu-display-repair-rowid-'));
  db = new Database(join(directory, 'directory.sqlite'));
  db.pragma('foreign_keys = ON');
  db.exec(`CREATE TABLE segments (
    generation INTEGER NOT NULL, number INTEGER NOT NULL, PRIMARY KEY (generation, number)
  ) WITHOUT ROWID;
  INSERT INTO segments VALUES (1, 0), (2, 0);`);
});

afterEach(async () => {
  db.close();
  await rm(directory, { recursive: true, force: true });
});

const legacySchema = `CREATE TABLE display_repair_rows (
  generation INTEGER NOT NULL, segment INTEGER NOT NULL, seq INTEGER NOT NULL, projection TEXT NOT NULL,
  PRIMARY KEY (generation, segment, seq),
  FOREIGN KEY (generation, segment) REFERENCES segments (generation, number)
) WITHOUT ROWID;`;
const rows = () => db.prepare('SELECT * FROM display_repair_rows ORDER BY generation, segment, seq').all();
const layout = () => (db.prepare("PRAGMA table_list('display_repair_rows')").get() as { wr: number }).wr;
const seed = (count = 3) => {
  const insert = db.prepare('INSERT INTO display_repair_rows VALUES (?, 0, ?, ?)');
  db.transaction(() => {
    for (let seq = 0; seq < count; seq++) insert.run(seq % 2 + 1, seq,
      JSON.stringify({ turn: { id: `turn-${seq}`, items: [] }, outline: { reply: '引用、转义"\\\n' },
        start: { timeline: 'x'.repeat(1800), state: { seq } } }));
  })();
};

describe('display repair projection row layout', () => {
  it('creates an inline-payload table while preserving physical-version uniqueness and references', () => {
    db.exec(DISPLAY_REPAIR_ROWS_SCHEMA);
    expect(layout()).toBe(0);
    seed();
    expect(() => db.prepare('INSERT INTO display_repair_rows VALUES (1, 0, 0, ?)').run('{}')).toThrow(/UNIQUE/);
    expect(() => db.prepare('INSERT INTO display_repair_rows VALUES (9, 0, 9, ?)').run('{}')).toThrow(/FOREIGN KEY/);
    expect(() => db.prepare('INSERT INTO display_repair_rows VALUES (NULL, 0, 9, ?)').run('{}')).toThrow(/NOT NULL/);
  });

  it('keeps the same projection bytes in fewer pages than the experimental index-organized layout', () => {
    db.exec(DISPLAY_REPAIR_ROWS_SCHEMA);
    seed(1000);
    const expected = rows() as { generation: number; segment: number; seq: number; projection: string }[];
    const legacy = new Database(':memory:');
    try {
      legacy.exec(`CREATE TABLE segments (
        generation INTEGER NOT NULL, number INTEGER NOT NULL, PRIMARY KEY (generation, number)
      ) WITHOUT ROWID;
      INSERT INTO segments VALUES (1, 0), (2, 0);`);
      legacy.exec(legacySchema);
      const insert = legacy.prepare('INSERT INTO display_repair_rows VALUES (@generation, @segment, @seq, @projection)');
      legacy.transaction(() => { for (const row of expected) insert.run(row); })();
      expect(legacy.prepare('SELECT * FROM display_repair_rows ORDER BY generation, segment, seq').all()).toEqual(expected);
      const rowidPages = db.pragma('page_count', { simple: true }) as number;
      const legacyPages = legacy.pragma('page_count', { simple: true }) as number;
      expect(rowidPages).toBeLessThan(legacyPages * 0.75);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally { legacy.close(); }
  });
});
