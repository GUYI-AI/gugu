import { appendFile, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';

import { transcriptTurnSchema, type TranscriptTurn } from '../acp/models/turns/turn';
import { RECENT_ACTION_MAX_ENTRIES } from '../acp/recent-actions';
import type { FoldCheckpoint, SessionRecordSource, SessionTimeline, TimelineTurnStore } from './index';
import { memoryTurnStore } from './test-support';
import { createSessionTimeline, readRecordImage, TurnFold } from './index';
import { createCodexJsonlSource } from './sources/codex-jsonl';
import { createGuguJournalSource } from './sources/gugu-journal';

// @@@no-resident-turns: a long record's settled turns leave memory for the turn store, and every reader still sees the
// timeline a whole read in memory shows: the same turns, ids and seqs, however often it was checkpointed and read on.

const THREAD_ID = '019ed98a-a0ce-7f63-a9aa-04e0760a80c2';
const START = Date.UTC(2026, 5, 18, 7, 0, 0);
const disposers: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (disposers.length > 0) await disposers.pop()?.();
});

/** Codex rollout lines for turns `from`…`to`, a minute apart, each a prompt, a command and a reply (`output` long). */
function turnLines(from: number, to: number, output = 0): string {
  const lines: string[] = [];
  for (let turn = from; turn < to; turn += 1) {
    const at = (second: number) => new Date(START + turn * 60_000 + second * 1000).toISOString();
    const line = (second: number, type: string, payload: object) => JSON.stringify({ type, timestamp: at(second), payload });
    lines.push(
      line(0, 'event_msg', { type: 'task_started' }),
      line(1, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: `question ${turn}` }] }),
      line(2, 'response_item', { type: 'function_call', name: 'exec_command', call_id: `call-${turn}`, arguments: JSON.stringify({ cmd: `step ${turn}` }) }),
      line(3, 'response_item', { type: 'function_call_output', call_id: `call-${turn}`, output: output > 0 ? 'x'.repeat(output) : `output ${turn}` }),
      line(4, 'response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `answer ${turn}` }] }),
      line(5, 'event_msg', { type: 'task_complete' }),
    );
  }
  return lines.join('\n') + '\n';
}

async function stage(turns: number): Promise<{ root: string; file: string }> {
  const root = await mkdtemp(join(tmpdir(), 'stored-turns-'));
  disposers.push(() => rm(root, { recursive: true, force: true }));
  const dayDir = join(root, '2026', '06', '18');
  await mkdir(dayDir, { recursive: true });
  const file = join(dayDir, `rollout-2026-06-18T07-00-00-${THREAD_ID}.jsonl`);
  await writeFile(file, turnLines(0, turns));
  return { root, file };
}

const memoryStore = memoryTurnStore;

/** Gugu's journal: whole turns the record does not hold, placed among the record's by when they started. */
function journal(starts: readonly number[]): SessionRecordSource {
  return {
    locator: { harness: 'gugu', providerSessionId: 'journal', roots: [] },
    async start(events) {
      events.onEntries(starts.map((startedAt, index) => ({ key: `gugu:note-${index}`, at: startedAt, committed: {
        id: `note-${index}`, seq: 0, initiator: 'system', startedAt, endedAt: startedAt,
        items: [{ kind: 'message', id: `note-${index}:message`, seq: 0, role: 'assistant', text: `note ${index}` }],
      } as unknown as TranscriptTurn })));
    },
    stop() {},
  };
}

async function open(root: string, options: { store?: TimelineTurnStore; checkpoint?: FoldCheckpoint | null; journal?: SessionRecordSource }) {
  const record = () => createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] });
  const timeline = await createSessionTimeline(record(), {
    sessionId: 'long', newEpoch: () => 'e',
    // A test journal starts again as it is (it holds its turns, not a file).
    ...(options.store ? { turnStore: options.store, reopen: () => ({ source: record(), journal: options.journal ?? null }) } : {}),
    ...(options.checkpoint ? { checkpoint: options.checkpoint } : {}),
    ...(options.journal ? { journal: options.journal } : {}),
  });
  disposers.push(() => timeline.dispose());
  return timeline;
}

/** As the fold process does: read on from the checkpoint, hand over the next one, stop. */
async function fold(root: string, store: TimelineTurnStore, checkpoint: FoldCheckpoint | null): Promise<FoldCheckpoint> {
  const timeline = await open(root, { store, checkpoint });
  const next = await timeline.archive!();
  timeline.dispose();
  expect(next).not.toBeNull();
  return next!;
}

async function allPages(timeline: SessionTimeline): Promise<TranscriptTurn[]> {
  const turns: TranscriptTurn[] = [];
  for await (const page of timeline.pages()) turns.push(...page);
  return turns;
}

/** Every turn by paging back from the snapshot, as a phone scrolls up. */
async function scrolledBack(timeline: SessionTimeline, limit: number): Promise<TranscriptTurn[]> {
  const snapshot = (await timeline.getSnapshot());
  let turns = snapshot.turns;
  let hasOlder = snapshot.hasOlder;
  while (hasOlder) {
    const page = await timeline.getOlder({ beforeTurnId: turns[0]!.id, limit });
    expect(page.turns.length).toBeGreaterThan(0);
    turns = [...page.turns, ...turns];
    hasOlder = page.hasOlder;
  }
  return turns;
}

it('reads a long record in segments across checkpoint round trips as one whole read in memory shows it', async () => {
  const { root, file } = await stage(100);
  const store = memoryStore();
  const first = await fold(root, store, null);
  await appendFile(file, turnLines(100, 230));
  const second = await fold(root, store, first);
  expect(second.stored.generation).toBe(first.stored.generation);
  await appendFile(file, turnLines(230, 300));
  const third = await fold(root, store, second);
  // Every turn is in the store, the last segment partly; memory holds none.
  expect(third.stored.count).toBe(300);
  expect(third.parser.transcript.committed).toEqual([]);

  const notes = [START - 30_000, START + 10 * 60_000 + 30_000, START + 150 * 60_000 + 30_000, START + 299 * 60_000 + 30_000];
  const whole = await open(root, { journal: journal(notes) });
  const stored = await open(root, { store, checkpoint: third, journal: journal(notes) });
  const expected = (await whole.getSnapshot({ limit: Number.MAX_SAFE_INTEGER })).turns;
  expect(expected).toHaveLength(304);

  const { cursor: _a, ...wholeSnapshot } = (await whole.getSnapshot());
  const { cursor: _b, ...storedSnapshot } = (await stored.getSnapshot());
  expect(storedSnapshot).toEqual(wholeSnapshot);
  expect(await allPages(stored)).toEqual(expected);
  expect(await scrolledBack(stored, 20)).toEqual(expected);
  expect(await scrolledBack(stored, 70)).toEqual(expected);

  // Read back to a turn far above: one answer from that turn to the one asked before, whatever the page size.
  const newest = storedSnapshot.turns[0]!;
  const upTo = expected.findIndex((turn) => turn.id === newest.id);
  const far = expected[3]!;
  const toTurn = await stored.getOlder({ beforeTurnId: newest.id, limit: 20, until: far.id });
  expect(toTurn).toEqual({ epoch: 'e', turns: expected.slice(3, upTo), hasOlder: true });
  // By a message in it, as a reader that was shown the message names it.
  const message = expected[70]!.items.find((item) => item.kind === 'message')!;
  expect((await stored.getOlder({ beforeTurnId: newest.id, until: message.id })).turns).toEqual(expected.slice(70, upTo));
  // A turn this history does not have: everything there is above.
  expect(await stored.getOlder({ beforeTurnId: newest.id, until: 'no-such-turn' })).toEqual({ epoch: 'e', turns: expected.slice(0, upTo), hasOlder: false });
});

it('shows an undelivered message where it was sent, in a whole read and by paging back alike', async () => {
  const { root } = await stage(300);
  const failed = [10, 299].map((after) => ({ place: null, insert: { id: `failed-${after}`, text: 'not sent', sentAt: START + after * 60_000 + 30_000, delivery: { state: 'failed' as const, resendable: true, failure: 'not sent' } } }));
  const whole = await open(root, {});
  const stored = await open(root, { store: memoryStore() });
  whole.syncInserts(failed);
  stored.syncInserts(failed);
  const expected = (await whole.getSnapshot({ limit: Number.MAX_SAFE_INTEGER })).turns;
  expect(expected.flatMap((turn, index) => (turn.id.startsWith('pending:') ? [[index, turn.id]] : []))).toEqual([[11, 'pending:failed-10:turn'], [301, 'pending:failed-299:turn']]);
  // Each stands between two places (the last after them all): every other turn keeps its place.
  expect(expected.filter((turn) => !turn.id.startsWith('pending:')).map((turn) => turn.seq)).toEqual(Array.from({ length: 300 }, (_, index) => index));
  expect(expected.map((turn) => turn.seq)).toEqual([...expected.map((turn) => turn.seq)].sort((a, b) => a - b));
  expect(await allPages(stored)).toEqual(expected);
  expect(await scrolledBack(stored, 20)).toEqual(expected);
});

it('keeps several messages waiting at one place in order, by whole numbers, however the pages fall', async () => {
  const { root } = await stage(300);
  // Turn 63 ends its stored segment: two were sent while it ran and one after it, before the segment that follows.
  const sent = [10 * 60_000 + 30_001, 10 * 60_000 + 30_002, 10 * 60_000 + 30_003, 63 * 60_000 + 2_500, 63 * 60_000 + 3_000, 63 * 60_000 + 30_000, 299 * 60_000 + 30_000, 299 * 60_000 + 30_001];
  const stored = await open(root, { store: memoryStore() });
  stored.syncInserts(sent.map((at) => ({ place: null, insert: { id: `waiting-${at}`, text: 'not sent', sentAt: START + at, delivery: { state: 'awaiting-choice' as const } } })));
  const all = await allPages(stored);
  expect(all).toHaveLength(308);
  expect(all.map((turn) => transcriptTurnSchema.safeParse(turn).success)).not.toContain(false);
  expect(all.flatMap((turn, index) => (turn.id.startsWith('pending:') ? [[index, turn.id, turn.seq, turn.ahead]] : []))).toEqual(
    [11, 12, 13, 67, 68, 69, 306, 307].map((index, order) => [index, `pending:waiting-${sent[order]}:turn`, [11, 11, 11, 64, 64, 64, 300, 300][order], order + 1]));
  for (const size of [1, 2, 7, 64]) {
    expect(await scrolledBack(stored, size)).toEqual(all);
    // An App asks for the page before a number, not before a turn (`recordHistoryPage`): it is shown each once as well.
    let page = await stored.getSnapshot({ limit: size });
    let shown = page.turns;
    while (page.hasOlder) {
      const before = all.find((turn) => turn.seq === shown[0]!.seq)!;
      page = { ...page, ...await stored.getOlder({ beforeTurnId: before.id, limit: size }) };
      expect(page.turns.length).toBeGreaterThan(0);
      shown = [...page.turns, ...shown];
    }
    expect(shown).toEqual(all);
  }
});

/** A session of `settled` turns and one that runs, its stored turns read through `whileRead`, which is told of every read. */
async function running(settled: number) {
  const { root, file } = await stage(settled);
  const lines = (turn: number) => turnLines(turn, turn + 1).trimEnd().split('\n');
  await appendFile(file, `${lines(settled).slice(0, -1).join('\n')}\n`);
  const store = memoryStore();
  let read = async () => {};
  const asked = <T extends unknown[], R>(call: (...args: T) => Promise<R>) => async (...args: T) => { const got = await call(...args); await read(); return got; };
  const timeline = await open(root, { store: { ...store, read: asked(store.read.bind(store)), outline: asked(store.outline.bind(store)) } });
  let next = settled;
  return {
    timeline,
    /** The running turn ends, the next one opens, and all that settled goes to the store. */
    goOn: async (turns = 1) => {
      for (let count = 0; count < turns; count += 1) {
        await appendFile(file, `${lines(next).at(-1)}\n${lines(next += 1).slice(0, -1).join('\n')}\n`);
      }
      await timeline.catchUp();
      await timeline.archive!();
    },
    onRead: (does: () => Promise<void>) => { let busy = false; read = async () => { if (busy) return; busy = true; try { await does(); } finally { busy = false; } }; },
  };
}

// @@@one-view: the turns go on to the store while a reader is between two reads, at any count and however many it reads at once.
it.each([1, 63, 64, 192, 194, 256, 300])('every reader of more than the tail has each turn once while turns settle under it, from %i settled turns', async (settled) => {
  for (const outline of [false, true]) {
    const { timeline, goOn, onRead } = await running(settled);
    const before = (await timeline.getSnapshot({ limit: 1000 })).turns.map((turn) => turn.id);
    expect(before).toHaveLength(settled + 1);
    let went = 0;
    onRead(async () => { went += 1; if (went <= 4) await goOn(went % 2 ? 1 : 70); });
    const walked: TranscriptTurn[] = [];
    for await (const page of timeline.pages({ outline })) walked.push(...page);
    expect(went).toBeGreaterThan(0);
    expect(walked.map((turn) => turn.id)).toEqual(before);
    expect(walked.map((turn) => turn.seq)).toEqual(before.map((_, seq) => seq));
  }
});

it('a snapshot is one moment\'s, its cursor too: what settled while it was read comes after it, and pages before it join on', async () => {
  const { timeline, goOn, onRead } = await running(194);
  const before = (await timeline.getSnapshot({ limit: 1000 })).turns;
  const cursor = timeline.getCursor();
  let went = 0;
  onRead(async () => { if ((went += 1) <= 2) await goOn(3); });
  const snapshot = await timeline.getSnapshot({ limit: 40 });
  expect(snapshot.cursor).toEqual(cursor);
  expect(snapshot.turns).toEqual(before.slice(-40));
  onRead(async () => {});
  const older = await timeline.getOlder({ beforeTurnId: snapshot.turns[0]!.id, limit: 40 });
  expect(older.turns).toEqual(before.slice(-80, -40));
  const after = await timeline.getAfter(snapshot.cursor);
  if (!after.ok) throw new Error(after.reset);
  const shown = new Map(snapshot.turns.map((turn) => [turn.id, turn]));
  for (const turn of after.batch.turns) shown.set(turn.id, turn as unknown as TranscriptTurn);
  const now = (await timeline.getSnapshot({ limit: 1000 })).turns;
  expect([...shown.keys()]).toEqual(now.slice(-shown.size).map((turn) => turn.id));
  expect(shown.get(before.at(-1)!.id)!.endedAt).toBe(now[194]!.endedAt);
});

it('the fold itself walks each turn once while turns settle under it', async () => {
  for (const settled of [30, 192, 194]) {
    const { root, file } = await stage(settled);
    const source = () => createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] });
    const fold = new TurnFold(source(), { sessionId: 'long', turnStore: memoryStore(), reopen: () => ({ source: source(), journal: null }) });
    disposers.push(() => fold.dispose());
    await fold.begin();
    const count = fold.storedCount + fold.tail().length;
    const seqs: number[] = [];
    let next = settled;
    for await (const page of fold.pages()) {
      seqs.push(...page.map((turn) => turn.seq));
      await appendFile(file, turnLines(next, next += 5));
      await fold.catchUp();
    }
    expect(count).toBe(settled);
    expect(seqs).toEqual(Array.from({ length: count }, (_, seq) => seq));
  }
});

it('a message that waits among stored turns, and is heard while they are walked, is walked once', async () => {
  const { timeline, onRead } = await running(200);
  const waiting = { place: null, insert: { id: 'waiting', text: 'not sent', sentAt: START + 150 * 60_000 + 30_000, delivery: { state: 'failed' as const, resendable: true, failure: 'not sent' } } };
  timeline.syncInserts([waiting]);
  const before = (await timeline.getSnapshot({ limit: 1000 })).turns.map((turn) => turn.id);
  expect(before[151]).toBe('pending:waiting:turn');
  onRead(async () => timeline.syncInserts([]));
  expect((await allPages(timeline)).map((turn) => turn.id)).toEqual(before);
});

it('tells an open page when a message that waits after stored turns is taken back', async () => {
  const { root } = await stage(300);
  const stored = await open(root, { store: memoryStore() });
  await stored.archive!();
  const waiting = [1, 2, 3].map((at) => ({ place: null, insert: { id: `waiting-${at}`, text: `question ${at}`, sentAt: START + 300 * 60_000 + at * 1000, delivery: { state: 'awaiting-choice' as const, returnable: true as const } } }));
  stored.syncInserts(waiting);
  const removed: string[] = [];
  const stop = stored.subscribe(stored.getCursor(), (change) => { if (change.ok) removed.push(...change.batch.removedTurnIds); });
  stored.syncInserts([waiting[0]!, waiting[2]!]);
  await stored.getSnapshot({ limit: 5 });
  expect(removed).toEqual(['pending:waiting-2:turn']);
  stop();
  expect((await stored.getSnapshot({ limit: 2 })).turns.map((turn) => turn.id)).toEqual(['pending:waiting-1:turn', 'pending:waiting-3:turn']);
});

it('drains as it reads: a record read cold with a store holds the same turns', async () => {
  const { root } = await stage(300);
  const store = memoryStore();
  const whole = await open(root, {});
  const stored = await open(root, { store });
  const checkpoint = await stored.archive!();
  expect(checkpoint!.stored.count).toBeGreaterThan(0);
  expect(store.segments.size).toBe(Math.ceil(checkpoint!.stored.count / 64));
  expect(await allPages(stored)).toEqual((await whole.getSnapshot({ limit: Number.MAX_SAFE_INTEGER })).turns);
});

/** The host's side of `hear`: the inputs whose rows it still lists. */
const unheard = async (timeline: SessionTimeline, input: { id: string; text: string; sentAt: number }) => {
  const heard = await timeline.hear([input]);
  timeline.syncInserts(heard.length ? [] : [{ place: null, insert: { ...input, delivery: { state: 'failed', resendable: true, failure: 'not sent' } } }]);
  return heard;
};

// @@@one-echo-judgement: said once, by the fold, from what the store keeps beside the turns; no turn is read for it.
it('finds a stored input wherever it was read on to, and after a reopen, without reading a turn', async () => {
  const { root } = await stage(300);
  const store = memoryStore();
  const checkpoint = await fold(root, store, null);
  const whole = await open(root, {});
  const expected = (await whole.getSnapshot({ limit: 500 })).turns;
  const echoed = expected[64]!.items.find(item => item.kind === 'message' && item.role === 'user')!;
  // Sent while the segment before the one that holds it ran.
  const input = { id: echoed.id, text: 'not the same words', sentAt: START + 63 * 60_000 + 30_000 };
  for (const reverse of [false, true]) {
    const stored = await open(root, { store, checkpoint });
    store.reads.length = 0;
    expect(await unheard(stored, input)).toEqual([{ id: echoed.id, turn: expected[64]!.id, nativeReceiptId: expect.any(String) }]);
    expect(store.reads.map(read => read.what)).toEqual(['echoes']);
    expect(await stored.hear([{ ...input, id: 'never-sent-anywhere-at-all' }])).toEqual([]);
    const read = reverse ? (tl: SessionTimeline) => scrolledBack(tl, 20) : allPages;
    expect((await read(stored)).map(row => row.id)).toEqual(expected.map(row => row.id));
    stored.dispose();
  }
});

it('a journal echo stands for a pending input it went to the store before, and after a reset', async () => {
  const { root } = await stage(300);
  const notes = [START + 271 * 60_000 + 30_000];
  const note = { ...journal(notes) };
  let sink!: Parameters<SessionRecordSource['start']>[0];
  note.start = async events => { sink = events; };
  const timeline = await open(root, { store: memoryStore(), journal: note });
  const input = { id: 'failed-next-page', text: 'sent from another device', sentAt: START + 10 * 60_000 + 30_000, delivery: { state: 'failed' as const, resendable: true, failure: 'not sent' } };
  const real: TranscriptTurn = { id: 'held', seq: 0, initiator: 'user', startedAt: notes[0], items: [
    { id: input.id, kind: 'message', role: 'user', text: input.text, seq: 1 },
  ] };
  const write = () => sink.onEntries([{ key: 'gugu:held', committed: real }]);
  write();
  timeline.syncInserts([{ insert: input, place: null }]);
  const copies = (rows: TranscriptTurn[]) => rows.flatMap(row => row.items.filter(item => item.id === input.id).map(() => row.id));
  expect(copies(await allPages(timeline))).toEqual(['held']);
  expect(copies(await scrolledBack(timeline, 50))).toEqual(['held']);
  sink.onReset('source_replaced');
  // Turns are stored: the fold reads both again (`refold`), and the journal sends nothing yet.
  await timeline.catchUp();
  expect(copies(await allPages(timeline))).toEqual(['pending:failed-next-page:turn']);
  write();
  expect(copies(await allPages(timeline))).toEqual(['held']);
});

it('tells of an input as it is read, of one asked about only once it is asked, and withdraws its placeholder when the host lets go of it', async () => {
  const { root, file } = await stage(300);
  const store = memoryStore();
  const checkpoint = await fold(root, store, null);
  const history = (await (await open(root, {})).getSnapshot({ limit: 500 })).turns;
  const id = history[5]!.items.find(item => item.kind === 'message' && item.role === 'user')!.id;
  const timeline = await open(root, { store, checkpoint });
  const input = { id, text: 'delayed', sentAt: START + 5 * 60_000 };
  timeline.syncInserts([{ place: null, insert: { ...input, sentAt: START + 291 * 60_000, delivery: { state: 'failed', resendable: true, failure: 'not sent' } } }]);
  const placeholder = 'pending:' + id + ':turn';
  const visible = async () => (await timeline.getSnapshot()).turns.some(row => row.id === placeholder);
  expect(await visible()).toBe(true);
  const removed: string[] = [];
  const stop = timeline.subscribe(timeline.getCursor(), change => { if (change.ok) removed.push(...change.batch.removedTurnIds); });
  expect(await unheard(timeline, input)).toMatchObject([{ turn: history[5]!.id }]);
  expect(removed).toEqual([placeholder]);
  expect(await visible()).toBe(false);
  stop();

  const said: string[] = [];
  timeline.onSaid(change => { said.push(...(change?.said ?? []).filter(one => one.native).map(one => one.turn)); });
  await appendFile(file, turnLines(300, 302));
  await timeline.catchUp();
  const latest = (await timeline.getSnapshot({ limit: 2 })).turns.map(turn => turn.id);
  expect(said).toEqual(expect.arrayContaining(latest));
  // Told once, not with every later change.
  said.length = 0;
  await appendFile(file, turnLines(302, 303));
  await timeline.catchUp();
  expect(said).not.toEqual(expect.arrayContaining([latest[0]]));
  expect(said).toHaveLength(1);
});

// The first page after an upgrade: the history takes seconds to look through, and shows the message far up.
it('draws a message once from the first page on: in the turn that shows it, or on its own once none is known to', async () => {
  const { root } = await stage(300);
  const store = memoryStore();
  const checkpoint = await fold(root, store, null);
  const timeline = await open(root, { store, checkpoint });
  const shown = (await timeline.findTurn({ seq: 5 }))!.items.find(item => item.kind === 'message' && item.role === 'user')!.id;
  const row = (id: string, inHistory?: 'unread' | 'shown') => ({ place: null, insert: { id, text: 'words', sentAt: START + 299 * 60_000 + 30_000, ...(inHistory ? { inHistory } : {}),
    delivery: { state: 'unknown' as const, resendable: true, failure: null } } });
  const drawn = async (id: string) => (await allPages(timeline)).flatMap(turn => turn.items.filter(item => item.id === id).map(() => turn.id));
  timeline.syncInserts([row(shown, 'unread'), row('nowhere', 'unread')]);
  expect(await drawn(shown)).toHaveLength(1);
  expect(await drawn('nowhere')).toEqual([]);
  timeline.syncInserts([row(shown, 'shown'), row('nowhere')]);
  expect(await drawn(shown)).toHaveLength(1);
  expect(await drawn('nowhere')).toEqual(['pending:nowhere:turn']);
});

// Where turns before it are stored, a revert reads both sources anew instead, and everything is asked again.
it('tells of the messages a revert takes out of the history, and of no other', async () => {
  const { root } = await stage(3);
  const note = { ...journal([]) };
  let sink!: Parameters<SessionRecordSource['start']>[0];
  note.start = async events => { sink = events; };
  const timeline = await open(root, { journal: note });
  const unsaid: string[] = [];
  timeline.onSaid(change => { unsaid.push(...(change?.unsaid ?? []).map(one => one.id)); });
  const line = (id: string, startedAt: number) => ({ key: `gugu:${id}`, committed: { id, seq: 0, initiator: 'user', startedAt, endedAt: startedAt + 1, outcome: { kind: 'done' },
    items: [{ id: `said-${id}`, kind: 'message', role: 'user', text: id, seq: 1, revertAnchor: `anchor-${id}` }] } as TranscriptTurn });
  sink.onEntries([line('kept', START + 10 * 60_000), line('dropped', START + 11 * 60_000)]);
  await timeline.catchUp();
  expect(unsaid).toEqual([]);
  sink.onEntries([{ key: 'revert', at: START + 12 * 60_000, revert: { anchor: 'anchor-dropped', startedAt: START + 11 * 60_000 } } as never]);
  await timeline.catchUp();
  expect(unsaid).toEqual(['said-dropped']);
});

it('drops native evidence on a new branch, even if the pending id survives', async () => {
  let sink!: Parameters<SessionRecordSource['start']>[0];
  const timeline = await createSessionTimeline({
    locator: { harness: 'codex', providerSessionId: 'record', roots: [] },
    async start(events) { sink = events; }, stop() {},
  }, { sessionId: 'reset' });
  disposers.push(() => timeline.dispose());
  sink.onEntries([{ key: 't', event: { kind: 'message', messageId: 'input', role: 'user', text: 'sent' }, at: START }]);
  const id = (await timeline.getSnapshot()).turns[0]!.items[0]!.id;
  timeline.syncInserts([{ place: null, insert: { id, text: 'sent', sentAt: START, delivery: { state: 'failed' as const, resendable: true, failure: 'not sent' } } }]);
  expect((await timeline.getSnapshot()).turns.map(t => t.id)).not.toContain('pending:' + id + ':turn');
  sink.onReset('source_replaced');
  sink.onEntries([{ key: 'changed', event: { kind: 'message', messageId: 'other', role: 'user', text: 'sent' }, at: START + 1 }]);
  expect((await timeline.getSnapshot()).turns.map(t => t.id)).toContain('pending:' + id + ':turn');
});

/** Gugu's journal as a file: `count` turns started at `startAt(index)`, each with a tool call carrying 20 KB, as a real one carries output. */
async function journalFile(count: number, startAt: (index: number) => number): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'stored-journal-'));
  disposers.push(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'S.jsonl'), journalLines(0, count, startAt));
  return root;
}

function journalLines(from: number, to: number, startAt: (index: number) => number): string {
  const lines = Array.from({ length: to - from }, (_, offset) => {
    const index = from + offset;
    const startedAt = startAt(index);
    const id = `note-${index}`;
    return JSON.stringify({ id, at: startedAt, turn: { id, seq: 0, initiator: 'agent', startedAt, endedAt: startedAt + 1000, outcome: { kind: 'done' }, items: [
      { kind: 'message', id: `${id}:message:ask`, seq: 0, role: 'user', text: `ask ${index}` },
      { kind: 'execute-tool-call', id: `${id}:tool:call-${index}`, seq: 1, toolCallId: `note-call-${index}`, title: 'run', status: 'done',
        toolName: 'Bash', rawInput: 'x'.repeat(20_000), command: `step ${index}` },
      { kind: 'message', id: `${id}:message:reply`, seq: 2, role: 'assistant', text: `reply ${index}` },
    ] } });
  });
  return lines.join('\n') + '\n';
}

/**
 * The same record and journal read twice: paged (its lines read back) and held whole (a source that cannot read a line
 * back). Every reader sees the same turns; the paged one keeps few journal turns whole, at most a store's worth.
 */
async function expectPagedJournal(records: number, count: number, startAt: (index: number) => number): Promise<void> {
  const { root } = await stage(records);
  const journalRoot = await journalFile(count, startAt);
  const paged = createGuguJournalSource({ harness: 'gugu', providerSessionId: 'S', roots: [journalRoot] });
  const read: number[] = [];
  const counted: SessionRecordSource = { ...paged, readCommitted: async (line) => { read.push(line.start); return paged.readCommitted!(line); } };
  const { readCommitted: _whole, ...held } = createGuguJournalSource({ harness: 'gugu', providerSessionId: 'S', roots: [journalRoot] });

  const whole = await open(root, { store: memoryStore(), journal: held });
  const stored = await open(root, { store: memoryStore(), journal: counted });
  const expected = await allPages(whole);
  expect(expected).toHaveLength(records + count);
  expect(expected.filter((turn) => turn.id.startsWith('note-')).every((turn) => JSON.stringify(turn).includes('x'.repeat(20_000)))).toBe(true);
  // The journal turns the fold holds whole (`TurnFold.journal`), its skeletons aside.
  const heldWhole = () => (stored as unknown as { feed: { journal: { whole: boolean }[] } }).feed.journal.filter((one) => one.whole).length;
  expect(heldWhole()).toBeLessThan(64 * 2);
  const { cursor: _a, ...wholeSnapshot } = (await whole.getSnapshot());
  const { cursor: _b, ...storedSnapshot } = (await stored.getSnapshot());
  expect(storedSnapshot).toEqual(wholeSnapshot);
  expect(await allPages(stored)).toEqual(expected);
  // Scrolled back, a journal turn placed just before a stored record turn is there too.
  expect(await scrolledBack(stored, 20)).toEqual(expected);
  expect(await scrolledBack(whole, 20)).toEqual(expected);
  // Older turns were read back for those reads, and did not stay.
  expect(read.length).toBeGreaterThanOrEqual(count - heldWhole());
  expect(heldWhole()).toBeLessThan(64 * 2);
}

it('pages a long journal: few of its turns stay whole, and every reader sees what a whole journal shows', async () => {
  await expectPagedJournal(300, 300, (index) => START + index * 60_000 + 30_000);
});

it('pages a journal crowded among few record turns: the record\'s oldest segment leaves, and the journal turns before its end', async () => {
  // 127 record turns are too few to leave on their own; 300 journal turns ran among turns 10 to 85, four a minute.
  await expectPagedJournal(127, 300, (index) => START + (10 + Math.floor(index / 4)) * 60_000 + (10 + (index % 4) * 12) * 1000);
});

it('reads a journal turn back whole only as its segment is written: segments queued behind a slow store stay skeletons', async () => {
  // 12-14 juma3: a 1.9 GB journal's first read drained segment after segment faster than the disk took them, each built
  // (its turns read back whole) at once, and the fold thread ran out of heap holding them.
  const { root } = await stage(20);
  const journalRoot = await journalFile(400, (index) => START + 30_000 + index * 2_000);
  const paged = createGuguJournalSource({ harness: 'gugu', providerSessionId: 'S', roots: [journalRoot] });
  const read: number[] = [];
  const counted: SessionRecordSource = { ...paged, readCommitted: async (line) => { read.push(line.start); return paged.readCommitted!(line); } };
  const store = memoryStore();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let writes = 0;
  const slow: TimelineTurnStore = { ...store, async append(generation, segment, data) { writes += 1; await gate; await store.append(generation, segment, data); } };
  const opening = (await open(root, { store: slow, journal: counted }));
  await expect.poll(() => writes).toBe(1);
  await new Promise((resolve) => setTimeout(resolve, 100));
  // Read back whole: the first segment, to be written, and the turns not yet cut into a segment; the segments queued
  // behind the first one wait as skeletons.
  expect(read.length).toBeLessThanOrEqual(64 + 127);
  release();
  const timeline = await opening;
  const { readCommitted: _whole, ...held } = createGuguJournalSource({ harness: 'gugu', providerSessionId: 'S', roots: [journalRoot] });
  const expected = await allPages(await open(root, { store: memoryStore(), journal: held }));
  expect(expected.filter((turn) => turn.id.startsWith('note-'))).toHaveLength(400);
  expect(await allPages(timeline)).toEqual(expected);
});

it('parks a call that runs on: the 300 turns after it are stored as they settle, and memory keeps only that call', async () => {
  const child = 'parked-child-thread';
  const at = (second: number) => new Date(START - 60_000 + second * 1000).toISOString();
  const line = (second: number, type: string, payload: object) => JSON.stringify({ type, timestamp: at(second), payload });
  const { root, file } = await stage(0);
  // Turn 0 starts a subagent and ends; the subagent runs on through the 300 turns after it.
  await writeFile(file, [
    line(0, 'event_msg', { type: 'task_started' }),
    line(1, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'start a long audit' }] }),
    line(2, 'response_item', { type: 'function_call', namespace: 'collaboration', name: 'spawn_agent', call_id: 'spawn', arguments: JSON.stringify({ message: 'audit' }) }),
    line(3, 'event_msg', { type: 'item_completed', item: { type: 'SubAgentActivity', id: 'spawn', kind: 'started', agent_thread_id: child, agent_path: '/root/audit' } }),
    line(4, 'response_item', { type: 'function_call_output', call_id: 'spawn', output: '{}' }),
    line(5, 'response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'started' }] }),
    line(6, 'event_msg', { type: 'task_complete' }),
  ].join('\n') + '\n' + turnLines(0, 300));
  await writeFile(file.replace(THREAD_ID, child), [
    line(3, 'event_msg', { type: 'task_started' }),
    line(3, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'audit' }] }),
  ].join('\n') + '\n');
  const store = memoryStore();
  const checkpoint = await fold(root, store, null);
  expect(checkpoint.stored.count).toBe(301);
  expect(checkpoint.parked).toEqual([expect.objectContaining({ seq: 0 })]);
  // Memory: that call's turn, and nothing of the 300 after it.
  expect(checkpoint.parser.transcript.committed.map((turn) => turn.id)).toEqual(checkpoint.parked[0]!.rows);
  const launch = (turns: TranscriptTurn[]) => turns[0]!.items.find((item) => item.kind === 'spawn-subagent-tool-call');
  const stored = await open(root, { store, checkpoint });
  const expected = await allPages(await open(root, {}));
  expect(expected).toHaveLength(301);
  expect(launch(expected)).toMatchObject({ agentStatus: 'running' });
  expect(await allPages(stored)).toEqual(expected);
  expect(await scrolledBack(stored, 20)).toEqual(expected);
  stored.dispose();

  // The subagent ends (its own record says so): its stored turn is written again at its place, and leaves memory.
  await appendFile(file.replace(THREAD_ID, child), [
    line(7, 'response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'AUDIT_DONE' }] }),
    line(8, 'event_msg', { type: 'task_complete' }),
  ].join('\n') + '\n');
  const ended = await fold(root, store, checkpoint);
  expect(ended.parked).toEqual([]);
  expect(ended.parser.transcript.committed).toEqual([]);
  const after = await allPages(await open(root, {}));
  expect(launch(after)).toMatchObject({ agentStatus: 'completed', outputText: 'AUDIT_DONE' });
  expect(await allPages(await open(root, { store, checkpoint: ended }))).toEqual(after);
});

it('a parked turn drawn from a journal turn read as its skeleton is written again with that turn whole', async () => {
  const child = 'parked-journal-child';
  const at = (second: number) => new Date(START - 60_000 + second * 1000).toISOString();
  const line = (second: number, type: string, payload: object) => JSON.stringify({ type, timestamp: at(second), payload });
  const { root, file } = await stage(0);
  await writeFile(file, [
    line(0, 'event_msg', { type: 'task_started' }),
    line(1, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'start a long audit' }] }),
    line(2, 'response_item', { type: 'function_call', namespace: 'collaboration', name: 'spawn_agent', call_id: 'spawn', arguments: JSON.stringify({ message: 'audit' }) }),
    line(3, 'event_msg', { type: 'item_completed', item: { type: 'SubAgentActivity', id: 'spawn', kind: 'started', agent_thread_id: child, agent_path: '/root/audit' } }),
    line(4, 'response_item', { type: 'function_call_output', call_id: 'spawn', output: '{}' }),
    line(5, 'event_msg', { type: 'task_complete' }),
  ].join('\n') + '\n' + turnLines(0, 70));
  await writeFile(file.replace(THREAD_ID, child), [
    line(3, 'event_msg', { type: 'task_started' }),
    line(3, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'audit' }] }),
  ].join('\n') + '\n');
  // The host's journal of that turn: what only it holds, the agent's words as drawn.
  const journalRoot = await mkdtemp(join(tmpdir(), 'parked-journal-'));
  disposers.push(() => rm(journalRoot, { recursive: true, force: true }));
  const startedAt = START - 60_000;
  const turn = { id: 'host-turn', seq: 0, initiator: 'user', startedAt, endedAt: startedAt + 5_000, outcome: { kind: 'done' }, items: [
    { kind: 'spawn-subagent-tool-call', id: 'host-turn:tool:spawn', seq: 0, toolCallId: 'spawn', title: 'spawn_agent', status: 'running' },
    { kind: 'message', id: 'host-turn:message:note', seq: 1, role: 'assistant', text: 'JOURNAL-NOTE' },
  ] };
  await writeFile(join(journalRoot, 'S.jsonl'), JSON.stringify({ id: 'host-turn@1', at: startedAt, turn, recorded: true }) + '\n');
  const journal = () => createGuguJournalSource({ harness: 'gugu', providerSessionId: 'S', roots: [journalRoot] });
  const store = memoryStore();
  const record = () => createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] });
  const foldOnce = async (checkpoint: FoldCheckpoint | null) => {
    const timeline = await createSessionTimeline(record(), { sessionId: 'long', newEpoch: () => 'e', turnStore: store, journal: journal(), journalPrimary: true,
      reopen: () => ({ source: record(), journal: journal() }), ...(checkpoint ? { checkpoint } : {}) });
    const next = await timeline.archive!();
    timeline.dispose();
    return next!;
  };
  const note = (turns: TranscriptTurn[]) => turns.flatMap((one) => one.items).find((item) => item.id === 'host-turn:message:note');
  // Read first as a restart reads it: the journal as skeletons, the turn parked as it goes to the store.
  const first = await foldOnce(null);
  expect(first.parked).toHaveLength(1);
  // Kept with the turn, the checkpoint among, as the host drew it: never as its skeleton (the agent's words left out).
  expect(first.parked[0]!.journal?.items.find((item) => item.id === 'host-turn:message:note')).toMatchObject({ text: 'JOURNAL-NOTE' });
  // The subagent ends: the parked turn is written again at its place, with its journal turn whole.
  await appendFile(file.replace(THREAD_ID, child), [
    line(7, 'response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'AUDIT_DONE' }] }),
    line(8, 'event_msg', { type: 'task_complete' }),
  ].join('\n') + '\n');
  const ended = await foldOnce(first);
  expect(ended.parked).toEqual([]);
  const reader = await createSessionTimeline(record(), { sessionId: 'long', newEpoch: () => 'e', turnStore: store, journal: journal(), journalPrimary: true,
    reopen: () => ({ source: record(), journal: journal() }), checkpoint: ended });
  disposers.push(() => reader.dispose());
  expect(note(await allPages(reader))).toMatchObject({ text: 'JOURNAL-NOTE' });
});

/** The paged journal of `journalFile`, its read-backs of the turns `missing` names failing (`null` or rejected) while it says. */
function missing(journalRoot: string, fails: (id: string) => 'null' | 'reject' | null): { source: SessionRecordSource; read: string[] } {
  const paged = createGuguJournalSource({ harness: 'gugu', providerSessionId: 'S', roots: [journalRoot] });
  const read: string[] = [];
  return { read, source: { ...paged, readCommitted: async (line) => {
    const found = await paged.readCommitted!(line);
    const id = found?.committed.id ?? '';
    read.push(id);
    const how = fails(id);
    if (how === 'reject') throw new Error(`read of ${id} failed`);
    return how === 'null' ? null : found;
  } } };
}

const replyOf = (turns: TranscriptTurn[], id: string) => turns.find((turn) => turn.id === id)?.items
  .find((item) => item.kind === 'message' && item.role === 'assistant');

// Dot's review of #5519 (P1): a read-back that failed once stood as the turn whole, in the store and in the checkpoint,
// and a healthy reopen from it read none back: the reply stayed empty.
for (const [where, id] of [['a segment queued', 'note-80'], ['the last turns', 'note-398']] as const) {
  for (const how of ['null', 'reject'] as const) {
    it(`a journal turn not read back (${how}, in ${where}) is read again, and never checkpointed as read`, async () => {
      const { root } = await stage(20);
      const journalRoot = await journalFile(400, (index) => START + 30_000 + index * 2_000);
      const { readCommitted: _whole, ...held } = createGuguJournalSource({ harness: 'gugu', providerSessionId: 'S', roots: [journalRoot] });
      const expected = await allPages(await open(root, { store: memoryStore(), journal: held }));
      expect(replyOf(expected, id)).toMatchObject({ text: `reply ${id.slice(5)}` });

      // Once: read again, and nothing is lost.
      let failed = 0;
      const store = memoryStore();
      const once = missing(journalRoot, (one) => one === id && failed++ === 0 ? how : null);
      const timeline = await open(root, { store, journal: once.source });
      expect(await allPages(timeline)).toEqual(expected);
      const checkpoint = await timeline.archive!();
      expect(checkpoint).not.toBeNull();
      const reopened = await open(root, { store, checkpoint, journal: missing(journalRoot, () => null).source });
      expect(await allPages(reopened)).toEqual(expected);

      // Every time: the fold says so and writes no checkpoint past it; a healthy fold then reads it whole.
      const errors: unknown[] = [];
      const always = missing(journalRoot, (one) => one === id ? how : null);
      const broken = await createSessionTimeline(createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] }), {
        sessionId: 'long', newEpoch: () => 'e', turnStore: memoryStore(), journal: always.source, onError: (error) => errors.push(error),
        reopen: () => ({ source: createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] }), journal: always.source }),
      });
      disposers.push(() => broken.dispose());
      expect(await broken.archive!()).toBeNull();
      expect(errors.length).toBeGreaterThan(0);
      expect(await allPages(await open(root, { store: memoryStore(), journal: missing(journalRoot, () => null).source }))).toEqual(expected);
    });
  }
}

it('a journal turn not read back after a checkpoint leaves that checkpoint the last: a healthy reopen from it reads the turn whole', async () => {
  const { root } = await stage(20);
  // The first 300 among the record's 20 turns; the 100 written after the checkpoint after them, as a session goes on.
  const startAt = (index: number) => index < 300 ? START + 30_000 + index * 2_000 : START + 20 * 60_000 + index * 2_000;
  const journalRoot = await journalFile(300, startAt);
  const store = memoryStore();
  const healthy = () => missing(journalRoot, () => null).source;
  const good = await open(root, { store, journal: healthy() });
  const checkpoint = (await good.archive!())!;
  good.dispose();
  await appendFile(join(journalRoot, 'S.jsonl'), journalLines(300, 400, startAt));
  const { readCommitted: _whole, ...held } = createGuguJournalSource({ harness: 'gugu', providerSessionId: 'S', roots: [journalRoot] });
  const expected = await allPages(await open(root, { store: memoryStore(), journal: held }));
  expect(expected.filter((turn) => turn.id.startsWith('note-'))).toHaveLength(400);
  // The fold reads on from the checkpoint, and a turn it stores after it cannot be read back.
  const reading = await open(root, { store, checkpoint, journal: missing(journalRoot, (id) => id === 'note-340' ? 'null' : null).source });
  await allPages(reading);
  expect(await reading.archive!()).toBeNull();
  reading.dispose();
  expect(await allPages(await open(root, { store, checkpoint, journal: healthy() }))).toEqual(expected);
});

// Dot's review of #5519 (P2): a rejected write left its segment held in memory for good, and the segments after it were
// read back whole all the same.
it('a store write rejected once is written again; one that keeps failing ends the store, and the turns held are shown', async () => {
  const { root } = await stage(20);
  const journalRoot = await journalFile(400, (index) => START + 30_000 + index * 2_000);
  const { readCommitted: _whole, ...held } = createGuguJournalSource({ harness: 'gugu', providerSessionId: 'S', roots: [journalRoot] });
  const expected = await allPages(await open(root, { store: memoryStore(), journal: held }));
  const writing = (timeline: SessionTimeline) => (timeline as unknown as { feed: { writing: Map<number, unknown> } }).feed.writing.size;

  const store = memoryStore();
  let rejected = 0;
  const flaky: TimelineTurnStore = { ...store, async append(generation, segment, data) {
    if (segment === 2 && rejected++ === 0) throw new Error('disk full');
    await store.append(generation, segment, data);
  } };
  const once = await open(root, { store: flaky, journal: missing(journalRoot, () => null).source });
  expect(await allPages(once)).toEqual(expected);
  const checkpoint = await once.archive!();
  expect(checkpoint).not.toBeNull();
  expect(writing(once)).toBe(0);
  expect(await allPages(await open(root, { store, checkpoint, journal: missing(journalRoot, () => null).source }))).toEqual(expected);

  const errors: unknown[] = [];
  const dead: TimelineTurnStore = { ...memoryStore(), async append() { throw new Error('disk gone'); } };
  const source = () => createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] });
  const failing = await createSessionTimeline(source(), {
    sessionId: 'long', newEpoch: () => 'e', turnStore: dead, journal: missing(journalRoot, () => null).source, onError: (error) => errors.push(error),
    reopen: () => ({ source: source(), journal: missing(journalRoot, () => null).source }),
  });
  disposers.push(() => failing.dispose());
  await failing.catchUp();
  // What went to the store is let go (`lostCount`); the turns after it are held, and readers are told the rest is missing.
  const fold = (failing as unknown as { feed: { storeFailed: boolean; lostCount: number } }).feed;
  await expect.poll(() => fold.storeFailed).toBe(true);
  expect(await failing.archive!()).toBeNull();
  expect(errors.some((error) => String(error).includes('disk gone'))).toBe(true);
  expect(writing(failing)).toBe(0);
  expect(fold.lostCount).toBeGreaterThan(0);
  expect(await allPages(failing)).toEqual(expected.slice(fold.lostCount));
  expect(await failing.getSnapshot({ limit: 5000 })).toMatchObject({ hasOlder: false, olderLost: true });
});

// 12-17 mac1: a 0.96 GB codex record ran out of memory in its first read. Its settled turns left memory only as whole
// segments (`TIMELINE_SEGMENT_TURNS`), so up to 63 long turns stayed held at once. They leave once what they were read
// from passes a few MB, whole segment or not.
it('while the record is first read, long settled turns leave memory by the size read, not only as whole segments', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stored-turns-'));
  disposers.push(() => rm(root, { recursive: true, force: true }));
  const dayDir = join(root, '2026', '06', '18');
  await mkdir(dayDir, { recursive: true });
  await writeFile(join(dayDir, `rollout-2026-06-18T07-00-00-${THREAD_ID}.jsonl`), turnLines(0, 40, 1 << 20));
  const drain = (TurnFold.prototype as unknown as { drain(): void }).drain;
  let most = 0;
  (TurnFold.prototype as unknown as { drain(): void }).drain = function (this: TurnFold) {
    drain.call(this);
    if ((this as unknown as { reading: boolean }).reading) most = Math.max(most, this.tail().length);
  };
  disposers.push(() => { (TurnFold.prototype as unknown as { drain(): void }).drain = drain; });
  const timeline = await open(root, { store: memoryStore() });
  const turns = await allPages(timeline);
  expect(turns.map(({ id }) => id)).toHaveLength(40);
  // 40 turns of 1 MB each, fewer than a segment: before, all 40 were held until the read ended.
  expect(most).toBeGreaterThan(0);
  expect(most).toBeLessThanOrEqual(8);
});

// A turn is held until its segment is on disk, and a record is read several times faster than that: unpaced, the first
// read of a 2.8 GB record held 2.7 GB of it. A live read of what was appended, to the record or the journal, is paced alike.
it.each(['first read of the record', 'live read of the record', 'live read of the journal'])('reads on only as its turns are written: a %s waits for a slow store', async (which) => {
  const { root, file } = await stage(1);
  const journalRoot = await journalFile(1, (index) => START + (index + 1) * 60_000);
  const store = memoryStore();
  let release = () => {};
  let gate = Promise.resolve();
  const slow: TimelineTurnStore = { ...store, async append(generation, segment, data) { await gate; await store.append(generation, segment, data); } };
  const source = () => createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] });
  const journal = () => which.endsWith('journal') ? createGuguJournalSource({ harness: 'gugu', providerSessionId: 'S', roots: [journalRoot] }) : null;
  const own = journal();
  const fold = new TurnFold(source(), { sessionId: 'long', turnStore: slow, ...(own ? { journal: own } : {}), reopen: () => ({ source: source(), journal: journal() }) });
  disposers.push(() => fold.dispose());
  // Let go first, also when an expectation failed: the fold's dispose waits for its writes.
  disposers.push(() => release());
  const live = which.startsWith('live');
  if (live) await fold.begin();
  gate = new Promise((resolve) => { release = resolve; });
  // About 160 MB: 160 turns of 1 MB in the record, or 8000 of 20 KB in the journal.
  const count = own ? 8000 : 160;
  if (own) await appendFile(join(journalRoot, 'S.jsonl'), journalLines(1, count, (index) => START + (index + 1) * 60_000));
  else await appendFile(file, turnLines(1, 161, 1 << 20));
  const reading = live ? fold.catchUp() : fold.begin();
  let read = -1;
  await expect.poll(() => { const still = fold.readChars === read && read > 1 << 20; read = fold.readChars; return still; }, { interval: 200, timeout: 20_000 }).toBe(true);
  expect(read).toBeLessThan(96 << 20);
  release();
  await reading;
  expect(fold.readChars).toBeGreaterThan(150 << 20);
  const turns: TranscriptTurn[] = [];
  for await (const page of fold.pages()) turns.push(...page);
  expect(turns.map(({ seq }) => seq)).toEqual(Array.from({ length: count + 1 }, (_, seq) => seq));
}, 60_000);

// A store that keeps failing must not leave the whole session in memory either: past `FAILED_STORE_TURNS` settled turns
// the oldest are let go unwritten, and a reader reaching back is told that older turns are missing (`olderLost`).
it('with the store failed, memory keeps the newest turns only, and a reader is told the older ones are missing', async () => {
  // About 5 MB: the record is read in 1 MB segments, and one read after the store failed ends inside a turn.
  const { root } = await stage(5000);
  const expected = await allPages(await open(root, {}));
  expect(expected).toHaveLength(5000);
  const source = () => createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] });
  // What memory holds after every drain (each batch a source sends), the first read included.
  const drain = (TurnFold.prototype as unknown as { drain(): void }).drain;
  let most = 0;
  (TurnFold.prototype as unknown as { drain(): void }).drain = function (this: TurnFold) {
    drain.call(this);
    if ((this as unknown as { storeFailed: boolean }).storeFailed) most = Math.max(most, this.tail().length);
  };
  disposers.push(() => { (TurnFold.prototype as unknown as { drain(): void }).drain = drain; });
  const timeline = await createSessionTimeline(source(), {
    sessionId: 'long', newEpoch: () => 'e', turnStore: { ...memoryStore(), async append() { throw new Error('disk gone'); } },
    onError: () => {}, reopen: () => ({ source: source(), journal: null }),
  });
  disposers.push(() => timeline.dispose());
  const fold = (timeline as unknown as { feed: { storeFailed: boolean; lostCount: number; tail(): readonly TranscriptTurn[] } }).feed;
  await expect.poll(() => fold.storeFailed).toBe(true);
  await timeline.catchUp();
  // Every turn has settled (the record's last ended): memory holds exactly `FAILED_STORE_TURNS` of them. While the record
  // was read, never more than those and the record's turn in progress.
  expect(fold.tail()).toHaveLength(512);
  // Once a segment ends inside a turn, the batches after it end inside turns too: the drains after them see the turn in
  // progress, held beside them.
  expect(most).toBe(512 + 1);
  expect(fold.lostCount).toBe(5000 - 512);

  // The newest page says more is above; reaching back as far as memory goes says the rest is missing, not absent.
  const snapshot = await timeline.getSnapshot();
  expect(snapshot).toMatchObject({ hasOlder: true });
  expect(snapshot.olderLost).toBeUndefined();
  const held = await scrolledBack(timeline, 100);
  expect(held).toEqual(expected.slice(fold.lostCount));
  const top = await timeline.getOlder({ beforeTurnId: held[0]!.id });
  expect(top).toEqual({ epoch: 'e', turns: [], hasOlder: false, olderLost: true });
  expect(await timeline.getSnapshot({ limit: 5000 })).toMatchObject({ hasOlder: false, olderLost: true });
  expect(await allPages(timeline)).toEqual(expected.slice(fold.lostCount));
});

// Dot's review of #5519 (P2, second round): a read waiting on segments queued for the store when it failed rejected
// (`SegmentDropped`, or ENOENT from the store). It ends as any read past them does: the turns held, and `olderLost`.
it('a read waiting on queued segments when the store fails ends with the turns held and the rest reported missing', async () => {
  const { root, file } = await stage(100);
  const store = memoryStore();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let failing = false;
  const flaky: TimelineTurnStore = { ...store, async append(generation, segment, data) {
    if (!failing) return store.append(generation, segment, data);
    await gate;
    throw new Error('disk gone');
  } };
  const source = () => createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] });
  const timeline = await createSessionTimeline(source(), {
    sessionId: 'long', newEpoch: () => 'e', turnStore: flaky, onError: () => {}, reopen: () => ({ source: source(), journal: null }),
  });
  disposers.push(() => timeline.dispose());
  await allPages(timeline);
  failing = true;
  await appendFile(file, turnLines(100, 300));
  await timeline.catchUp();
  const fold = (timeline as unknown as { feed: { storeFailed: boolean; lostCount: number; writing: Map<number, unknown> } }).feed;
  expect(fold.writing.size).toBeGreaterThan(1);
  // Read the queued segments, then let the store fail under the read.
  const reading = timeline.getSnapshot({ limit: 1000 });
  const paging = allPages(timeline);
  release();
  const snapshot = await reading;
  await expect(paging).resolves.toBeDefined();
  expect(fold.storeFailed).toBe(true);
  const expected = await allPages(await open(root, {}));
  // Every turn the read returns is the timeline's own, in place; what it could not return it says is missing.
  const shown = snapshot.turns.map((turn) => turn.id);
  expect(expected.map((turn) => turn.id).filter((id) => shown.includes(id))).toEqual(shown);
  const again = await timeline.getSnapshot({ limit: 1000 });
  expect(again).toMatchObject({ hasOlder: false, olderLost: true });
  expect(again.turns).toEqual(expected.slice(fold.lostCount));
});

// Dot's review of #5519 (P2, third round): the actions the fold times (what the session did lately) grew with the
// session: they were pruned only as a checkpoint was taken, which a failed store never takes, and the ids already timed
// were never pruned at all. Store healthy or failed, they stay bounded after every batch, and show what a whole read shows.
for (const how of ['healthy', 'failed'] as const) {
  it(`times the session's actions in bounded state, with the store ${how}`, async () => {
    const { root } = await stage(2000);
    // The newest turns' actions are within the window a snapshot shows.
    const now = () => START + 2000 * 60_000;
    const whole = await createSessionTimeline(createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] }), {
      sessionId: 'long', newEpoch: () => 'e', now,
    });
    disposers.push(() => whole.dispose());
    const shown = await whole.getSnapshot();
    expect(shown.recentActions!.length).toBeGreaterThan(0);

    type ActionState = { recent: Map<string, unknown>; recentSeen: Set<string>; agentSeen: Set<string> };
    const drain = (TurnFold.prototype as unknown as { drain(): void }).drain;
    let most = { recent: 0, seen: 0 };
    (TurnFold.prototype as unknown as { drain(): void }).drain = function (this: TurnFold) {
      drain.call(this);
      const state = this as unknown as ActionState;
      most = {
        recent: Math.max(most.recent, this.recentActions().length),
        seen: Math.max(most.seen, state.recentSeen.size + (state.agentSeen?.size ?? 0)),
      };
    };
    disposers.push(() => { (TurnFold.prototype as unknown as { drain(): void }).drain = drain; });
    const source = () => createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] });
    const store = how === 'healthy' ? memoryStore() : { ...memoryStore(), async append() { throw new Error('disk gone'); } };
    const timeline = await createSessionTimeline(source(), {
      sessionId: 'long', newEpoch: () => 'e', now, turnStore: store, onError: () => {}, reopen: () => ({ source: source(), journal: null }),
    });
    disposers.push(() => timeline.dispose());
    await timeline.catchUp();
    // One action a turn: at most the newest a snapshot shows timed, and ids remembered only for the turn still open.
    expect(most.recent).toBeLessThanOrEqual(RECENT_ACTION_MAX_ENTRIES);
    expect(most.seen).toBeLessThanOrEqual(1);
    const snapshot = await timeline.getSnapshot();
    expect({ recentActions: snapshot.recentActions, lastActionAt: snapshot.lastActionAt })
      .toEqual({ recentActions: shown.recentActions, lastActionAt: shown.lastActionAt });
  });
}

it('rereads the journal prefix when a first-pass record rewind discards the generation it went into', async () => {
  const { root, file } = await stage(90);
  const at = (i: number) => START + i * 60_000 + 30_000;
  const journalRoot = await journalFile(90, at);
  const source = () => createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] });
  const notes = () => createGuguJournalSource({ harness: 'gugu', providerSessionId: 'S', roots: [journalRoot] });
  const store = memoryStore();
  const read = (checkpoint?: FoldCheckpoint) => createSessionTimeline(source(), {
    sessionId: 'long', turnStore: store, journal: notes(), checkpoint,
    reopen: () => ({ source: source(), journal: notes() }),
  });
  const first = await read();
  const checkpoint = (await first.archive!())!;
  first.dispose();
  expect(checkpoint.stored.count).toBeGreaterThan(64);
  await appendFile(join(journalRoot, 'S.jsonl'), journalLines(90, 91, at));
  // Shortening the record invalidates its resume after the journal has already read only the last line.
  await writeFile(file, turnLines(0, 4));
  const restarted = await read(checkpoint);
  disposers.push(() => restarted.dispose());
  const turns = await allPages(restarted);
  const expected = await allPages(await open(root, { journal: notes() }));
  expect(turns).toEqual(expected);
  expect(turns.filter(t => t.id.startsWith('note-'))).toHaveLength(91);
});

// 12-16: every fold kept open held its tail's journal turns read back with their pictures (a 70 MB line held per fold),
// and seven or eight open folds ran the fold thread out of heap.
it('a journal turn of the tail is held without its pictures, read or written while open, its pictures read from the journal where they are, checkpointed or not', async () => {
  const { root } = await stage(2);
  const journalRoot = await mkdtemp(join(tmpdir(), 'tail-pictures-'));
  disposers.push(() => rm(journalRoot, { recursive: true, force: true }));
  const data = Buffer.alloc(300_000, 7).toString('base64');
  const startedAt = START + 5 * 60_000;
  const item = { kind: 'mcp-tool-call', id: 'shot:tool:0', seq: 1, toolCallId: 'call-shot', title: 'screenshot', tool: 'screenshot', status: 'completed',
    images: [{ mimeType: 'image/png', data }] };
  await writeFile(join(journalRoot, 'S.jsonl'), JSON.stringify({ id: 'shot', at: startedAt, turn: { id: 'shot', seq: 0, initiator: 'agent', startedAt,
    endedAt: startedAt + 1000, outcome: { kind: 'done' }, items: [{ kind: 'message', id: 'shot:message:ask', seq: 0, role: 'user', text: 'look' }, item] } }) + '\n');
  const store = memoryStore();
  const opened = async (checkpoint?: FoldCheckpoint) => {
    const record = () => createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] });
    const journal = () => createGuguJournalSource({ harness: 'gugu', providerSessionId: 'S', roots: [journalRoot] });
    const timeline = await createSessionTimeline(record(), { sessionId: 'pictures', newEpoch: () => 'e', turnStore: store, readRecordImage,
      reopen: () => ({ source: record(), journal: journal() }), journal: journal(), ...(checkpoint ? { checkpoint } : {}) });
    disposers.push(() => timeline.dispose());
    return timeline;
  };
  const held = (timeline: SessionTimeline) => JSON.stringify((timeline as unknown as { feed: { journal: unknown[] } }).feed.journal);

  const first = await opened();
  expect(held(first)).not.toContain(data);
  const shown = (await first.getSnapshot()).turns.find((turn) => turn.id === 'shot')!.items.find((one) => one.id === item.id);
  expect(shown).toMatchObject({ imageRefs: [{ mimeType: 'image/png', chars: data.length }] });
  expect(await first.readToolImage!(item.id, 0)).toEqual({ mimeType: 'image/png', data });
  // A turn written while the fold is open is held the same way.
  const later = Buffer.alloc(300_000, 9).toString('base64');
  const laterAt = startedAt + 60_000;
  await appendFile(join(journalRoot, 'S.jsonl'), JSON.stringify({ id: 'later', at: laterAt, turn: { id: 'later', seq: 0, initiator: 'agent',
    startedAt: laterAt, endedAt: laterAt + 1000, outcome: { kind: 'done' }, items: [{ ...item, id: 'later:tool:0', toolCallId: 'call-later',
      images: [{ mimeType: 'image/png', data: later }] }] } }) + '\n');
  await first.catchUp();
  expect((await first.getSnapshot()).turns.map((turn) => turn.id)).toContain('later');
  expect(held(first)).not.toContain(later);
  expect(await first.readToolImage!('later:tool:0', 0)).toEqual({ mimeType: 'image/png', data: later });
  const checkpoint = (await first.archive!())!;
  expect(JSON.stringify(checkpoint)).not.toContain(data);
  expect(JSON.stringify(checkpoint)).not.toContain(later);
  first.dispose();

  const again = await opened(checkpoint);
  expect(held(again)).not.toContain(data);
  expect(await again.readToolImage!(item.id, 0)).toEqual({ mimeType: 'image/png', data });
  expect(await again.readToolImage!('later:tool:0', 0)).toEqual({ mimeType: 'image/png', data: later });
});

/**
 * A session of a journal holding one picture and a record, read from files that a test may replace or move: two turns
 * settled (stored), or one just begun after the journal turn, which it has not gone past (nothing stored).
 */
async function picturedSession(record: 'settled' | 'running' = 'settled') {
  const { root, file } = await stage(2);
  const lines = record === 'settled' ? turnLines(0, 2) : turnLines(9, 10).split('\n').slice(0, 1).join('\n') + '\n';
  await writeFile(file, lines);
  const journalRoot = await mkdtemp(join(tmpdir(), 'journal-pictures-'));
  disposers.push(() => rm(journalRoot, { recursive: true, force: true }));
  const data = Buffer.alloc(200_000, 5).toString('base64');
  const startedAt = START + 5 * 60_000;
  const itemId = 'shot:tool:0';
  await writeFile(join(journalRoot, 'S.jsonl'), JSON.stringify({ id: 'shot', at: startedAt, turn: { id: 'shot', seq: 0, initiator: 'agent', startedAt,
    endedAt: startedAt + 1000, outcome: { kind: 'done' }, items: [{ kind: 'mcp-tool-call', id: itemId, seq: 0, toolCallId: 'call-shot', title: 'screenshot',
      tool: 'screenshot', status: 'completed', images: [{ mimeType: 'image/png', data }] }] } }) + '\n');
  const store = memoryStore();
  const opened = async (journalAt: string, checkpoint?: FoldCheckpoint) => {
    const record = () => createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] });
    const journal = () => createGuguJournalSource({ harness: 'gugu', providerSessionId: 'S', roots: [journalAt] });
    const timeline = await createSessionTimeline(record(), { sessionId: 'pictures', newEpoch: () => 'e', turnStore: store, readRecordImage,
      reopen: () => ({ source: record(), journal: journal() }), journal: journal(), ...(checkpoint ? { checkpoint } : {}) });
    disposers.push(() => timeline.dispose());
    return timeline;
  };
  /** The record written again as a new file over the old one: the record alone is read again. */
  const replaceRecord = async () => {
    await writeFile(`${file}.next`, lines);
    await rename(`${file}.next`, file);
  };
  /** Read to now, and read again as far if the record was replaced. */
  const settled = async (timeline: SessionTimeline) => {
    await timeline.catchUp();
    const feed = (timeline as unknown as { feed: { restarting: Promise<void> | null; reading: boolean; stored: { count: number } } }).feed;
    // A record replaced with none stored is read again beside the journal (`reset`), turns stored fold both again.
    while (feed.restarting || feed.reading) await (feed.restarting ?? new Promise((resolve) => setTimeout(resolve, 5)));
    return feed.stored.count;
  };
  return { journalRoot, data, itemId, opened, replaceRecord, settled };
}

// Review of #5811: the record read again dropped the journal's picture places with the record's.
it.each(['settled', 'running'] as const)('a journal picture is read from the journal after the record (%s) alone is read again, while open or between a checkpoint and a reopen', async (record) => {
  const session = await picturedSession(record);
  const picture = { mimeType: 'image/png', data: session.data };
  const open = await session.opened(session.journalRoot);
  await session.replaceRecord();
  expect(await session.settled(open)).toBe(record === 'settled' ? 2 : 0);
  expect(await open.readToolImage!(session.itemId, 0)).toEqual(picture);
  const checkpoint = (await open.archive!())!;
  open.dispose();
  expect(await (await session.opened(session.journalRoot, checkpoint)).readToolImage!(session.itemId, 0)).toEqual(picture);

  await session.replaceRecord();
  const reopened = await session.opened(session.journalRoot, checkpoint);
  expect(await reopened.readToolImage!(session.itemId, 0)).toEqual(picture);
  expect(await (await session.opened(session.journalRoot, (await reopened.archive!())!)).readToolImage!(session.itemId, 0)).toEqual(picture);
});

// Review of #5811: a checkpoint named the journal file its pictures were in, and the journal resumed from another place.
it('a journal picture is read from the journal where it is now, moved since the checkpoint', async () => {
  const session = await picturedSession();
  const first = await session.opened(session.journalRoot);
  const checkpoint = (await first.archive!())!;
  first.dispose();
  const movedRoot = await mkdtemp(join(tmpdir(), 'journal-moved-'));
  disposers.push(() => rm(movedRoot, { recursive: true, force: true }));
  await rename(join(session.journalRoot, 'S.jsonl'), join(movedRoot, 'S.jsonl'));
  const moved = await session.opened(movedRoot, checkpoint);
  expect(await moved.readToolImage!(session.itemId, 0)).toEqual({ mimeType: 'image/png', data: session.data });
});

// Open, a page and a new message read what they return, whatever the session's length (deliverable of @@@turn-directory).
it('opens, pages and takes a new message with the same store reads at 200 turns as at 3,000', async () => {
  const shapes: unknown[] = [];
  for (const turns of [200, 3000]) {
    const { root, file } = await stage(turns);
    const store = memoryStore();
    const checkpoint = await fold(root, store, null);
    store.reads.length = 0;
    const timeline = await open(root, { store, checkpoint });
    const shape = () => { const out = store.reads.map(({ what, seqs }) => [what, seqs.length]); store.reads.length = 0; return out; };
    const newest = await timeline.getSnapshot({ limit: 20 });
    expect(newest.turns).toHaveLength(20);
    const opened = shape();
    const page = await timeline.getOlder({ beforeTurnId: newest.turns[0]!.id, limit: 20 });
    expect(page.turns).toHaveLength(20);
    const paged = shape();
    await appendFile(file, turnLines(turns, turns + 1));
    await timeline.catchUp();
    expect((await timeline.getSnapshot({ limit: 1 })).turns[0]!.items.some(item => item.kind === 'message' && item.text === `question ${turns}`)).toBe(true);
    shapes.push({ opened, paged, message: shape(), read: [...opened, ...paged].reduce((sum, [, count]) => sum + (count as number), 0) <= 64 });
  }
  expect(shapes[1]).toEqual(shapes[0]);
  expect(shapes[0]).toMatchObject({ read: true });
}, 60_000);
