import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { decoderChildPrefix, decoderFile, openDecoderWriterPins } from './display-decoder-pins';
import { tryWithDisplayGcLease, withDisplayReadLease } from './display-lease';
import { createDisplayMaintenance } from './display-maintenance';
import { openDisplayStore, sessionDisplayDirectory } from './display-store';

let userData: string;
let directory: string;
let db: Database.Database;
const sessionId = 'decoder-gc';

beforeEach(async () => {
  userData = await mkdtemp(join(tmpdir(), 'gugu-decoder-gc-'));
  directory = sessionDisplayDirectory(userData, sessionId);
  await (await openDisplayStore(userData, sessionId)).close();
  db = new Database(join(directory, 'directory.sqlite'));
  db.pragma('foreign_keys = ON');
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

function cursor(generation: string) {
  return { fingerprint: generation, data: { generation } };
}

async function generation(stem: string) {
  const id = randomUUID();
  const file = join(directory, decoderFile(stem, id));
  await writeFile(file, id);
  return { id, file };
}

it('reclaims obsolete decoders during an open writer, keeping both live slots and repair boundaries', async () => {
  const session = { userData, sessionId };
  const prefix = decoderChildPrefix('decoder', 'A');
  const [head, first, latest, pendingChild, retainedChild, old] = await Promise.all([
    generation('decoder'), generation('decoder'), generation('decoder'), generation(prefix),
    generation(prefix), generation('decoder'),
  ]);
  const childrenId = randomUUID();
  const childrenFile = join(directory, decoderFile('decoder-children', childrenId));
  const children = new Database(childrenFile);
  try {
    children.exec(`CREATE TABLE checkpoint (value TEXT);
      CREATE TABLE facts (scope TEXT, key TEXT, value TEXT, revision INTEGER, PRIMARY KEY(scope,key,revision));`);
    children.prepare('INSERT INTO checkpoint VALUES (?)').run(JSON.stringify({ state: { revision: 7 } }));
    children.prepare("INSERT INTO facts VALUES ('bounded-cursor', 'A', ?, 7)")
      .run(JSON.stringify({ cursor: cursor(retainedChild.id), bytes: 48 }));
  } finally { children.close(); }
  const resume = { fingerprint: 'saved', data: { nativeChildren: 3, root: cursor(head.id), generation: childrenId } };
  db.prepare('INSERT INTO head VALUES (1, 1, 1, ?)').run(JSON.stringify({ resume }));
  db.prepare('INSERT INTO segments VALUES (1, 0, ?, ?)').run(`s0-g1-${randomUUID()}.jsonl`,
    JSON.stringify({ from: { resume: cursor(first.id) }, to: { resume } }));
  db.prepare('INSERT INTO segment_heads VALUES (1, 0, 1)').run();
  const pins = await withDisplayReadLease(session, async () => {
    const active = openDecoderWriterPins(directory, work => withDisplayReadLease(session, work));
    active.generation(join(directory, 'decoder'), latest.id);
    active.childCursor(join(directory, 'decoder'), 'A', cursor(pendingChild.id));
    return active;
  });
  try {
    const report = vi.fn();
    const maintain = createDisplayMaintenance(report);
    maintain(session);
    await vi.waitFor(async () => {
      expect(report.mock.calls.map(([, error]) => String(error))).toEqual([]);
      await expect(readFile(old.file)).rejects.toMatchObject({ code: 'ENOENT' });
    });
    for (const { id, file } of [head, first, latest, pendingChild, retainedChild]) {
      await expect(readFile(file, 'utf8')).resolves.toBe(id);
    }
    expect(report).not.toHaveBeenCalled();
  } finally { await withDisplayReadLease(session, async () => pins.close()); }
});

it('uses the owner lock across real workers and removes only abandoned scratch', async () => {
  const owner = randomUUID();
  const work = join(directory, '.work', `writer-${owner}`);
  const other = join(directory, '.work', 'record-index-unknown');
  await mkdir(work, { recursive: true });
  await mkdir(other, { recursive: true });
  const file = join(work, 'index.sqlite');
  const unknown = join(other, 'index.sqlite');
  await writeFile(file, 'owned');
  await writeFile(unknown, 'unknown');
  const lockFile = join(directory, `writer-${owner}.lock.sqlite`);
  const live = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads');
    const Database = require(workerData.sqlite);
    const db = new Database(workerData.lockFile);
    db.exec('CREATE TABLE owner_anchor (id INTEGER PRIMARY KEY); INSERT INTO owner_anchor VALUES (1); BEGIN');
    db.prepare('SELECT id FROM owner_anchor WHERE id = 1').get();
    parentPort.postMessage('locked');
    parentPort.on('message', () => {});
  `, { eval: true, workerData: { lockFile, sqlite: createRequire(import.meta.url).resolve(resolve('apps/desktop/session-tooling/node-deps/node_modules/better-sqlite3')) } });
  try {
    await new Promise<void>((resolve, reject) => {
      live.once('message', () => resolve());
      live.once('error', reject);
    });
    db.prepare('INSERT INTO display_decoder_owners VALUES (?)').run(owner);
    const [old, current] = await Promise.all([generation('decoder'), generation('decoder')]);
    db.prepare('INSERT INTO display_decoder_active VALUES (?, ?, ?)').run(owner, 'decoder', decoderFile('decoder', current.id));
    const maintain = createDisplayMaintenance(vi.fn());
    maintain({ userData, sessionId });
    await vi.waitFor(() => expect(readFile(old.file)).rejects.toMatchObject({ code: 'ENOENT' }));
    await expect(readFile(file, 'utf8')).resolves.toBe('owned');
    await expect(readFile(current.file, 'utf8')).resolves.toBe(current.id);
    await live.terminate();
    maintain({ userData, sessionId });
    await vi.waitFor(() => expect(readFile(current.file)).rejects.toMatchObject({ code: 'ENOENT' }));
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(unknown, 'utf8')).resolves.toBe('unknown');
  } finally { await live.terminate(); }
});

it('rechecks the directory version when a publish makes a decoder reachable between mark and unlink', async () => {
  const [published, obsolete] = await Promise.all([generation('decoder'), generation('decoder')]);
  const pragma = Database.prototype.pragma;
  let versionChecks = 0;
  const version = vi.spyOn(Database.prototype, 'pragma').mockImplementation(function (this: Database.Database, sql, options) {
    if (sql === 'data_version' && ++versionChecks === 2) {
      db.prepare('INSERT INTO head VALUES (1, 1, 1, ?)').run(JSON.stringify({ resume: cursor(published.id) }));
    }
    return pragma.call(this, sql, options);
  });
  try {
    const report = vi.fn();
    createDisplayMaintenance(report)({ userData, sessionId });
    await vi.waitFor(() => expect(readFile(obsolete.file)).rejects.toMatchObject({ code: 'ENOENT' }));
    await expect(readFile(published.file, 'utf8')).resolves.toBe(published.id);
    expect(versionChecks).toBeGreaterThanOrEqual(4);
    expect(report).not.toHaveBeenCalled();
  } finally { version.mockRestore(); }
});
