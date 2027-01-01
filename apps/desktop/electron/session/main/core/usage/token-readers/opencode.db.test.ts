import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { collectTokenEntries, createParsedFileMemory } from '../token-scan';
import { OPENCODE_TABLES, channelDbPaths } from '@gugu/session-core/session-record/opencode-store';
import { opencodeTokenReader, repliesQuery } from './opencode';

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'local-usage-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const V2_SCHEMA = fileURLToPath(new URL('../../../../../../../../packages/session-core/src/session-record/__fixtures__/opencode-v2-schema.sql', import.meta.url));
const reply = (created: number, input = 10) => JSON.stringify({ role: 'assistant', time: { created },
  tokens: { input, output: 3, reasoning: 2, cache: { read: 4, write: 1 } } });

function database(name: string, schema: string) {
  const db = new Database(join(dir, name));
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = OFF');
  db.exec(schema);
  return db;
}
const V1 = 'create table session (id text primary key, parent_id text);'
  + 'create index session_parent_idx on session (parent_id);'
  + 'create table message (id text primary key, session_id text, time_created integer, data text);'
  + 'create index message_session_time_created_id_idx on message (session_id, time_created, id);';

async function scan(ids: string[], memory = createParsedFileMemory(), errors: unknown[] = []) {
  return (await collectTokenEntries({ providerSessions: ids.map((id) => ({ provider: 'opencode', providerSessionId: id })),
    memory, readers: [opencodeTokenReader], rootsByProvider: { opencode: [join(dir, 'opencode.db'), ...channelDbPaths({ app: 'opencode', dirs: [dir] })] },
    onSave: () => {}, onFileError: (_, error) => errors.push(error) })).entries;
}

it('reads only the Gugu sessions and their subagents, as rows arrive in the WAL', async () => {
  const db = database('opencode.db', V1);
  db.exec("insert into session values ('mine', null), ('sub', 'mine'), ('theirs', null)");
  const add = db.prepare('insert into message values (?, ?, ?, ?)');
  add.run('m1', 'mine', 1000, reply(1000));
  add.run('m2', 'mine', 1001, JSON.stringify({ role: 'user', time: { created: 1001 } }));
  add.run('m3', 'theirs', 1002, reply(1002, 999));
  add.run('m4', 'mine', 1003, 'not json');
  const memory = createParsedFileMemory();
  expect(await scan(['mine'], memory)).toMatchObject([
    { providerSessionId: 'mine', ts: 1000, input: 10, output: 5, cacheRead: 4, cacheWrite: 1 },
  ]);
  add.run('m5', 'sub', 2000, reply(2000));
  // One database is one read, whatever number of sessions it holds, each entry under its own.
  expect((await scan(['mine', 'theirs'], createParsedFileMemory())).map((entry) => [entry.providerSessionId, entry.ts]).sort())
    .toEqual([['mine', 1000], ['mine', 2000], ['theirs', 1002]]);
  expect((await scan(['mine'], memory)).map((entry) => [entry.providerSessionId, entry.ts])).toEqual([['mine', 1000], ['mine', 2000]]);
  db.close();
});

it('reads 2.x tables beside channel databases, and a copied reply has one key', async () => {
  const old = database('opencode.db', V1);
  old.exec("insert into session values ('s', null)");
  old.prepare("insert into message values ('m', 's', 1000, ?)").run(reply(1000));
  old.close();
  const next = database('opencode-next.db', await readFile(V2_SCHEMA, 'utf8'));
  next.prepare("insert into session_v2 (id, project_id, slug, directory, version, time_created, time_updated) values ('s', 'p', 's', '/w', '2', 1, 1)").run();
  next.prepare("insert into session_message (id, session_id, type, seq, time_created, time_updated, data) values ('copy', 's', 'assistant', 1, 9, 9, ?)")
    .run(reply(1000));
  next.close();
  const entries = await scan(['s']);
  expect(entries).toHaveLength(2);
  expect(new Set(entries.map((entry) => entry.key)).size).toBe(1);
});

it('keeps the last read of a database that stops being readable', async () => {
  const db = database('opencode.db', V1);
  db.exec("insert into session values ('s', null)");
  db.prepare("insert into message values ('m', 's', 1000, ?)").run(reply(1000));
  db.close();
  const memory = createParsedFileMemory();
  expect(await scan(['s'], memory)).toHaveLength(1);
  await writeFile(join(dir, 'opencode.db'), 'not a database '.repeat(500));
  const errors: unknown[] = [];
  expect(await scan(['s'], memory, errors)).toHaveLength(1);
  expect(errors).toHaveLength(1);
});

it('reads all sessions in one pass that starts from them, never scanning the message table', async () => {
  for (const [schema, tables] of [[V1, OPENCODE_TABLES.v1], [await readFile(V2_SCHEMA, 'utf8'), OPENCODE_TABLES.v2]] as const) {
    const db = database(`${tables.messages}.db`, schema);
    const plan = db.prepare(`explain query plan ${repliesQuery(tables)}`).all('[]') as { detail: string }[];
    db.close();
    const steps = plan.map((step) => step.detail);
    expect(steps.filter((step) => /^SCAN (m|child|session)|AUTOMATIC/.test(step))).toEqual([]);
    expect(steps).toContainEqual(expect.stringMatching(/^SEARCH m USING INDEX \S*session/));
  }
});
