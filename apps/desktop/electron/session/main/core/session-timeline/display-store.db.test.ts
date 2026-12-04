import Database from 'better-sqlite3';
import { build } from 'esbuild';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DISPLAY_HEAD_MAX_BYTES,
  DISPLAY_INDEX_BATCH_KEYS,
  DISPLAY_SEGMENT_BYTES,
  DISPLAY_SEGMENT_FORMAT,
  type DisplayCommit,
  type DisplayHead,
  type DisplaySegmentWrite,
  type DisplayStore,
  type DisplayTurn,
} from '@gugu/session-core/session-record/display-contract';
import { DisplaySegmentReadError, openDisplayStore, sessionDisplayDirectory } from './display-store';
import { displayTurnLogicalBytes } from './display-segment-disk';
import { tryWithDisplayGcLease } from './display-lease';
import { writeLegacyDisplayFixture } from './display-legacy-test-fixture';
import { prepareDisplayRepair } from './fold';

const id = 'one-session';
let userData: string;
let store: DisplayStore;
let directory: string;

beforeEach(async () => {
  userData = await mkdtemp(join(tmpdir(), 'gugu-display-store-'));
  directory = sessionDisplayDirectory(userData, id);
  store = await openDisplayStore(userData, id);
});

afterEach(async () => {
  await store.close();
  await rm(userData, { recursive: true, force: true });
});

const turn = (seq: number, text = `内容 ${seq}`): DisplayTurn => ({
  turn: { id: `turn-${seq}`, seq, initiator: 'user', startedAt: seq * 1000,
    items: [{ id: `message-${seq}`, seq: 1, kind: 'message', text, role: 'user' }] },
  start: null,
  published: { metaSeq: seq * 3, orderSeq: seq * 3 + 1, touchedSeq: seq * 3 + 2, items: [[`message-${seq}`, seq * 3 + 2]] },
  images: [],
  identities: [{ kind: 'item', value: `message-${seq}` }, { kind: 'nativeMessage', value: 'same-anchor' },
    { kind: 'delivery', value: seq }],
  outline: { turnId: `turn-${seq}`, seq, startedAt: seq * 1000, inputs: [] },
});

const point = (sourceBytes: number) => ({
  source: { harness: 'claude' as const, providerSessionId: 'native-id', path: '/records/current', inode: 5, bytes: 400, mtimeMs: 11 },
  sourceBytes,
  resume: { fingerprint: 'source-current', data: { lineOffset: sourceBytes } },
  state: { data: null, turnIndexBase: 12, seq: 75, lastAt: 42, lastBoundaryMessageId: 'last-input' },
});

function segment(number: number, sealed: boolean, turns: readonly DisplayTurn[]): DisplaySegmentWrite {
  return { number, sealed, turns, from: point((number - 1) * 100), to: point(number * 100) };
}

function commit(expectedGeneration: number | null, cursor: number, turnCount: number, currentSegment: number | null,
  segments: readonly DisplaySegmentWrite[] = []): DisplayCommit {
  return { expectedGeneration, head: { ...point(cursor), epoch: 'same-record', turnCount, currentSegment }, segments };
}

const seqs = (turns: readonly DisplayTurn[]) => turns.map(x => x.turn.seq);

describe('session display directory', () => {
  it('reads settlement metadata only from the current physical versions and lineage', async () => {
    const settled = (state: 'pending' | 'resolved', at: number | null): DisplayTurn => ({
      ...turn(0), settlements: [{ itemId: 'native-question', state, optionId: null, resolvedBy: null, resolvedAt: at }],
    });
    const first = await store.commit(commit(null, 100, 1, 1, [segment(1, false, [settled('pending', null)])]));
    const publishing = store.commit(commit(first.generation, 200, 2, 1,
      [segment(1, false, [settled('resolved', 97), turn(1)])]));
    expect(store.readSettlements?.().settlements).toEqual(settled('pending', null).settlements);
    const latest = await publishing;
    expect(store.readSettlements?.().settlements).toEqual(settled('resolved', 97).settlements);
    const sql = new Database(join(directory, 'directory.sqlite'), { readonly: true });
    try {
      expect((sql.prepare('SELECT count(*) AS n FROM display_repair_rows').get() as { n: number }).n).toBe(3);
    } finally { sql.close(); }
    await store.reset();
    expect(store.readSettlements?.().settlements).toEqual([]);
    await store.commit(commit(null, 200, 1, 1, [segment(1, false, [turn(0)])]));
    expect(store.readSettlements?.().settlements).toEqual([]);
    expect((await store.head())!.generation).toBeGreaterThan(latest.generation);
  });

  it('batch-reads committed and staged keys without crossing a reset or reviving staged deletions', async () => {
    const keys = Array.from({ length: DISPLAY_INDEX_BATCH_KEYS + 3 }, (_, i) => `key-${i}`);
    const [removed, empty, unicode, ...rest] = keys;
    const last = rest.at(-1)!;
    keys[2] = unicode + '\0界';
    const index = store.index;
    for (const key of keys) index.set('seenEntries', key, key);
    index.set('owners', removed, 'owner');
    await store.commit(commit(null, 100, 1, 1, [segment(1, false, [turn(1)])]));

    index.delete('seenEntries', removed);
    index.set('seenEntries', empty, '');
    index.set('seenEntries', last, 'latest');
    const read = () => index.getMany('seenEntries', ['missing', ...keys, last]);
    const expected = new Map(keys.map(key => [key, key]));
    expected.delete(removed);
    expected.set(empty, '');
    expected.set(last, 'latest');
    expect(read()).toEqual(expected);
    expect(index.getMany('owners', [removed])).toEqual(new Map([[removed, 'owner']]));

    await expect(store.commit(commit(10, 200, 1, 1))).rejects.toThrow('generation has changed');
    expect(read()).toEqual(new Map(keys.map(key => [key, key])));
    await store.reset();
    index.set('seenEntries', last, 'new lineage');
    expect(read()).toEqual(new Map([[last, 'new lineage']]));
    await store.commit(commit(null, 200, 1, 1, [segment(1, false, [turn(1)])]));
    expect(read()).toEqual(new Map([[last, 'new lineage']]));
  });

  it('encodes one text copy while preserving canonical blocks and their expanded bytes', async () => {
    const entry = turn(1, '中文\n🐈 "quote" \\');
    const [item] = entry.turn.items;
    if (item.kind !== 'message') throw new Error('Expected a message fixture');
    const base = { ...item, text: item.text.repeat(100) };
    entry.turn.items = [
      { ...base, content: [{ type: 'text', text: base.text }] },
      { ...base, id: 'reversed', content: [{ text: base.text, type: 'text' }] },
      { ...base, id: 'metadata', content: [{ type: 'text', text: base.text, _meta: { test: true } }] },
      { ...base, id: 'different', content: [{ type: 'text', text: 'canonical' }] },
      { ...base, id: 'multiple', content: [{ type: 'text', text: base.text }, { type: 'image', data: 'data' }] },
      { ...base, id: 'absent' },
    ];
    await store.commit(commit(null, 100, 1, 1, [segment(1, false, [entry])]));
    const [written] = await store.segments();
    const encoded = await readFile(join(directory, written.file), 'utf8');
    expect(JSON.parse(encoded).turn.items.map((one: { content?: unknown }) => one.content))
      .toEqual([0, 1, ...entry.turn.items.slice(2).map(one => one.kind === 'message' ? one.content : undefined)]);
    expect(written.bytes).toBe(Buffer.byteLength(encoded));
    const expanded = Buffer.byteLength(JSON.stringify({ ...entry, format: 2 }) + '\n');
    expect(written.logicalBytes).toBe(expanded);
    // Measured item by item, the way an open turn is measured at every block.
    expect(displayTurnLogicalBytes(entry)).toBe(expanded);
    const empty = { ...entry, turn: { ...entry.turn, items: [] } };
    expect(displayTurnLogicalBytes(empty)).toBe(Buffer.byteLength(JSON.stringify({ ...empty, format: 2 }) + '\n'));
    expect(written.bytes).toBeLessThan(expanded);
    const [decoded] = (await store.readPage()).turns;
    expect(decoded).toEqual(entry);
    expect(JSON.stringify(decoded)).toBe(JSON.stringify(entry));
  });

  it('keeps unchanged turn projections while rewriting the current segment', async () => {
    await store.commit(commit(null, 100, 2, 1, [segment(1, false, [turn(1), turn(2)])]));
    const previous = await store.locate({ kind: 'seq', value: 1 });
    const db = new Database(join(directory, 'directory.sqlite'));
    try {
      db.exec(`CREATE TABLE removed_outlines(turnId TEXT);
        CREATE TRIGGER observe_outline_delete AFTER DELETE ON outline BEGIN
          INSERT INTO removed_outlines VALUES (OLD.turnId);
        END;`);
      const revised = { ...turn(2, 'revised'), identities: [{ kind: 'item' as const, value: 'new-item' }] };
      await store.commit(commit(1, 200, 3, 1, [segment(1, false, [turn(1), revised, turn(3)])]));
      expect(db.prepare('SELECT turnId FROM removed_outlines').all()).toEqual([{ turnId: 'turn-2' }]);
      expect(await store.readPage()).toMatchObject({ turns: [turn(1), revised, turn(3)] });
      expect(await store.readTurn(previous!)).toEqual(turn(1));
      expect(await store.locate({ kind: 'item', value: 'message-2' })).toBeNull();
      expect(await store.locate({ kind: 'item', value: 'new-item' })).toMatchObject({ seq: 2 });
      db.prepare('DELETE FROM removed_outlines').run();
      await store.commit(commit(2, 300, 3, 1, [segment(1, false, [revised, turn(3)])]));
      expect(db.prepare('SELECT turnId FROM removed_outlines').all()).toEqual([{ turnId: 'turn-1' }]);
      expect(await store.locate({ kind: 'turn', value: 'turn-1' })).toBeNull();
    } finally { db.close(); }
  });

  it('looks up cascading outline deletions by the complete turn identity without table statistics', async () => {
    await store.commit(commit(null, 100, 2, 1, [segment(1, false, [turn(1), turn(2)])]));
    const db = new Database(join(directory, 'directory.sqlite'));
    try {
      db.pragma('foreign_keys = ON');
      const plan = db.prepare<[number, string], { detail: string }>(
        'EXPLAIN QUERY PLAN DELETE FROM turns WHERE lineage = ? AND turnId = ?',
      ).all(1, 'turn-1');
      const outline = plan.filter(row => /\boutline\b/.test(row.detail));
      expect(outline).not.toHaveLength(0);
      expect(outline.every(row => row.detail.includes('lineage=? AND turnId=?'))).toBe(true);
    } finally { db.close(); }
  });

  it('pages indexed UTF-8 rows and the outline in the original order', async () => {
    const turns = Array.from({ length: 26 }, (_, i) => turn(i + 1));
    const head = await store.commit(commit(null, 200, 26, 2, [
      segment(1, true, turns.slice(0, 15)), segment(2, false, turns.slice(15)),
    ]));
    expect(head.generation).toBe(1);
    expect(await store.head()).toEqual(head);
    const latest = await store.readPage();
    expect(latest).toEqual({ generation: 1, turns: turns.slice(6), hasOlder: true });
    expect(await store.readPage({ beforeTurnId: 'turn-7' })).toEqual({
      generation: 1, turns: turns.slice(0, 6), hasOlder: false,
    });
    expect(seqs((await store.readPage({ beforeSeq: 8, beforeTurnId: 'turn-10', limit: 2 })).turns)).toEqual([6, 7]);
    expect((await store.readPage({ beforeTurnId: 'removed' })).turns).toEqual([]);
    const first = await store.locate({ kind: 'nativeMessage', value: 'same-anchor' });
    const location = await store.locate({ kind: 'delivery', value: 17 });
    expect(first).toMatchObject({ seq: 1 });
    expect(location).toMatchObject({ segment: 2, seq: 17, offset: expect.any(Number) });
    expect(await store.locate({ kind: 'delivery', value: '17' })).toBeNull();
    expect(await store.readTurn(location!)).toEqual(turns[16]);
    expect(await store.readTurn({ ...location!, offset: 0 })).toBeNull();
    const scans: number[][] = [];
    for await (const page of store.scan({ beforeSeq: 8, batchSize: 3 })) scans.push(seqs(page));
    expect(scans).toEqual([[1, 2, 3], [4, 5, 6], [7]]);
    const [current, sealed] = await store.segments();
    expect(current).toMatchObject({ number: 2, sealed: false, firstSeq: 16, lastSeq: 26 });
    expect(await store.segments({ before: 2, limit: 1 })).toEqual([sealed]);
    await rename(join(directory, current.file), join(directory, 'temporarily-unreadable'));
    expect(await store.outline({ afterSeq: 14, beforeSeq: 20, limit: 3 })).toEqual({
      generation: 1, entries: turns.slice(16, 19).map(x => x.outline), hasOlder: true,
    });
  });

  it('scans a fixed generation while another connection publishes a newer one', async () => {
    await store.commit(commit(null, 100, 2, 1, [segment(1, false, [turn(1), turn(2)])]));
    const reader = await openDisplayStore(userData, id);
    const scan = reader.scan({ batchSize: 1 })[Symbol.asyncIterator]();
    try {
      expect(await scan.next()).toMatchObject({ done: false, value: [turn(1)] });
      await store.commit(commit(1, 200, 3, 1, [segment(1, false, [turn(1), turn(2, 'new revision'), turn(3)])]));
      expect(await scan.next()).toMatchObject({ done: false, value: [turn(2)] });
      expect(await scan.next()).toMatchObject({ done: true });
      expect(await reader.readPage()).toMatchObject({ generation: 2, turns: [turn(1), turn(2, 'new revision'), turn(3)] });
    } finally {
      await scan.return?.();
      await reader.close();
    }
  });

  it('keeps sealed files and old pointers readable while publishing a late turn revision', async () => {
    await store.commit(commit(null, 100, 2, 2, [segment(1, true, [turn(1)]), segment(2, false, [turn(2)])]));
    const previous = await store.locate({ kind: 'seq', value: 1 });
    const sealed = (await store.segments({ before: 2 }))[0];
    const before = await readFile(join(directory, sealed.file));
    const revision = turn(1, 'late update');
    await store.commit(commit(1, 200, 2, 2, [segment(2, false, [turn(2), revision])]));
    const latest = await store.locate({ kind: 'item', value: 'message-1' });
    expect(latest).toMatchObject({ generation: 2, segment: 2, seq: 1 });
    expect(await store.readTurn(latest!)).toEqual(revision);
    expect(await store.readTurn(previous!)).toEqual(turn(1));
    expect(await store.readSegment(1)).toEqual([turn(1)]);
    expect(await store.readSegment(2)).toEqual([revision, turn(2)]);
    expect(await store.readSegment(3)).toEqual([]);
    expect(await readFile(join(directory, sealed.file))).toEqual(before);
    await expect(store.commit(commit(2, 250, 2, 2, [segment(1, true, [revision])]))).rejects.toThrow('immutable');
    expect((await store.head())?.generation).toBe(2);
  });

  it('commits decoder changes with the cursor and ignores files from rolled-back transactions', async () => {
    const reader = await openDisplayStore(userData, id);
    try {
      store.index.set('seen', 'a', 'old');
      store.index.set('seen', 'b', 'stable');
      expect(reader.index.get('seen', 'a')).toBeUndefined();
      await store.commit(commit(null, 100, 1, null, [segment(1, true, [turn(1)])]));
      expect(reader.index.get('seen', 'a')).toBe('old');

      store.index.delete('seen', 'a');
      store.index.set('seen', 'c', 'new');
      expect(store.index.scan('seen')).toEqual([['b', 'stable'], ['c', 'new']]);
      expect(store.index.scan('seen', { after: 'b', limit: 1 })).toEqual([['c', 'new']]);
      const invalid = { ...turn(1), turn: { ...turn(1).turn, id: 'duplicate-seq' } };
      await expect(store.commit(commit(1, 200, 2, 2, [segment(2, false, [invalid])]))).rejects.toThrow('UNIQUE');
      expect((await readdir(directory)).filter(file => file.endsWith('.jsonl'))).toHaveLength(2);
      expect(await reader.head()).toMatchObject({ generation: 1, sourceBytes: 100 });
      expect((await reader.readPage()).turns).toEqual([turn(1)]);
      expect(store.index.get('seen', 'a')).toBe('old');
      expect(reader.index.get('seen', 'c')).toBeUndefined();

      store.index.set('seen', 'c', 'new');
      await store.commit(commit(1, 200, 2, 2, [segment(2, false, [turn(2)])]));
      expect(await reader.head()).toMatchObject({ generation: 2, sourceBytes: 200, resume: point(200).resume });
      expect(reader.index.get('seen', 'c')).toBe('new');
      await expect(reader.commit(commit(1, 300, 2, 2))).rejects.toThrow('generation has changed');
    } finally {
      await reader.close();
    }
  });

  it('publishes only the winning files when independent writers start at the same generation', async () => {
    const competitor = await openDisplayStore(userData, id);
    try {
      const results = await Promise.allSettled([
        store.commit(commit(null, 100, 1, 1, [segment(1, false, [turn(1)])])),
        competitor.commit(commit(null, 100, 1, 1, [segment(1, false, [turn(2)])])),
      ]);
      const winner = results.findIndex(result => result.status === 'fulfilled');
      expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
      expect(results[1 - winner]).toMatchObject({ status: 'rejected', reason: expect.objectContaining({
        message: 'The display directory generation has changed',
      }) });
      expect(await competitor.readPage()).toEqual({ generation: 1, turns: [turn(winner + 1)], hasOlder: false });
    } finally {
      await competitor.close();
    }
  });

  it('keeps the head small as the directory grows and rejects oversized state before creating a segment', async () => {
    let generation: number | null = null;
    const sizes: number[] = [];
    for (let i = 1; i <= 20; i++) {
      store.index.set('seen', `uuid-${i}`, 'present');
      const head: DisplayHead = await store.commit(commit(generation, i * 100, i, null, [segment(i, true, [turn(i)])]));
      generation = head.generation;
      sizes.push(Buffer.byteLength(JSON.stringify(head)));
    }
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThan(32);
    expect(store.index.scan('seen', { limit: 3 })).toHaveLength(3);
    const oversized = commit(generation, 2100, 21, 21, [segment(21, false, [turn(21)])]);
    oversized.head.state.data = 'x'.repeat(DISPLAY_HEAD_MAX_BYTES);
    await expect(store.commit(oversized)).rejects.toThrow('persisted limit');
    expect((await store.head())?.generation).toBe(20);
    expect((await readdir(directory)).filter(file => file.endsWith('.jsonl'))).toHaveLength(20);
  });

  it('keeps a turn larger than the segment target intact and rejects sharing that segment', async () => {
    const text = 'x'.repeat(DISPLAY_SEGMENT_BYTES);
    const large = turn(2, text);
    const sharing = commit(null, 100, 2, null, [segment(1, true, [turn(1), large])]);
    await expect(store.commit(sharing)).rejects.toThrow('must have its own segment');
    expect(await store.head()).toBeNull();
    expect((await readdir(directory)).filter(file => file.endsWith('.jsonl') || file.endsWith('.tmp'))).toEqual([]);

    await store.commit(commit(null, 100, 1, null, [segment(1, true, [large])]));
    expect((await store.segments())[0].bytes).toBeGreaterThan(DISPLAY_SEGMENT_BYTES);
    const page = await store.readPage({ limit: 1 });
    expect(seqs(page.turns)).toEqual([2]);
    expect(page.turns[0].turn.items[0]).toMatchObject({ kind: 'message', text });
  });

  it('keeps the legacy display until a complete upgrade has published a replacement', async () => {
    const legacyDir = join(userData, 'session-timeline-archive');
    const legacy = join(legacyDir, `${id}.json`);
    await mkdir(legacyDir);
    await writeFile(legacy, 'invalid legacy display is never read');
    await expect(store.finishLegacyUpgrade()).rejects.toThrow('replacement');
    await store.commit(commit(null, 100, 1, 1, [segment(1, false, [turn(1)])]));
    expect(await readFile(legacy, 'utf8')).toBe('invalid legacy display is never read');
    await store.finishLegacyUpgrade();
    await expect(readFile(legacy)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(store.finishLegacyUpgrade()).resolves.toBeUndefined();
  });

  it('retains the legacy display when the replacement has no native read or resume point', async () => {
    const legacyDir = join(userData, 'session-timeline-archive');
    const legacy = join(legacyDir, `${id}.json`);
    await mkdir(legacyDir);
    const body = JSON.stringify({ epoch: 'previous-copy', turns: ['still available'] });
    await writeFile(legacy, body);
    const empty = commit(null, 0, 0, null);
    empty.head.resume = null;
    await store.commit(empty);
    await store.finishLegacyUpgrade();
    expect(await readFile(legacy, 'utf8')).toBe(body);
    await store.commit(commit(1, 100, 1, 1, [segment(1, false, [turn(1)])]));
    await store.finishLegacyUpgrade();
    await expect(readFile(legacy)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('upgrades a pinned historical segment after a new lineage reuses its segment number', async () => {
    await store.commit(commit(null, 200, 2, null, [
      segment(1, true, [turn(1)]), segment(2, true, [turn(2)]),
    ]));
    const [legacy] = await store.segments();
    await writeLegacyDisplayFixture(store, directory, legacy);
    const calls: number[] = [];
    const collect = () => tryWithDisplayGcLease({ userData, sessionId: id }, async () => 'collected');
    const reader = await openDisplayStore(userData, id, { readonly: true, recovery: async failure => {
      calls.push(failure.segment);
      expect(await collect()).toEqual({ acquired: false });
      await prepareDisplayRepair({ userData, sessionId: id, locator: { harness: 'claude', providerSessionId: 'native-id', roots: [] } }, failure);
    } });
    const scan = reader.scan({ batchSize: 1 })[Symbol.asyncIterator]();
    try {
      expect(await scan.next()).toMatchObject({ value: [turn(1)], done: false });
      await store.reset();
      const replacement = turn(1, 'new record');
      const current = await store.commit(commit(null, 300, 1, null, [segment(2, true, [replacement])]));
      const currentSegments = await store.segments();
      expect(await collect()).toEqual({ acquired: false });
      expect(await scan.next()).toMatchObject({ value: [turn(2)], done: false });
      expect(await scan.next()).toMatchObject({ done: true });
      expect(calls).toEqual([legacy.number]);
      expect(await collect()).toEqual({ acquired: true, value: 'collected' });
      expect((await store.readPage()).turns).toEqual([replacement]);
      expect(await store.locate({ kind: 'turn', value: 'turn-2' })).toBeNull();
      expect(await store.segments()).toEqual(currentSegments);
      expect(await store.head()).toEqual({ ...current, generation: current.generation + 1 });
    } finally {
      await scan.return?.();
      await reader.close();
    }
  });

  it('rejects an unknown directory format without replacing its head or segment', async () => {
    await store.commit(commit(null, 100, 1, 1, [segment(1, false, [turn(1)])]));
    const [old] = await store.segments();
    const db = new Database(join(directory, 'directory.sqlite'));
    try { db.exec("UPDATE head SET json = json_set(json, '$.format', 99)"); } finally { db.close(); }

    const writer = await openDisplayStore(userData, id);
    try {
      await expect(writer.head()).rejects.toThrow('Unsupported display directory format 99');
      await expect(writer.commit(commit(null, 200, 1, 1, [segment(1, false, [turn(2)])])))
        .rejects.toThrow('Unsupported display directory format 99');
      expect(await readdir(directory)).toContain(old.file);
    } finally {
      await writer.close();
    }
  });

  it('upgrades one requested legacy segment through a read-only consumer and refuses an unknown neighboring format', async () => {
    const before = await store.commit(commit(null, 300, 4, null, [
      segment(1, true, [turn(1), turn(2)]), segment(2, true, [turn(3)]), segment(3, true, [turn(4)]),
    ]));
    const [modern, unknown, original] = await store.segments();
    await writeLegacyDisplayFixture(store, directory, original);
    const db = new Database(join(directory, 'directory.sqlite'));
    try { db.prepare("UPDATE segments SET json=json_set(json, '$.format', 99) WHERE number = ?").run(unknown.number); }
    finally { db.close(); }

    const calls: number[] = [];
    const reader = await openDisplayStore(userData, id, { readonly: true, recovery: async ({ segment, generation, upgrade }) => {
      calls.push(segment);
      await prepareDisplayRepair({ userData, sessionId: id, locator: { harness: 'claude', providerSessionId: 'native-id', roots: [] } },
        { segment, generation, upgrade });
    } });
    try {
      const old = (await reader.locate({ kind: 'seq', value: 2 }))!;
      expect((await reader.readPage({ limit: 1 })).turns).toEqual([turn(4)]);
      expect(calls).toEqual([]);
      expect(await reader.readTurn(old)).toEqual(turn(2));
      expect(await reader.readTurn(old)).toEqual(turn(2));
      expect(calls).toEqual([1]);
      const [unchanged, rejected, upgraded] = await reader.segments();
      expect(unchanged).toEqual(modern);
      expect(rejected).toEqual({ ...unknown, format: 99 });
      expect(upgraded).toMatchObject({ number: original.number, from: original.from, to: original.to, format: DISPLAY_SEGMENT_FORMAT });
      expect((await reader.locate({ kind: 'seq', value: 2 }))?.offset).toBeGreaterThan(old.offset);
      expect(await reader.head()).toEqual({ ...before, generation: before.generation + 1 });
      await expect(reader.readSegment(unknown.number)).rejects.toThrow('Unsupported display segment format 99');
      expect(calls).toEqual([1]);
    } finally { await reader.close(); }
  });

  it('repairs one damaged segment and keeps the committed prefix and later turn revisions', async () => {
    await store.commit(commit(null, 100, 1, null, [segment(1, true, [turn(1)])]));
    await store.commit(commit(1, 200, 3, 3, [
      segment(2, true, [turn(2), turn(3)]), segment(3, false, [turn(2, 'late revision')]),
    ]));
    const [, damaged, prefix] = await store.segments();
    const original = await readFile(join(directory, damaged.file), 'utf8');
    await writeFile(join(directory, damaged.file), original.replace('内容 3', '内容 9'));
    const broken = await store.locate({ kind: 'seq', value: 3 });
    await expect(store.readTurn(broken!)).rejects.toBeInstanceOf(DisplaySegmentReadError);
    const repair = {
      ...commit(2, 200, 3, 3, [segment(2, true, [turn(2), turn(3)])]),
      repairSegment: 2,
    };
    const different = { ...repair, segments: [segment(2, true, [turn(2), turn(3, 'unrelated change')])] };
    await expect(store.commit(different)).rejects.toThrow('did not reproduce the original segment');
    store.index.set('replay-only', 'not-latest', '1');
    await store.commit(repair);
    expect(store.index.get('replay-only', 'not-latest')).toBeUndefined();
    const repaired = await store.locate({ kind: 'seq', value: 3 });
    expect(repaired).toMatchObject({ generation: 3, segment: 2 });
    expect(await store.readTurn(repaired!)).toEqual(turn(3));
    expect(await store.locate({ kind: 'seq', value: 2 })).toMatchObject({ generation: 2, segment: 3 });
    expect((await store.segments({ before: 2 }))[0]).toEqual(prefix);
    expect(await store.head()).toMatchObject({ generation: 3, sourceBytes: 200, resume: point(200).resume });
  });

  it.each(['append', 'upgrade'] as const)('resumes after terminating a real worker after a segment rename during %s', async operation => {
    await store.commit(commit(null, 100, 1, 1, [segment(1, false, [turn(1)])]));
    if (operation === 'upgrade') {
      const [original] = await store.segments();
      await writeLegacyDisplayFixture(store, directory, original);
    }
    const binding = createRequire(import.meta.url).resolve(resolve('apps/desktop/session-tooling/node-deps/node_modules/better-sqlite3'));
    const built = await build({
      stdin: {
        resolveDir: fileURLToPath(new URL('.', import.meta.url)),
        loader: 'js',
        contents: `
          const { parentPort, workerData } = require('node:worker_threads');
          const fs = require('node:fs/promises');
          const rename = fs.rename;
          fs.rename = async (...args) => {
            await rename(...args);
            parentPort.postMessage('segment renamed');
            await new Promise(() => {});
          };
          const { openDisplayStore } = require('./display-store.ts');
          const { prepareDisplayRepair } = require('./fold.ts');
          const run = () => workerData.position ? prepareDisplayRepair(workerData.request, workerData.position) : openDisplayStore(workerData.request.userData, workerData.request.sessionId).then(store => {
            store.index.set('seen', 'interrupted', '1');
            return store.commit(workerData.input);
          });
          run().catch(error => { setImmediate(() => { throw error; }); });
        `,
      },
      bundle: true, platform: 'node', format: 'cjs', write: false,
      plugins: [{
        name: 'native-sqlite-test-binding',
        setup(builder) { builder.onResolve({ filter: /^better-sqlite3$/ }, () => ({ path: binding, external: true })); },
      }],
    });
    const input = commit(1, 200, 2, 1, [segment(1, false, [turn(1), turn(2)])]);
    const request = { userData, sessionId: id, locator: { harness: 'claude' as const, providerSessionId: 'native-id', roots: [] } };
    const position = operation === 'upgrade' ? { segment: 1, generation: 1, upgrade: true as const } : undefined;
    const worker = new Worker(built.outputFiles[0].text, { eval: true, execArgv: [], workerData: { request, input, position } });
    try {
      expect(await once(worker, 'message')).toEqual(['segment renamed']);
    } finally {
      await worker.terminate();
    }
    const reopened = await openDisplayStore(userData, id);
    try {
      expect(await reopened.head()).toMatchObject({ generation: 1, sourceBytes: 100, resume: point(100).resume });
      expect(reopened.index.get('seen', 'interrupted')).toBeUndefined();
      if (position) {
        expect((await reopened.segments())[0].format).toBe(1);
        expect(reopened.repairedFile(position)).toBeUndefined();
        await expect(reopened.readPage()).rejects.toMatchObject({ upgrade: true });
        await prepareDisplayRepair(request, position);
        expect((await reopened.segments())[0].format).toBe(DISPLAY_SEGMENT_FORMAT);
        expect((await reopened.readPage()).turns).toEqual([turn(1)]);
      } else {
        expect((await reopened.readPage()).turns).toEqual([turn(1)]);
        await reopened.commit(input);
        expect((await reopened.readPage()).turns).toEqual([turn(1), turn(2)]);
      }
    } finally {
      await reopened.close();
    }
  });
});
