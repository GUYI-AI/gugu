import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { retireDisplayHistory, unlinkRetiredDisplaySegments } from './display-generation-gc';
import { initializeDisplayLease, tryWithDisplayGcLease, withDisplayReadLease } from './display-lease';
import { createDisplayMaintenance } from './display-maintenance';
import { DISPLAY_REPAIR_ROWS_SCHEMA, DISPLAY_REPAIR_SETTLEMENTS_SCHEMA } from './display-repair-schema';
import { openDisplayStore, sessionDisplayDirectory } from './display-store';

const busy = vi.hoisted(() => ({ file: '', failures: 0 }));
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, rm: (file: Parameters<typeof fs.rm>[0], options?: Parameters<typeof fs.rm>[1]) => {
    if (file === busy.file && busy.failures > 0) {
      busy.failures -= 1;
      return Promise.reject(Object.assign(new Error('display file still in use'), { code: 'EBUSY' }));
    }
    return fs.rm(file, options);
  } };
});

const sessionId = 'gc-fixture';
let userData: string;
let directory: string;
let db: Database.Database;

function connect(): Database.Database {
  const connection = new Database(join(directory, 'directory.sqlite'));
  connection.pragma('foreign_keys = ON');
  return connection;
}

beforeEach(async () => {
  userData = await mkdtemp(join(tmpdir(), 'gugu-display-gc-'));
  directory = sessionDisplayDirectory(userData, sessionId);
  await (await openDisplayStore(userData, sessionId)).close();
  await initializeDisplayLease({ userData, sessionId });
  db = connect();
  db.prepare("INSERT INTO head VALUES (1, 4, 8, '{}')").run();
});

afterEach(async () => {
  db.close();
  // Deleting the fixture must not race a scheduled maintenance slice recreating SQLite sidecars.
  for (;;) {
    const removed = await tryWithDisplayGcLease({ userData, sessionId },
      () => rm(userData, { recursive: true, force: true }));
    if (removed.acquired) break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
});

async function generation(id: number): Promise<string> {
  const file = `s1-g${id}-${randomUUID()}.jsonl`;
  db.prepare("INSERT INTO segments VALUES (?, 1, ?, '{}')").run(id, file);
  db.prepare("INSERT INTO turn_versions VALUES (?, 1, 'turn', 1, 0, 10, 'sha')").run(id);
  db.prepare("INSERT INTO display_repair_rows VALUES (?, 1, 1, '{}')").run(id);
  await writeFile(join(directory, file), String(id));
  return file;
}

const count = (sql: string) => db.prepare<[], { n: number }>(sql).get()?.n;
const runGc = <T>(work: () => Promise<T>) => tryWithDisplayGcLease({ userData, sessionId }, work);

describe('retired session display generations', () => {
  it('removes stale lineages, projections and files, keeping current, mixed and repair positions', async () => {
    const files = await Promise.all([1, 2, 3, 4, 5, 6].map(generation));
    db.exec(`
      INSERT INTO segment_heads VALUES (1, 1, 1), (4, 1, 4);
      INSERT INTO turns VALUES (1, 'turn', 1, 1, 1), (4, 'turn', 1, 1, 4);
      INSERT INTO outline VALUES (1, 1, 'turn', '{}'), (4, 1, 'turn', '{}');
      INSERT INTO decoder_index VALUES (1, 'scope', 'key', '1'), (4, 'scope', 'key', '4');
      INSERT INTO journal_display (seq, turnId, nativeGeneration, nativeSegment) VALUES (1, 'turn', 2, 1);
      INSERT INTO display_repairs VALUES (2, 1, 3), (5, 1, 6);
    `);
    const result = await runGc(async () => {
      for (let i = 0; i < 6 && retireDisplayHistory(db); i += 1) { /* drain the fixture */ }
      return unlinkRetiredDisplaySegments(db, directory);
    });
    expect(result).toEqual({ acquired: true, value: true });
    expect(db.prepare('SELECT generation FROM segments ORDER BY generation').pluck().all()).toEqual([2, 3, 4]);
    expect(db.prepare('SELECT generation FROM display_repair_rows ORDER BY generation').pluck().all()).toEqual([2, 3, 4]);
    expect(db.prepare('SELECT generation FROM turn_versions ORDER BY generation').pluck().all()).toEqual([2, 3, 4]);
    expect(db.prepare('SELECT generation, replacement FROM display_repairs').all()).toEqual([{ generation: 2, replacement: 3 }]);
    expect(db.prepare('SELECT lineage FROM outline').pluck().all()).toEqual([4]);
    expect(db.prepare('SELECT lineage FROM decoder_index').pluck().all()).toEqual([4]);
    await Promise.all([1, 5, 6].map(id => expect(readFile(join(directory, files[id - 1]))).rejects.toMatchObject({ code: 'ENOENT' })));
    await Promise.all([2, 3, 4].map(id => expect(readFile(join(directory, files[id - 1]), 'utf8')).resolves.toBe(String(id))));
    expect(db.pragma('foreign_key_check')).toEqual([]);
  });

  it('retries durable unlinks after directory close and after the file is already gone', async () => {
    const first = await generation(1);
    const second = await generation(2);
    await runGc(async () => {
      expect(retireDisplayHistory(db)).toBe(true);
      expect(retireDisplayHistory(db)).toBe(true);
    });
    expect(count('SELECT count(*) AS n FROM display_pending_unlink')).toBe(2);
    await expect(readFile(join(directory, first), 'utf8')).resolves.toBe('1');
    db.close();
    await rm(join(directory, second));
    db = connect();
    await runGc(() => unlinkRetiredDisplaySegments(db, directory));
    expect(count('SELECT count(*) AS n FROM display_pending_unlink')).toBe(0);
    await expect(readFile(join(directory, first))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(join(directory, second))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('does not retire positions while another connection holds a reader lease', async () => {
    await generation(1);
    await withDisplayReadLease({ userData, sessionId }, async () => {
      const result = await runGc(async () => retireDisplayHistory(db));
      expect(result).toEqual({ acquired: false });
    });
    expect(count('SELECT count(*) AS n FROM segments')).toBe(1);
    await expect(runGc(async () => retireDisplayHistory(db))).resolves.toEqual({ acquired: true, value: true });
  });

  it('retries after the last reader goes away without another write or maintenance request', async () => {
    const file = join(directory, await generation(1));
    const report = vi.fn();
    const schedule = createDisplayMaintenance(report);
    await withDisplayReadLease({ userData, sessionId }, async () => {
      schedule({ userData, sessionId });
      schedule({ userData, sessionId });
      await new Promise(resolve => setTimeout(resolve, 300));
      await expect(readFile(file, 'utf8')).resolves.toBe('1');
    });
    await vi.waitFor(async () => {
      expect(count('SELECT count(*) AS n FROM segments')).toBe(0);
      await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
    });
    expect(report).not.toHaveBeenCalled();
  });

  it('wakes at the persisted unlink retry deadline and sweeps orphaned writes', async () => {
    const file = await generation(1);
    await runGc(async () => { retireDisplayHistory(db); });
    const name = `s1-g2-${randomUUID()}.jsonl.tmp`;
    await writeFile(join(directory, name), 'uncommitted');
    busy.file = join(directory, file);
    busy.failures = 1;
    const now = Date.now() - 29_500;
    await runGc(() => unlinkRetiredDisplaySegments(db, directory, now));
    expect(busy.failures).toBe(0);
    expect(db.prepare('SELECT retryAt FROM display_pending_unlink').pluck().get()).toBe(now + 30_000);
    const report = vi.fn();
    createDisplayMaintenance(report)({ userData, sessionId });
    await vi.waitFor(() => expect(readFile(join(directory, name))).rejects.toMatchObject({ code: 'ENOENT' }));
    await expect(readFile(join(directory, file), 'utf8')).resolves.toBe('1');
    await vi.waitFor(() => expect(count('SELECT count(*) AS n FROM display_pending_unlink')).toBe(0));
    await expect(readFile(join(directory, file))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(report).not.toHaveBeenCalled();
  });

  it('retires old projections without starting an exclusive legacy table rebuild', async () => {
    db.exec('DROP TABLE display_repair_rows');
    db.exec(DISPLAY_REPAIR_ROWS_SCHEMA.replace(/;$/, ' WITHOUT ROWID;'));
    db.exec(DISPLAY_REPAIR_SETTLEMENTS_SCHEMA);
    await generation(1);
    await generation(4);
    db.prepare('INSERT INTO segment_heads VALUES (4, 1, 4)').run();
    db.prepare('UPDATE display_repair_rows SET projection = ? WHERE generation = 4').run('"retained"');
    const report = vi.fn();
    createDisplayMaintenance(report)({ userData, sessionId });
    await vi.waitFor(() => expect(count('SELECT count(*) AS n FROM display_repair_rows')).toBe(1));
    const layout = db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'display_repair_rows'").pluck().get();
    expect(layout).toMatch(/WITHOUT ROWID/i);
    expect(db.prepare('SELECT generation, projection FROM display_repair_rows').all()).toEqual([
      { generation: 4, projection: '"retained"' },
    ]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(report).not.toHaveBeenCalled();
  });

  it('bounds foreign key checks to the retired physical position', () => {
    const plan = db.prepare<[number, number], { detail: string }>(
      'EXPLAIN QUERY PLAN DELETE FROM turn_versions WHERE generation = ? AND segment = ?',
    ).all(1, 1).map(row => row.detail);
    expect(plan).toEqual(expect.arrayContaining([
      expect.stringMatching(/SEARCH turns USING (?:COVERING )?INDEX display_turns_by_version .*generation=\?.*segment=\?.*turnId=\?/),
      expect.stringMatching(/SEARCH journal_display USING (?:COVERING )?INDEX display_journal_by_version .*nativeGeneration=\?.*nativeSegment=\?.*turnId=\?/),
    ]));
  });
});
