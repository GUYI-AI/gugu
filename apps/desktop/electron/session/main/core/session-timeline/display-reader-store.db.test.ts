import Database from 'better-sqlite3';
import { build } from 'esbuild';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire } from 'node:module';
import { appendFile, mkdtemp, open, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { expect, it, vi } from 'vitest';
import type { RecordEntry, SessionTimeline } from '@gugu/session-core/session-record';
import { createSessionRecordSource, createSessionTimeline } from '@gugu/session-core/session-record';
import type { TranscriptTurn } from '@gugu/session-core/acp/client';
import { HOST_PROMPT_HASH, nativePromptDigest } from '@gugu/session-core/acp/native-prompt';
import { DISPLAY_HEAD_MAX_BYTES, DISPLAY_PAGE_TURNS, DISPLAY_SEGMENT_BYTES, type DisplayRestartPoint, type DisplayTurn } from '@gugu/session-core/session-record/display-contract';
import { outlineEntryOfTurn } from '@shared/core/sessions/session-outline';
import { attachSessionDisplay, displayOlder, displayOutline, displaySnapshot, displayToolImage, displayTurnIdForSeq, displayTurnPages, findDisplayTurn } from './display-reader';
import { openDisplayStore, sessionDisplayDirectory } from './display-store';
import { encodeDisplayTurn } from './display-segment-disk';
import { openReadableSessionDisplay } from './display-journal-reader';
import { openDisplayTimeline } from './display-timeline';
import { prepareSessionDisplay, type FoldJob, type FoldRequest } from './fold';
import { createFoldClient } from './fold-client';
import { nativePromptKey, nativePromptTurnKey, promptTurnKey } from '../sessions/native-prompt-receipt-keys';

type SegmentRead = { file: string; bytes: number };
const measuredReads = new AsyncLocalStorage<{ directory: string; reads: SegmentRead[] }>();

vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...fs,
    async open(...args: Parameters<typeof fs.open>) {
      const observation = measuredReads.getStore();
      const handle = await fs.open(...args);
      const [path, flags] = args;
      if (!observation || flags !== 'r' || typeof path !== 'string' ||
        dirname(path) !== observation.directory || !path.endsWith('.jsonl')) return handle;
      const read = handle.read.bind(handle);
      return Object.assign(handle, {
        async read(buffer: Buffer, offset: number, length: number, position: number) {
          const result = await read(buffer, offset, length, position);
          observation.reads.push({ file: path, bytes: result.bytesRead });
          return result;
        },
      });
    },
  };
});

const sessionId = 'reader-and-store';
const locator = { harness: 'codex' as const, providerSessionId: 'native', roots: [] };
const resume = { fingerprint: 'fixture', data: null };

function point(sourceBytes: number): DisplayRestartPoint {
  return {
    source: { harness: locator.harness, providerSessionId: locator.providerSessionId, path: '/fixture', inode: 1, bytes: 60, mtimeMs: 1 },
    resume, sourceBytes,
    state: { data: null, turnIndexBase: sourceBytes, seq: 1, lastAt: null, lastBoundaryMessageId: null },
  };
}

function entries(first: number, count: number): RecordEntry[] {
  return Array.from({ length: count }, (_, i): RecordEntry[] => {
    const seq = first + i;
    const at = seq * 100 + 100;
    return [
      { key: `prompt-${seq}`, turn: `source-${seq}`, at,
        event: { kind: 'message', role: 'user', messageId: `prompt-${seq}`, text: `Question ${seq}` } },
      { key: `reply-${seq}`, at: at + 1,
        event: { kind: 'message', role: 'assistant', messageId: `reply-${seq}`, text: `Answer ${seq}` } },
      { key: `done-${seq}`, at: at + 2, boundary: { kind: 'turn_end' } },
    ];
  }).flat();
}

function replay(first: number, count: number): Promise<SessionTimeline> {
  return createSessionTimeline({
    locator,
    async start(events) { events.onEntries(entries(first, count)); },
    stop() {},
  }, { sessionId, ...(first ? { resume, turnIndexBase: first } : {}) });
}

it('opens a bounded live window and reads old pages and outline from the SQLite display directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gugu-display-reader-store-'));
  const store = await openDisplayStore(root, sessionId);
  const complete = await replay(0, 60);
  const warm = await replay(40, 20);
  try {
    const turns = complete.getSnapshot({ limit: 60 }).turns;
    const rows: DisplayTurn[] = turns.map(turn => ({
      turn, start: null, images: [],
      identities: [{ kind: 'nativeMessage', value: turn.seq === 3 || turn.seq === 23 ? 'repeat' : `native-${turn.seq}` }],
      outline: outlineEntryOfTurn(turn),
      published: { metaSeq: 1, orderSeq: 1, touchedSeq: 1, items: [] },
    }));
    for (let index = 0; index < 6; index++) {
      const count = (index + 1) * 10;
      const currentSegment = index === 5 ? 6 : null;
      await store.commit({
        expectedGeneration: index === 0 ? null : index,
        head: { ...point(count), epoch: warm.epoch, turnCount: count, currentSegment },
        segments: [{ number: index + 1, sealed: currentSegment === null, from: point(index * 10), to: point(count),
          turns: rows.slice(index * 10, count) }],
      });
    }
    const pageBodies = vi.spyOn(store, 'readPage');
    const pointBody = vi.spyOn(store, 'readTurn');
    attachSessionDisplay(warm, store);
    const snapshot = await displaySnapshot(warm);
    expect(snapshot.turns).toEqual(turns.slice(40));
    expect(snapshot.hasOlder).toBe(true);
    expect(pageBodies).not.toHaveBeenCalled();

    const bridging = await displayOlder(warm, { beforeTurnId: turns[42]!.id });
    expect(bridging.turns).toEqual(turns.slice(22, 42));
    expect(pageBodies).toHaveBeenLastCalledWith({ beforeSeq: 40, limit: 18 });
    const past = await displayOlder(warm, { beforeTurnId: turns[22]!.id });
    expect(past.turns).toEqual(turns.slice(2, 22));
    expect(await displayTurnIdForSeq(warm, 2)).toBe(turns[2]!.id);
    expect(pointBody).not.toHaveBeenCalled();
    for (const expected of [3, 13, 24, 3, 34, 13]) {
      const value = expected === 3 ? 'repeat' : `native-${expected}`;
      const found = await findDisplayTurn(warm, { kind: 'nativeMessage', value }, turn => turn.seq === expected || turn.seq === 23);
      expect(found?.turn).toEqual(turns[expected]);
    }
    expect(pointBody.mock.calls.map(([where]) => where.seq)).toEqual([3, 13, 24, 34, 13]);

    const streamed = [];
    for await (const page of displayTurnPages(warm)) {
      expect(page.length).toBeLessThanOrEqual(DISPLAY_PAGE_TURNS);
      streamed.push(...page.map(turn => turn.id));
    }
    expect(streamed).toEqual(turns.map(turn => turn.id));

    // With every body file moved aside, the outline can only come from directory rows and the live window.
    const directory = sessionDisplayDirectory(root, sessionId);
    for (const segment of await store.segments()) await rename(join(directory, segment.file), join(directory, `${segment.file}.hidden`));
    const input = { beforeTurnId: turns[59]!.id };
    const projected = vi.spyOn(store, 'outline');
    const outline = await displayOutline(warm, input);
    expect(outline.turns.map(turn => turn.id)).toEqual(turns.slice(27, 59).map(turn => turn.id));
    expect(outline.newer).toBeUndefined();
    expect(Buffer.byteLength(JSON.stringify(outline))).toBeLessThan(16 * 1024);
    expect(outline.turns[0]?.inputs[0]).toMatchObject({ reply: 'Answer 27' });
    const oldest = await displayOutline(warm, { ...input, cursor: { direction: 'older', turnId: outline.older! } });
    expect(oldest.turns.map(turn => turn.id)).toEqual(turns.slice(0, 27).map(turn => turn.id));
    expect(oldest.older).toBeUndefined();
    expect(await displayOutline(warm, { ...input, cursor: { direction: 'newer', turnId: oldest.newer! } })).toEqual(outline);
    expect(projected).toHaveBeenCalledTimes(3);
    expect(projected.mock.calls.every(([page]) => page.limit === 32)).toBe(true);
  } finally {
    warm.dispose();
    complete.dispose();
    await store.close();
    await rm(root, { recursive: true, force: true });
  }
});

it('measures the default page, three-segment cache and oversized turn separately on disk', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gugu-display-read-budget-'));
  const directory = sessionDisplayDirectory(root, sessionId);
  const store = await openDisplayStore(root, sessionId);
  const complete = await replay(0, 60);
  const warm = await replay(40, 20);
  const detach = attachSessionDisplay(warm, store);
  const bodyBytes = DISPLAY_SEGMENT_BYTES + 1_000_000;
  const groups = [[0, 10], [10, 11], [11, 20], [20, 30], [30, 40], [40, 60]] as const;
  const sum = (reads: readonly SegmentRead[]) => reads.reduce((bytes, read) => bytes + read.bytes, 0);
  const measure = async <T>(action: () => Promise<T>) => {
    const reads: SegmentRead[] = [];
    const result = await measuredReads.run({ directory, reads }, action);
    return { result, reads };
  };

  try {
    const turns = complete.getSnapshot({ limit: 60 }).turns;
    const rows: DisplayTurn[] = turns.map(turn => ({
      turn: turn.seq === 10 ? { ...turn, items: [{ kind: 'message', role: 'user', id: 'large-prompt', seq: 0, text: 'x'.repeat(bodyBytes) }] } : turn,
      start: null, images: [], published: { metaSeq: 1, orderSeq: 1, touchedSeq: 1, items: [] },
    }));
    for (const [index, [first, last]] of groups.entries()) {
      await store.commit({
        expectedGeneration: index || null,
        head: { ...point(last), epoch: warm.epoch, turnCount: last, currentSegment: null },
        segments: [{ number: index + 1, sealed: true, from: point(first), to: point(last), turns: rows.slice(first, last) }],
      });
    }
    const segments = await store.segments();
    const oversized = segments.filter(segment => segment.bytes > DISPLAY_SEGMENT_BYTES);
    expect(oversized).toHaveLength(1);
    const [large] = oversized;
    expect(large).toMatchObject({ firstSeq: 10, lastSeq: 10 });
    const largeFile = join(directory, large!.file);
    const byteLength = (row: DisplayTurn) => Buffer.byteLength(encodeDisplayTurn(row));

    const initialPage = await measure(() => store.readPage());
    expect(initialPage.result.turns.map(row => row.turn.seq)).toEqual(turns.slice(40).map(turn => turn.seq));
    expect(initialPage.result.hasOlder).toBe(true);
    expect(sum(initialPage.reads)).toBe(rows.slice(40).reduce((bytes, row) => bytes + byteLength(row), 0));

    const first = await measure(() => displaySnapshot(warm));
    expect(first.result.turns.map(turn => turn.seq)).toEqual(turns.slice(40).map(turn => turn.seq));
    expect(first.result.hasOlder).toBe(true);
    expect(first.reads).toHaveLength(0);

    const before = (seq: number) => displayOlder(warm, { beforeTurnId: turns[seq]!.id });
    const ordinary = await measure(() => before(40));
    expect(ordinary.result.turns.map(turn => turn.seq)).toEqual(turns.slice(20, 40).map(turn => turn.seq));
    expect(ordinary.result.hasOlder).toBe(true);
    expect(sum(ordinary.reads)).toBe(rows.slice(20, 40).reduce((bytes, row) => bytes + byteLength(row), 0));
    expect(ordinary.reads.some(read => read.file === largeFile)).toBe(false);

    const readPoint = (seq: number) => findDisplayTurn(warm, { kind: 'turn', value: turns[seq]!.id }, turn => turn.seq === seq);
    const cacheBytes: number[] = [];
    for (const seq of [1, 12, 23, 1, 33, 12]) {
      const probe = await measure(() => readPoint(seq));
      expect(probe.result?.turn.seq).toBe(seq);
      cacheBytes.push(sum(probe.reads));
    }
    expect(cacheBytes).toEqual([1, 12, 23, null, 33, 12].map(seq => seq === null ? 0 : byteLength(rows[seq]!)));

    const largePoint = await measure(() => readPoint(10));
    expect(largePoint.result?.turn.seq).toBe(10);
    expect(sum(largePoint.reads)).toBe(large!.bytes);
    expect(new Set(largePoint.reads.map(read => read.file))).toEqual(new Set([largeFile]));

    const mixed = await measure(() => before(30));
    expect(mixed.result.turns.map(turn => turn.seq)).toEqual(turns.slice(10, 30).map(turn => turn.seq));
    const prompt = mixed.result.turns[0]?.items[0];
    expect(prompt?.kind === 'message' ? Buffer.byteLength(prompt.text) : null).toBe(bodyBytes);
    const largePageBytes = sum(mixed.reads.filter(read => read.file === largeFile));
    const ordinaryPageBytes = sum(mixed.reads.filter(read => read.file !== largeFile));
    expect(largePageBytes).toBe(large!.bytes);
    expect(ordinaryPageBytes).toBe(rows.slice(11, 30).reduce((bytes, row) => bytes + byteLength(row), 0));
  } finally {
    await detach();
    warm.dispose();
    complete.dispose();
    await store.close();
    await rm(root, { recursive: true, force: true });
  }
});

function claudeRounds(first: number, count: number) {
  return Array.from({ length: count }, (_, i) => {
    const seq = first + i;
    const prompt = `prompt-${seq}`;
    const reply = `reply-${seq}`;
    return [
      { type: 'user', uuid: prompt, parentUuid: seq === 0 ? null : `reply-${seq - 1}`,
        timestamp: new Date(seq * 1000).toISOString(), sessionId: 'native',
        message: { role: 'user', content: [{ type: 'text', text: `Question ${seq}` }] } },
      { type: 'assistant', uuid: reply, parentUuid: prompt, sessionId: 'native',
        timestamp: new Date(seq * 1000 + 1).toISOString(),
        message: { id: reply, role: 'assistant', content: [{ type: 'text', text: `Answer ${seq}` }], stop_reason: 'end_turn' } },
    ];
  }).flat().map(entry => JSON.stringify(entry) + '\n').join('');
}

it('preserves native history identities across cold preparation, append, and reopening', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gugu-display-native-flow-'));
  const file = join(root, 'native.jsonl');
  const request: FoldRequest = { userData: root, sessionId: 'native-flow',
    locator: { harness: 'claude', providerSessionId: 'native', roots: [root], recordPath: file } };
  try {
    await writeFile(file, claudeRounds(0, 60));
    const initial = await prepareSessionDisplay(request);
    expect(initial.turnCount).toBe(60);
    await appendFile(file, claudeRounds(60, 2));
    const grown = await prepareSessionDisplay(request);
    expect(grown).toMatchObject({ epoch: initial.epoch, turnCount: 62 });
    expect(grown.generation).toBeGreaterThan(initial.generation);

    const opened = await openDisplayTimeline(request);
    const baseline = await createSessionTimeline(createSessionRecordSource(request.locator, { readMode: 'snapshot' }), { sessionId: request.sessionId });
    try {
      attachSessionDisplay(opened.timeline, opened.store);
      const whole = baseline.getSnapshot({ limit: 62 }).turns;
      const facts = (turns: typeof whole) => turns.map(turn => ({ id: turn.id, seq: turn.seq, ended: turn.outcome?.kind,
        text: turn.items.flatMap(item => item.kind === 'message' ? [item.text] : []) }));
      const newest = await displaySnapshot(opened.timeline);
      expect(newest.hasOlder).toBe(true);
      expect(facts(newest.turns)).toEqual(facts(whole.slice(42)));
      const older = await displayOlder(opened.timeline, { beforeTurnId: newest.turns[0]!.id });
      expect(facts(older.turns)).toEqual(facts(whole.slice(22, 42)));
      const outline = await displayOutline(opened.timeline, { beforeTurnId: whole[22]!.id });
      expect(outline.turns.map(turn => turn.id)).toEqual(whole.slice(0, 22).map(turn => turn.id));
    } finally {
      baseline.dispose();
      await opened.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('pages old turns when the Gugu journal is the only record', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gugu-display-journal-flow-'));
  const journalId = 'journal-flow';
  const request: FoldRequest = { userData: root, sessionId: journalId, locator: { harness: 'gugu', providerSessionId: journalId, roots: [root] } };
  const lines = Array.from({ length: 41 }, (_, seq) => ({
    id: `journal-${seq}`, at: seq * 100 + 100,
    turn: { seq, initiator: 'user', startedAt: seq * 100 + 100, outcome: { kind: 'done' },
      items: [{ id: `item-${seq}`, seq: 0, kind: 'message', role: 'user', text: `Journal prompt ${seq}` }] },
  }));
  try {
    await writeFile(join(root, `${journalId}.jsonl`), lines.map(line => JSON.stringify(line) + '\n').join(''));
    const head = await prepareSessionDisplay(request);
    expect(head.turnCount).toBe(41);
    const opened = await openDisplayTimeline(request);
    try {
      attachSessionDisplay(opened.timeline, opened.store);
      const newest = await displaySnapshot(opened.timeline);
      expect(newest.turns.map(turn => turn.id)).toEqual(lines.slice(21).map(line => line.id));
      expect(newest.hasOlder).toBe(true);
      const older = await displayOlder(opened.timeline, { beforeTurnId: newest.turns[0]!.id });
      expect(older.turns.map(turn => turn.id)).toEqual(lines.slice(1, 21).map(line => line.id));
    } finally {
      await opened.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

function notification(id: string, at: number | undefined, text = id): TranscriptTurn {
  return { id, seq: 0, initiator: 'user', ...(at === undefined ? {} : { startedAt: at }), outcome: { kind: 'done' },
    items: [{ id: `${id}:message:${id}`, seq: 0, kind: 'message', role: 'user', text }] };
}

function journalLine(turn: TranscriptTurn, recorded = false): string {
  return JSON.stringify({ id: turn.id, at: turn.startedAt ?? 1, turn, ...(recorded ? { recorded: true } : {}) }) + '\n';
}

let workerSource: string | undefined;
async function foldInWorker(request: FoldRequest, maxOldGenerationSizeMb?: number, repair?: FoldJob['repair']) {
  if (!workerSource) {
    const binding = createRequire(import.meta.url).resolve(resolve('apps/desktop/session-tooling/node-deps/node_modules/better-sqlite3'));
    const bundled = await build({
      entryPoints: [fileURLToPath(new URL('./fold-worker.ts', import.meta.url))], bundle: true, platform: 'node', format: 'cjs', write: false,
      plugins: [{ name: 'native-sqlite-test-binding',
        setup(builder) { builder.onResolve({ filter: /^better-sqlite3$/ }, () => ({ path: binding, external: true })); },
      }],
    });
    workerSource = bundled.outputFiles[0].text;
  }
  const client = createFoldClient(() => {}, () => new Worker(workerSource!, {
    eval: true, execArgv: [], resourceLimits: { maxOldGenerationSizeMb },
  }));
  try { return await client.fold(request, repair); }
  finally { await client.dispose(); }
}

it('preserves the host receipts, turn name and image origin when paging a worker-prepared old turn', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gugu-display-host-receipt-'));
  const file = join(root, 'native.jsonl');
  const database = join(root, 'host.db');
  const request: FoldRequest = { userData: root, sessionId: 'host-flow', hostDatabase: database,
    locator: { harness: 'claude', providerSessionId: 'native', roots: [root], recordPath: file } };
  const digest = nativePromptDigest('Question 0');
  const annotation = { number: 1, target: '/fixture/source.ts', comment: 'use this line', promptText: 'source.ts:123' };
  const link = { turn: 'host-published-turn', referenceId: 'host-reference', opened: true };
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+hAkQAAAAASUVORK5CYII=';
  try {
    const host = new Database(database);
    try {
      host.exec('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
      const keep = host.prepare('INSERT INTO kv VALUES (?, ?)');
      keep.run(nativePromptKey(request.sessionId, digest), JSON.stringify({ text: 'The original prompt', annotations: [annotation] }));
      keep.run(promptTurnKey(request.sessionId, digest), JSON.stringify([link]));
      keep.run(nativePromptTurnKey(request.sessionId, 'prompt-0'), JSON.stringify(link));
      keep.run(nativePromptTurnKey(request.sessionId, 'prompt-1'), JSON.stringify({ ...link, opened: false }));
    } finally { host.close(); }
    const old = claudeRounds(0, 1).trimEnd().split('\n');
    const toolSteps = [
      { type: 'assistant', uuid: 'call-row', parentUuid: 'prompt-0', message: { id: 'call-message',
        role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'capture', name: 'Screenshot', input: {} }] } },
      { type: 'user', uuid: 'image-row', parentUuid: 'call-row', message: { role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'capture',
          content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: png } }] }] } },
      { ...JSON.parse(old[1]!), parentUuid: 'image-row' },
    ].map((row, index) => JSON.stringify({ timestamp: new Date(index + 1).toISOString(), sessionId: 'native', ...row }));
    await writeFile(file, [old[0], ...toolSteps, claudeRounds(1, 41)].join('\n'));
    const head = await foldInWorker(request);
    expect(head.turnCount).toBe(41);
    const repair = vi.fn((position: NonNullable<FoldJob['repair']>) => foldInWorker(request, undefined, position));
    const { timeline, store, close } = await openDisplayTimeline(request, { repair });
    try {
      attachSessionDisplay(timeline, store);
      const newest = await displaySnapshot(timeline);
      expect(newest.turns[0]?.seq).toBe(21);
      const middle = await displayOlder(timeline, { beforeTurnId: newest.turns[0]!.id });
      const oldest = await displayOlder(timeline, { beforeTurnId: middle.turns[0]!.id });
      const turn = oldest.turns[0];
      expect(turn).toMatchObject({ id: link.turn, referenceId: link.referenceId, seq: 0 });
      expect(turn?.items[0]).toMatchObject({ text: 'The original prompt', annotations: [annotation], _meta: { [HOST_PROMPT_HASH]: digest } });
      expect(turn?.items).toContainEqual(expect.objectContaining({ role: 'user', text: 'Question 1' }));
      expect(await displayTurnIdForSeq(timeline, 1)).toBe('host-flow:prompt-2');
      const location = await store.locate({ kind: 'item', value: 'tool:capture' });
      expect(location?.turnId).toBe(link.turn);
      const row = await store.readTurn(location!);
      const image = row?.images[0];
      expect(image?.itemId.startsWith(`${link.turn}:`)).toBe(true);
      expect(await displayToolImage(timeline, image!.itemId, 0)).toEqual({ mimeType: 'image/png', data: png });

      const invalidate = new Database(database);
      try {
        const update = invalidate.prepare('UPDATE kv SET value = ? WHERE key = ?');
        update.run('null', nativePromptKey(request.sessionId, digest));
        const conflictingTurn = { ...link, turn: 'late-publication', referenceId: 'late-reference' };
        update.run(JSON.stringify(conflictingTurn), nativePromptTurnKey(request.sessionId, 'prompt-0'));
        update.run(JSON.stringify([conflictingTurn]), promptTurnKey(request.sessionId, digest));
      } finally { invalidate.close(); }
      const changed = await displayOlder(timeline, { beforeTurnId: middle.turns[0]!.id });
      expect(changed.turns[0]).toMatchObject({ id: link.turn, referenceId: link.referenceId });
      expect(changed.turns[0]?.items[0]).toMatchObject({ text: 'Question 0' });
      expect(changed.turns[0]?.items[0]).not.toHaveProperty('annotations');
      const outline = await displayOutline(timeline, { beforeTurnId: middle.turns[0]!.id });
      expect(outline.turns[0]?.inputs[0]?.candidates[0]?.text).toBe('Question 0');
      expect(await displayToolImage(timeline, image!.itemId, 0)).toEqual({ mimeType: 'image/png', data: png });
      const [segment] = await store.segments();
      await writeFile(join(sessionDisplayDirectory(root, request.sessionId), segment.file), '');
      expect(await store.readTurn(location!)).toEqual(row);
      expect(repair).toHaveBeenCalledExactlyOnceWith({ segment: segment.number, generation: segment.generation });
    } finally { await close(); }
    await appendFile(file, claudeRounds(42, 1));
    const appended = await foldInWorker(request);
    expect(appended).toMatchObject({ epoch: head.epoch, turnCount: 42 });
    const disk = await openReadableSessionDisplay(root, request.sessionId);
    try {
      expect((await disk.readPage({ limit: 1 })).turns[0]?.turn).toMatchObject({ id: 'host-flow:prompt-42', seq: 41 });
    } finally { await disk.close(); }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('refreshes an older native prompt after a host receipt lands without changing the native record', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gugu-display-late-host-receipt-'));
  const file = join(root, 'native.jsonl');
  const database = join(root, 'host.db');
  const request: FoldRequest = { userData: root, sessionId: 'late-host-receipt', hostDatabase: database,
    locator: { harness: 'claude', providerSessionId: 'native', roots: [root], recordPath: file } };
  const host = new Database(database);
  const digest = nativePromptDigest('Question 0');
  const annotation = { number: 1, target: '/fixture/source.ts', comment: 'use this line', promptText: 'source.ts:123' };
  const readReceipt = (key: string) => {
    const row = host.prepare<[string], { value: string }>('SELECT value FROM kv WHERE key = ?')
      .get(nativePromptKey(request.sessionId, key));
    return row ? JSON.parse(row.value) as { text: string; annotations: typeof annotation[] } : undefined;
  };
  try {
    host.exec('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    const oversized = claudeRounds(10, 1).replace('Answer 10', 'x'.repeat(DISPLAY_SEGMENT_BYTES + 1));
    await writeFile(file, claudeRounds(0, 10) + oversized + claudeRounds(11, 50));
    const initial = await foldInWorker(request);
    expect(initial.turnCount).toBe(61);
    const directory = sessionDisplayDirectory(root, request.sessionId);
    const sealedSegments = async () => {
      const store = await openReadableSessionDisplay(root, request.sessionId);
      try { return (await store.segments()).filter(segment => segment.sealed); }
      finally { await store.close(); }
    };
    const sealed = await sealedSegments();
    expect(sealed).toContainEqual(expect.objectContaining({ firstSeq: 0, lastSeq: 9 }));
    const compare = async (text: string, update?: () => void) => {
      const { timeline, store, close } = await openDisplayTimeline(request, { hostPrompts: readReceipt });
      const release = attachSessionDisplay(timeline, store);
      try {
        const anchor = await displayTurnIdForSeq(timeline, 1);
        expect(anchor).toBeDefined();
        const first = await displayOlder(timeline, { beforeTurnId: anchor! });
        update?.();
        const page = await displayOlder(timeline, { beforeTurnId: anchor! });
        const outlineReads: SegmentRead[] = [];
        const outline = await measuredReads.run({ directory, reads: outlineReads },
          () => displayOutline(timeline, { beforeTurnId: anchor! }));
        expect(outline.turns[0]?.inputs[0]?.candidates[0]?.text).toBe(text);
        expect(outline.turns[0]?.inputs[0]).not.toHaveProperty('nativePrompt');
        expect(outlineReads).toEqual([]);
        expect(page.turns[0]?.id).toBe(first.turns[0]?.id);
        expect(page.turns[0]?.items[0]).toMatchObject({ text });
        return page.turns[0]?.items[0];
      } finally { await release(); await close(); }
    };
    await compare('Question 0');
    const insertReceipt = () => host.prepare('INSERT INTO kv VALUES (?, ?)').run(nativePromptKey(request.sessionId, digest),
      JSON.stringify({ text: 'The original prompt', annotations: [annotation] }));
    expect(await compare('The original prompt', insertReceipt)).toMatchObject({ annotations: [annotation] });
    const legacy = await createSessionTimeline(createSessionRecordSource(request.locator, { readMode: 'snapshot' }),
      { sessionId: request.sessionId, hostPrompts: readReceipt });
    try {
      const shown = legacy.getSnapshot({ limit: 61 }).turns[0]?.items[0];
      expect(shown).toMatchObject({ text: 'The original prompt', annotations: [annotation] });
      const after = await foldInWorker(request);
      expect(after).toMatchObject({ sourceBytes: initial.sourceBytes, generation: initial.generation, epoch: initial.epoch });
      expect(await compare('The original prompt')).toEqual(shown);
      expect(await sealedSegments()).toEqual(sealed);
    } finally { legacy.dispose(); }
  } finally { host.close(); await rm(root, { recursive: true, force: true }); }
});

it('releases the previous page and scan after a native source replacement', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gugu-display-source-replaced-'));
  const file = join(root, 'native.jsonl');
  const replacement = join(root, 'replacement.jsonl');
  const request: FoldRequest = { userData: root, sessionId: 'source-replaced',
    locator: { harness: 'claude', providerSessionId: 'native', roots: [root], recordPath: file } };
  try {
    await writeFile(file, claudeRounds(0, 61));
    const original = await foldInWorker(request);
    const { timeline, store, flush, close } = await openDisplayTimeline(request);
    const detach = attachSessionDisplay(timeline, store, { diskEpoch: original.epoch, refresh: flush });
    const iterator = displayTurnPages(timeline)[Symbol.asyncIterator]();
    try {
      const oldEpoch = timeline.epoch;
      expect((await iterator.next()).value[0]?.items[0]).toMatchObject({ text: 'Question 0' });
      await writeFile(replacement, claudeRounds(100, 41));
      await rename(replacement, file);
      await timeline.catchUp();
      const newHead = await flush();
      expect(timeline.epoch).not.toBe(oldEpoch);
      expect(newHead.epoch).not.toBe(original.epoch);
      await expect(iterator.next()).rejects.toThrow('session record changed');
      const anchor = await displayTurnIdForSeq(timeline, 1);
      expect(anchor).toBeDefined();
      const older = await displayOlder(timeline, { beforeTurnId: anchor! });
      expect(older.turns[0]?.items[0]).toMatchObject({ text: 'Question 100' });
      expect(await displayOutline(timeline, { beforeTurnId: anchor! })).toMatchObject({
        turns: [{ inputs: [{ candidates: [{ text: 'Question 100' }] }] }],
      });
    } finally { await iterator.return?.(); await detach(); await close(); }
    const pinned = new Database(join(sessionDisplayDirectory(root, request.sessionId), 'directory.sqlite'));
    try { expect(pinned.pragma('wal_checkpoint(TRUNCATE)')).toMatchObject([{ busy: 0 }]); }
    finally { pinned.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('keeps mixed on-disk pagination, point lookups and search scans identical to the legacy journal merge', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gugu-display-mixed-flow-'));
  const file = join(root, 'native.jsonl');
  const journalFile = join(root, 'mixed-flow.jsonl');
  const request: FoldRequest = { userData: root, sessionId: 'mixed-flow',
    locator: { harness: 'claude', providerSessionId: 'native', roots: [root], recordPath: file },
    journal: { harness: 'gugu', providerSessionId: 'mixed-flow', roots: [root] } };
  const legacy = () => createSessionTimeline(createSessionRecordSource(request.locator, { readMode: 'snapshot' }), {
    sessionId: request.sessionId, journal: createSessionRecordSource(request.journal!, { readMode: 'snapshot' }),
  });
  try {
    await writeFile(file, claudeRounds(0, 65));
    await writeFile(journalFile, [
      notification('before', undefined), notification('late', 37_500), notification('backdated', 17_500),
      notification('same-time', 38_000), notification('after', 99_000), notification('late', 37_500, 'revised notification'),
    ].map(turn => journalLine(turn)).join(''));
    const plain = await legacy();
    const target = plain.getSnapshot({ limit: 100 }).turns.find(turn =>
      turn.items.some(item => item.kind === 'message' && item.text === 'Question 4'))!;
    plain.dispose();
    const outcome: TranscriptTurn = {
      ...target, id: 'recorded-4', endedAt: 4_999, outcome: { kind: 'error', detail: 'host detail' },
      items: [...target.items, { id: 'recorded-4:message:more', seq: 2, kind: 'message', role: 'assistant', text: 'longer answer' }],
    };
    await appendFile(journalFile, journalLine(outcome, true));
    const initial = await prepareSessionDisplay(request);
    const opened = await openDisplayTimeline(request);
    const disk = await openReadableSessionDisplay(root, request.sessionId);
    attachSessionDisplay(opened.timeline, opened.store, { diskEpoch: initial.epoch, refresh: opened.flush });
    const verify = async () => {
      const baseline = await legacy();
      try {
        const expected = baseline.getSnapshot({ limit: 200 }).turns;
        const scanned: TranscriptTurn[] = [];
        for await (const page of disk.scan({ batchSize: 7 })) {
          expect(page.length).toBeLessThanOrEqual(7);
          scanned.push(...page.map(row => row.turn));
        }
        expect(scanned).toEqual(expected);
        expect((await disk.head())?.turnCount).toBe(expected.length);
        expect((await disk.outline({ limit: 200 })).entries.map(row => [row.turnId, row.seq]))
          .toEqual(expected.map(row => [row.id, row.seq]));
        const found = await disk.locate({ kind: 'item', value: 'recorded-4:message:more' });
        expect(found?.turnId).toBe(target.id);
        expect(found && (await disk.readTurn(found))?.turn.outcome).toEqual(expected.find(turn => turn.id === target.id)?.outcome);
        const snapshot = await displaySnapshot(opened.timeline);
        expect(snapshot.turns).toEqual(expected.slice(-20));
        const older = await displayOlder(opened.timeline, { beforeTurnId: snapshot.turns[0]!.id });
        expect(older.turns).toEqual(expected.slice(-40, -20));
        return expected;
      } finally { baseline.dispose(); }
    };
    try {
      const before = await verify();
      expect(before.findIndex(turn => turn.id === 'late') + 1).toBe(before.findIndex(turn => turn.id === 'backdated'));
      expect(before.some(turn => turn.id === outcome.id)).toBe(false);
      expect((await opened.flush()).generation).toBe(initial.generation);

      const beforeRevision = opened.timeline.getCursor();
      await appendFile(journalFile, journalLine({ ...outcome, outcome: { kind: 'error', detail: 'newer host detail' } }, true));
      await opened.timeline.catchUp();
      const revised = await disk.locate({ kind: 'turn', value: target.id });
      expect((await disk.readTurn(revised!))?.turn.outcome).toEqual({ kind: 'error', detail: 'newer host detail' });
      expect(opened.timeline.getAfter(beforeRevision).ok).toBe(false);

      const cursor = opened.timeline.getCursor();
      await appendFile(journalFile, journalLine(notification('unmatched', 17_500), true));
      await appendFile(file, claudeRounds(65, 2));
      await opened.timeline.catchUp();
      const changed = await opened.flush();
      expect(changed.generation).toBeGreaterThan(initial.generation);
      expect(opened.timeline.getAfter(cursor).ok).toBe(false);
      const after = await verify();
      expect(after.findIndex(turn => turn.id === 'backdated') + 1).toBe(after.findIndex(turn => turn.id === 'unmatched'));
      const oldOrder = opened.timeline.getCursor();
      const replacement = join(root, 'empty-journal');
      await writeFile(replacement, '');
      await rename(replacement, journalFile);
      await opened.timeline.catchUp();
      expect(opened.timeline.getAfter(oldOrder).ok).toBe(false);
      expect((await disk.head())?.turnCount).toBe(67);
      expect(await disk.locate({ kind: 'turn', value: 'backdated' })).toBeNull();
    } finally {
      await disk.close();
      await opened.close();
    }
    const reopened = await prepareSessionDisplay(request);
    expect(reopened.turnCount).toBe(67);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('leaves a failed live display write at the committed cursor through flush and close, then reopens the suffix', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gugu-display-tail-failure-'));
  const file = join(root, 'native.jsonl');
  const request: FoldRequest = { userData: root, sessionId: 'failed-tail', worker: true,
    locator: { harness: 'claude', providerSessionId: 'native', roots: [root], recordPath: file } };
  try {
    const prefix = claudeRounds(0, 12);
    await writeFile(file, prefix);
    const opened = await openDisplayTimeline(request);
    try {
      const committed = (await opened.store.head())!;
      const previous = await opened.store.readPage();
      const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2_000);
      const commit = vi.spyOn(opened.store, 'commit').mockRejectedValueOnce(new Error('display write failed'));
      try {
        await appendFile(file, claudeRounds(12, 2));
        await expect(opened.timeline.catchUp()).rejects.toThrow('display write failed');
        await appendFile(file, claudeRounds(14, 1));
        await expect(opened.flush()).rejects.toThrow('display write failed');
        await expect(opened.timeline.catchUp()).rejects.toThrow('display write failed');
        expect(commit).toHaveBeenCalledOnce();
        expect(await opened.store.head()).toEqual(committed);
        expect(await opened.store.readPage()).toEqual(previous);
        await expect(opened.close()).rejects.toThrow('display write failed');
        expect(commit).toHaveBeenCalledOnce();
      } finally {
        commit.mockRestore();
        now.mockRestore();
        await opened.close().catch(() => undefined);
      }
      const disk = await openDisplayStore(root, request.sessionId);
      try { expect(await disk.head()).toEqual(committed); } finally { await disk.close(); }
      const reads: SegmentRead[] = [];
      const reopened = await measuredReads.run({ directory: root, reads }, () => openDisplayTimeline(request));
      try {
        const page = await reopened.store.readPage();
        expect(page.turns.slice(0, 12).map(row => row.turn.id)).toEqual(previous.turns.map(row => row.turn.id));
        expect(page.turns.map(row => row.turn.items.find(item => item.kind === 'message')?.text))
          .toEqual(Array.from({ length: 15 }, (_, i) => `Question ${i}`));
        expect((await reopened.store.head())?.epoch).toBe(committed.epoch);
        const nativeBytes = reads.filter(read => read.file === file).reduce((n, read) => n + read.bytes, 0);
        expect(nativeBytes).toBeGreaterThan(0);
        expect(nativeBytes).toBeLessThan(Buffer.byteLength(prefix));
      } finally { await reopened.close(); }
    } finally { await opened.close().catch(() => undefined); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('organizes more journal body than fits in the worker heap and keeps old notifications readable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gugu-display-journal-memory-'));
  const file = join(root, 'native.jsonl');
  const journal = join(root, 'memory.jsonl');
  const request: FoldRequest = { userData: root, sessionId: 'memory',
    locator: { harness: 'claude', providerSessionId: 'native', roots: [root], recordPath: file },
    journal: { harness: 'gugu', providerSessionId: 'memory', roots: [root] } };
  const count = 512;
  const payload = 'x'.repeat(160 * 1024);
  try {
    await writeFile(file, claudeRounds(0, 41));
    const output = await open(journal, 'w');
    try {
      for (let seq = 0; seq < count; seq += 1) {
        await output.writeFile(journalLine(notification(`notice-${seq}`, seq * 100, `${seq}:${payload}`)));
      }
    } finally { await output.close(); }
    const limit = 64;
    expect((await stat(journal)).size).toBeGreaterThan(limit * 1024 * 1024);
    const head = await foldInWorker(request, limit);
    expect(head.turnCount).toBe(41 + count);
    expect(Buffer.byteLength(JSON.stringify(head))).toBeLessThanOrEqual(DISPLAY_HEAD_MAX_BYTES);
    const disk = await openReadableSessionDisplay(root, request.sessionId);
    try {
      const oldest = await disk.locate({ kind: 'turn', value: 'notice-0' });
      expect(oldest?.seq).toBe(1);
      expect((await disk.readTurn(oldest!))?.turn.items[0]).toMatchObject({ text: `0:${payload}` });
      const newest = await disk.readPage();
      expect(newest.turns).toHaveLength(DISPLAY_PAGE_TURNS);
      expect(newest.turns.at(-1)?.turn.id).toBe(`notice-${count - 1}`);
    } finally { await disk.close(); }
    expect((await foldInWorker(request, limit)).generation).toBe(head.generation);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
