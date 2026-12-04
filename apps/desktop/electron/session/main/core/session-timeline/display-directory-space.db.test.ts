import Database from 'better-sqlite3';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { reclaimDisplayDirectoryPages } from './display-directory-space';

describe('physical session display directory space', () => {
  it.each(['NONE', 'INCREMENTAL'])('reclaims physical pages only when already enabled (%s)', async mode => {
    const directory = await mkdtemp(join(tmpdir(), 'gugu-display-space-'));
    const file = join(directory, 'directory.sqlite');
    const db = new Database(file);
    try {
      db.pragma(`auto_vacuum = ${mode}`);
      db.pragma('journal_mode = WAL');
      db.exec('CREATE TABLE sample (id INTEGER PRIMARY KEY, body BLOB); INSERT INTO sample VALUES (1, zeroblob(64))');
      const insert = db.prepare('INSERT INTO sample VALUES (NULL, zeroblob(1048576))');
      for (let i = 0; i < 8; i += 1) insert.run();
      db.pragma('wal_checkpoint(TRUNCATE)');
      const original = (await stat(file)).size;
      db.exec('DELETE FROM sample WHERE id > 1');
      expect((await stat(file)).size).toBe(original);
      const slices = [];
      for (let i = 0; i < 20; i += 1) {
        const result = reclaimDisplayDirectoryPages(db);
        slices.push(result);
        if (!result.worked) break;
      }
      expect(slices.at(-1)).toEqual({ worked: false });
      if (mode === 'INCREMENTAL') {
        expect(db.pragma('auto_vacuum', { simple: true })).toBe(2);
        expect((await stat(file)).size).toBeLessThan(original / 10);
        expect((await stat(`${file}-wal`)).size).toBe(0);
      } else {
        expect(slices).toEqual([{ worked: false }]);
        expect(db.pragma('auto_vacuum', { simple: true })).toBe(0);
        expect((await stat(file)).size).toBe(original);
      }
      expect(db.prepare('SELECT id, length(body) AS bytes FROM sample').all()).toEqual([{ id: 1, bytes: 64 }]);
      expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
    } finally { db.close(); await rm(directory, { recursive: true, force: true }); }
  });
});
