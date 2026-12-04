import Database from 'better-sqlite3';
import { build } from 'esbuild';
import { on } from 'node:events';
import { rmSync } from 'node:fs';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { HOST_PROMPT_HASH, nativePromptDigest } from '@gugu/session-core/acp/native-prompt';
import { nativePromptKey } from '../sessions/native-prompt-receipt-keys';
import type { TranscriptTurn } from '@gugu/session-core/acp';
import type { DisplayRestartPoint, DisplayTurn } from '@gugu/session-core/session-record/display-contract';
import { openDisplayStore, sessionDisplayDirectory } from '../session-timeline/display-store';
import { writeLegacyDisplayFixture } from '../session-timeline/display-legacy-test-fixture';
import { prepareDisplayRepair } from '../session-timeline/fold';
import { createSessionIndexStore, openSessionIndex, readIndexState, sessionIndexPath } from './store';
import type { IndexCommand, IndexPreparation } from './worker';
import { matchSessionTurns } from '../search/session-turn-matches';

let fixture: Awaited<ReturnType<typeof openFixture>>;
let index: ReturnType<typeof openSessionIndex> | undefined;

const turn = (id: string, text: string, endedAt?: number): TranscriptTurn => ({
  id, seq: 0, initiator: 'user', startedAt: 1, endedAt,
  items: [{ kind: 'message', id: `${id}:message:m`, seq: 0, role: 'user', text }],
});

beforeEach(async () => {
  fixture = await openFixture('empty');
  fixture.sqlite.exec(`INSERT INTO projects (id, name, path) VALUES ('p', 'P', '/repo');
    INSERT INTO sessions (id, project_id, archived_at) VALUES ('s', 'p', '2026-11-23');`);
});

afterEach(() => {
  const path = sessionIndexPath(fixture.sqlite.name);
  index?.close();
  index = undefined;
  fixture.close();
  rmSync(path, { force: true });
});

it('migrates an existing archived index without reopening its record or changing the primary database', () => {
  fixture.sqlite.exec(`INSERT INTO kv (key, value) VALUES ('session-index:s', '1');
    INSERT INTO session_index_turns (session_id, turn_id, started_at) VALUES ('s', 'old', 1);
    INSERT INTO turn_text_rows (session_id, turn_id, item_id, role, text) VALUES ('s', 'old', 'item', 'user', 'archived searchable text');`);

  index = openSessionIndex(fixture.sqlite.name);
  fixture.sqlite.prepare('ATTACH DATABASE ? AS history_search').run(index.name);
  expect(readIndexState(index, 's')).toMatchObject({ retry_at: null });
  expect(matchSessionTurns(fixture.sqlite, 'searchable', undefined, undefined, 'history_search')).toMatchObject([{ archived: true, sessionId: 's' }]);
  expect(fixture.sqlite.prepare('SELECT count(*) AS n FROM turn_text_rows').get()).toEqual({ n: 1 });
  index.close();
  index = openSessionIndex(fixture.sqlite.name);
  expect(index.prepare('SELECT count(*) AS n FROM turn_text_rows').get()).toEqual({ n: 1 });
});

it('writes only changed projections, prunes removed turns and records incomplete reads separately', async () => {
  index = openSessionIndex(fixture.sqlite.name);
  const store = createSessionIndexStore(index);
  store.failed('s', 123);
  expect(readIndexState(index, 's')).toMatchObject({ retry_at: 123 });
  const first = turn('one', 'some searchable text');
  await store.replace('s', [[first], [turn('two', 'more history')]], async () => ({ stamp: 'first' }));
  expect(readIndexState(index, 's')).toEqual({ stamp: 'first', retry_at: null });
  const rowId = index.prepare('SELECT id FROM turn_text_rows WHERE turn_id = ?').pluck();
  const before = rowId.get('one');
  store.update('s', [first], []);
  expect(rowId.get('one')).toBe(before);
  expect(readIndexState(index, 's')?.stamp).toBe('first');
  await store.replace('s', [[first], [turn('three', 'third result')]], async () => ({ stamp: 'second' }));
  expect(rowId.get('one')).toBe(before);
  expect(rowId.get('two')).toBeUndefined();
  store.failed('s', 999);
  expect(readIndexState(index, 's')).toEqual({ stamp: 'second', retry_at: null });
});

it('keeps the prior search index visible between pages and rolls back an interrupted scan', async () => {
  index = openSessionIndex(fixture.sqlite.name);
  const reader = new Database(index.name, { readonly: true });
  const store = createSessionIndexStore(index);
  const visible = () => reader.prepare('SELECT text FROM turn_text_rows ORDER BY turn_id').pluck().all();
  try {
    await store.replace('s', [[turn('old', 'old search result')]], async () => ({ stamp: 'old' }));
    const interrupted = async function* () {
      yield [turn('new', 'an incomplete result')];
      expect(visible()).toEqual(['old search result']);
      throw new Error('segment read interrupted');
    };
    await expect(store.replace('s', interrupted(), async () => ({ stamp: 'new' }))).rejects.toThrow('segment read interrupted');
    expect(readIndexState(reader, 's')?.stamp).toBe('old');
    expect(visible()).toEqual(['old search result']);

    await expect(store.replace('s', [[turn('new', 'cancelled replacement')]], async () => null)).resolves.toBe(false);
    expect(visible()).toEqual(['old search result']);

    await expect(store.replace('s', [[turn('new', 'new search result')]], async () => ({ stamp: 'new' }))).resolves.toBe(true);
    expect(readIndexState(reader, 's')?.stamp).toBe('new');
    expect(visible()).toEqual(['new search result']);
  } finally {
    reader.close();
  }
});

it('indexes the prepared display through a real worker before applying queued live changes', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'gugu-search-display-'));
  const display = await openDisplayStore(userData, 's');
  let worker: Worker | undefined;
  try {
    fixture.sqlite.exec("UPDATE sessions SET archived_at = NULL WHERE id = 's'");
    const digest = nativePromptDigest('same native prompt');
    const rows: DisplayTurn[] = Array.from({ length: 41 }, (_, seq) => {
      const original = turn(`turn-${seq}`, `searchable body ${seq}`);
      const matched = seq === 0 || seq === 20;
      const item = original.items[0];
      if (matched && item?.kind === 'message') item._meta = { [HOST_PROMPT_HASH]: digest };
      return { turn: { ...original, seq }, start: null, images: [],
        ...(matched ? { identities: [{ kind: 'item', value: `receipt:${digest}` }], nativePromptItems: [0] } : {}),
        published: { metaSeq: 1, orderSeq: 1, touchedSeq: 1, items: [] } };
    });
    const point: DisplayRestartPoint = {
      // The worker can search the committed display even when the source isn't available to it.
      source: { harness: 'codex', providerSessionId: 'test', path: join(userData, 'absent.jsonl'), inode: 1, bytes: 41, mtimeMs: 1 },
      sourceBytes: 41, resume: null,
      state: { data: null, turnIndexBase: 41, seq: 1, lastAt: null, lastBoundaryMessageId: null },
    };
    const head = await display.commit({ expectedGeneration: null,
      head: { ...point, epoch: 'test-record', turnCount: rows.length, currentSegment: null },
      segments: [{ number: 1, sealed: true, from: { ...point, sourceBytes: 0 }, to: point, turns: rows }],
    });
    const native = createRequire(import.meta.url).resolve(resolve('apps/desktop/session-tooling/node-deps/node_modules/better-sqlite3'));
    const compiled = await build({
      entryPoints: [fileURLToPath(new URL('./worker.ts', import.meta.url))], bundle: true, platform: 'node', format: 'cjs', write: false,
      plugins: [{ name: 'native-sqlite-test-binding',
        setup(builder) { builder.onResolve({ filter: /^better-sqlite3$/ }, () => ({ path: native, external: true })); },
      }],
    });
    worker = new Worker(compiled.outputFiles[0].text, { eval: true, execArgv: [], workerData: { database: fixture.sqlite.name } });
    const messages = on(worker, 'message');
    try {
      worker.postMessage({ id: 1, command: { kind: 'read', sessionId: 's', backfill: true } } satisfies { id: number; command: IndexCommand });
      expect((await messages.next()).value).toEqual([{ id: 1, prepare: true }]);
      worker.postMessage({ id: 2, command: { kind: 'read', sessionId: 's' } } satisfies { id: number; command: IndexCommand });
      worker.postMessage({ id: 3, command: { kind: 'update', sessionId: 's', turns: [turn('turn-40', 'latest live change')], removed: [] } } satisfies { id: number; command: IndexCommand });
      worker.postMessage({ id: 1, prepared: { userData } } satisfies IndexPreparation);
      expect((await messages.next()).value).toEqual([{ id: 1, result: 'indexed' }]);
      expect((await messages.next()).value).toEqual([{ id: 2, prepare: true }]);

      index = openSessionIndex(fixture.sqlite.name);
      const text = index.prepare('SELECT text FROM turn_text_rows WHERE session_id = ? AND turn_id = ?').pluck();
      expect(index.prepare('SELECT count(*) FROM session_index_turns WHERE session_id = ?').pluck().get('s')).toBe(41);
      expect(text.get('s', 'turn-0')).toBe('searchable body 0');
      expect(text.get('s', 'turn-40')).toBe('searchable body 40');
      expect(readIndexState(index, 's')?.stamp).toBe(JSON.stringify(['display', head.epoch, head.generation]));
      worker.postMessage({ id: 2, prepared: { userData } } satisfies IndexPreparation);
      expect((await messages.next()).value).toEqual([{ id: 2, result: 'unchanged' }]);
      expect((await messages.next()).value).toEqual([{ id: 3, result: 'indexed' }]);
      expect(text.get('s', 'turn-40')).toBe('latest live change');
      expect(readIndexState(index, 's')?.stamp).toBeNull();

      const [segment] = await display.segments();
      fixture.sqlite.prepare('INSERT INTO kv (key, value) VALUES (?, ?)').run(nativePromptKey('s', digest), JSON.stringify({ text: 'late host original' }));
      fixture.sqlite.prepare('ATTACH DATABASE ? AS history_search').run(sessionIndexPath(fixture.sqlite.name));
      expect(matchSessionTurns(fixture.sqlite, 'late host original', 30, 0, 'history_search')).toHaveLength(0);
      const unrelated = await display.locate({ kind: 'seq', value: 1 });
      const body = await open(join(sessionDisplayDirectory(userData, 's'), segment.file), 'r+');
      const saved = Buffer.alloc(1);
      await body.read(saved, 0, 1, unrelated!.offset);
      try {
        // A full scan would run into this unrelated damaged row. The two receipt matches stay readable.
        await body.write(Buffer.from('!'), 0, 1, unrelated!.offset);
        worker.postMessage({ id: 7, command: { kind: 'read', sessionId: 's', receipts: [digest] } } satisfies { id: number; command: IndexCommand });
        expect((await messages.next()).value).toEqual([{ id: 7, prepare: true }]);
        worker.postMessage({ id: 7, prepared: { userData } } satisfies IndexPreparation);
        expect((await messages.next()).value).toEqual([{ id: 7, result: 'indexed' }]);
        expect(matchSessionTurns(fixture.sqlite, 'late host original', 30, 0, 'history_search')
          .map(hit => hit.itemId).sort()).toEqual(['turn-0:message:m', 'turn-20:message:m']);
        expect(text.get('s', 'turn-40')).toBe('latest live change');
        expect((await display.head())?.generation).toBe(head.generation);
      } finally {
        await body.write(saved, 0, 1, unrelated!.offset);
        await body.close();
      }
      await writeFile(join(sessionDisplayDirectory(userData, 's'), segment.file), '');
      worker.postMessage({ id: 4, command: { kind: 'read', sessionId: 's', force: true } } satisfies { id: number; command: IndexCommand });
      expect((await messages.next()).value).toEqual([{ id: 4, prepare: true }]);
      worker.postMessage({ id: 4, prepared: { userData } } satisfies IndexPreparation);
      expect((await messages.next()).value).toEqual([{ id: 4, prepare: true,
        repair: { segment: segment.number, generation: segment.generation } }]);
      expect(text.get('s', 'turn-40')).toBe('latest live change');
      await display.commit({ expectedGeneration: head.generation, head, repairSegment: segment.number,
        segments: [{ number: segment.number, sealed: segment.sealed, from: segment.from, to: segment.to, turns: rows }] });
      worker.postMessage({ id: 4, prepared: { userData } } satisfies IndexPreparation);
      expect((await messages.next()).value).toEqual([{ id: 4, result: 'indexed' }]);
      expect(text.get('s', 'turn-0')).toBe('late host original');
      expect(text.get('s', 'turn-40')).toBe('searchable body 40');

      const [current] = await display.segments();
      await writeLegacyDisplayFixture(display, sessionDisplayDirectory(userData, 's'), current);
      worker.postMessage({ id: 8, command: { kind: 'read', sessionId: 's', force: true } } satisfies { id: number; command: IndexCommand });
      expect((await messages.next()).value).toEqual([{ id: 8, prepare: true }]);
      worker.postMessage({ id: 8, prepared: { userData } } satisfies IndexPreparation);
      const upgrade = { segment: current.number, generation: current.generation, upgrade: true as const };
      expect((await messages.next()).value).toEqual([{ id: 8, prepare: true, repair: upgrade }]);
      await prepareDisplayRepair({ userData, sessionId: 's', locator: { harness: 'codex', providerSessionId: 'test', roots: [] } }, upgrade);
      worker.postMessage({ id: 8, prepared: { userData } } satisfies IndexPreparation);
      expect((await messages.next()).value).toEqual([{ id: 8, result: 'indexed' }]);
      expect(text.get('s', 'turn-40')).toBe('searchable body 40');

      worker.postMessage({ id: 5, command: { kind: 'read', sessionId: 's' } } satisfies { id: number; command: IndexCommand });
      expect((await messages.next()).value).toEqual([{ id: 5, prepare: true }]);
      fixture.sqlite.exec("DELETE FROM sessions WHERE id = 's'");
      worker.postMessage({ id: 5, prepared: { userData: join(userData, 'removed') } } satisfies IndexPreparation);
      expect((await messages.next()).value).toEqual([{ id: 5, result: 'unchanged' }]);
      worker.postMessage({ id: 6, command: { kind: 'read', sessionId: 's' } } satisfies { id: number; command: IndexCommand });
      expect((await messages.next()).value).toEqual([{ id: 6, result: 'unchanged' }]);
    } finally {
      await messages.return?.();
    }
  } finally {
    await worker?.terminate();
    await display.close();
    await rm(userData, { recursive: true, force: true });
  }
});
