import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { TranscriptTurn } from '@gugu/session-core/acp';
import { TurnDirectory } from '../session-timeline/turn-directory';
import { createTurnStore, readTurnLines } from '../session-timeline/turn-store';
import { createSessionIndexStore, openSessionIndex, readIndexState, sessionIndexPath, type FoldedTurns } from './store';
import { matchSessionTurns } from '../search/session-turn-matches';

let fixture: Awaited<ReturnType<typeof openFixture>>;
let index: ReturnType<typeof openSessionIndex> | undefined;

const turn = (id: string, text: string, endedAt?: number): TranscriptTurn => ({
  id, seq: 0, initiator: 'user', startedAt: 1, endedAt,
  items: [{ kind: 'message', id: `${id}:message:m`, seq: 0, role: 'user', text }],
});

/** A session none of whose turns is stored yet. */
const tail = (...turns: TranscriptTurn[]): FoldedTurns => ({ generation: 'g', directory: null, read: async function* () {}, tail: turns });

/** A session with a turn store: `folded` as the index worker hands it on, and the stored turns read by it since. */
async function storing() {
  const dir = mkdtempSync(join(tmpdir(), 'session-index-'));
  dirs.push(dir);
  const store = createTurnStore(dir);
  const read: number[] = [];
  return {
    read,
    async append(generation: string, segment: number, turns: TranscriptTurn[]) { await store.append(generation, segment, { turns: turns.map((one) => ({ turn: one })), images: [] }); },
    folded: (generation: string, turns: TranscriptTurn[] = []): FoldedTurns => ({ generation, directory: new TurnDirectory(join(dir, generation)), tail: turns,
      read: (spans) => { read.push(...spans.map((one) => one.seq)); return readTurnLines(dir, generation, spans); } }),
  };
}
const dirs: string[] = [];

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
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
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
  await store.follow('s', tail(first, turn('two', 'more history')));
  store.mark('s', 'first');
  expect(readIndexState(index, 's')).toEqual({ stamp: 'first', retry_at: null });
  const rowId = index.prepare('SELECT id FROM turn_text_rows WHERE turn_id = ?').pluck();
  const before = rowId.get('one');
  store.update('s', [first], []);
  expect(rowId.get('one')).toBe(before);
  expect(readIndexState(index, 's')?.stamp).toBe('first');
  const reading = store.follow('s', tail(first, turn('three', 'third result')));
  expect(readIndexState(index, 's')?.stamp).toBeNull();
  await reading;
  store.mark('s', 'second');
  expect(rowId.get('one')).toBe(before);
  expect(rowId.get('two')).toBeUndefined();
  store.failed('s', 999);
  expect(readIndexState(index, 's')).toEqual({ stamp: 'second', retry_at: null });
});

// @@@index-follows
it('reads only what was stored since, the same for a session of 10,000 turns as for one of 100', async () => {
  index = openSessionIndex(fixture.sqlite.name);
  const store = createSessionIndexStore(index);
  const at = (seq: number, text = `word${seq}`): TranscriptTurn => ({ ...turn(`t${seq}`, text), seq });
  for (const count of [100, 10_000]) {
    const id = `session-${count}`;
    const session = await storing();
    for (let from = 0; from < count; from += 64) await session.append('g', from / 64, Array.from({ length: Math.min(64, count - from) }, (_, one) => at(from + one)));
    await store.follow(id, session.folded('g', [at(count)]));
    expect(session.read).toHaveLength(count);
    session.read.length = 0;
    await store.follow(id, session.folded('g', [at(count)]));
    expect(session.read).toEqual([]);
    // The tail's turn is stored, one more runs, and an old one is written again at its place.
    await session.append('g', Math.floor(count / 64), [at(count)]);
    await session.append('g', 0, [at(3, 'rewritten')]);
    await store.follow(id, session.folded('g', [at(count + 1)]));
    expect(session.read).toEqual([count, 3]);
    expect(index.prepare('SELECT count(*) AS n FROM session_index_turns WHERE session_id = ?').get(id)).toEqual({ n: count + 2 });
    expect(index.prepare('SELECT text FROM turn_text_rows WHERE session_id = ? AND turn_id = ?').get(id, 't3')).toEqual({ text: 'rewritten' });
  }
}, 180_000);

it('lets go of a turn that left: another took its place, the tail dropped it, or the session was folded anew', async () => {
  index = openSessionIndex(fixture.sqlite.name);
  const store = createSessionIndexStore(index);
  const ids = () => index!.prepare('SELECT turn_id FROM session_index_turns WHERE session_id = ? ORDER BY turn_id').pluck().all('s');
  const session = await storing();
  await session.append('g', 0, [turn('a', 'one'), { ...turn('b', 'two'), seq: 1 }]);
  await store.follow('s', session.folded('g', [turn('running', 'three')]));
  expect(ids()).toEqual(['a', 'b', 'running']);
  await session.append('g', 0, [{ ...turn('b2', 'two again'), seq: 1 }]);
  await store.follow('s', session.folded('g', [turn('next', 'four')]));
  expect(ids()).toEqual(['a', 'b2', 'next']);
  // A live update of a stored turn stands only until its stored words are read.
  store.update('s', [turn('a', 'live words')], []);
  await store.follow('s', session.folded('g', []));
  expect(ids()).toEqual(['a', 'b2']);
  expect(index.prepare("SELECT text FROM turn_text_rows WHERE turn_id = 'a'").pluck().all()).toEqual(['one']);
  await session.append('h', 0, [turn('a', 'one'), { ...turn('z', 'last'), seq: 1 }]);
  await store.follow('s', session.folded('h', []));
  expect(ids()).toEqual(['a', 'z']);
});

it('goes on where a read was cut off, and an index an older build made keeps what is still there', async () => {
  index = openSessionIndex(fixture.sqlite.name);
  const store = createSessionIndexStore(index);
  const session = await storing();
  const long = 'x'.repeat(3 << 20);
  const all = Array.from({ length: 4 }, (_, seq): TranscriptTurn => ({ ...turn(`t${seq}`, `${seq} ${long}`), seq }));
  await session.append('g', 0, all);
  await store.follow('s', tail(turn('gone', 'old'), turn('t0', 'old')));
  const folded = session.folded('g');
  await expect(store.follow('s', { ...folded, read: (spans) => { if (session.read.length === 2) throw new Error('cut off'); return folded.read(spans); } })).rejects.toThrow('cut off');
  expect(readIndexState(index, 's')?.stamp ?? null).toBeNull();
  await store.follow('s', folded);
  expect(session.read).toEqual([0, 1, 2, 3]);
  expect(index.prepare('SELECT turn_id FROM session_index_turns WHERE session_id = ? ORDER BY turn_id').pluck().all('s')).toEqual(['t0', 't1', 't2', 't3']);
});
