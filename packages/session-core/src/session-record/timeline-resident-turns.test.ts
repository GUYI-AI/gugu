import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';

import type { TranscriptTurn } from '../acp/models/turns/turn';
import type { FoldCheckpoint, SessionRecordSource, SessionTimeline, TimelineSegment, TimelineTurnStore } from './index';
import { createSessionTimeline } from './index';
import { createCodexJsonlSource } from './sources/codex-jsonl';
import { createGuguJournalSource } from './sources/gugu-journal';

// @@@resident-turns: a long record's settled turns leave memory for the turn store, and every reader still sees the
// timeline a whole read in memory shows: the same turns, ids and seqs, however often it was checkpointed and read on.

const THREAD_ID = '019ed98a-a0ce-7f63-a9aa-04e0760a80c2';
const START = Date.UTC(2026, 5, 18, 7, 0, 0);
const disposers: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (disposers.length > 0) await disposers.pop()?.();
});

/** Codex rollout lines for turns `from`…`to`, a minute apart, each a prompt, a command and a reply. */
function turnLines(from: number, to: number): string {
  const lines: string[] = [];
  for (let turn = from; turn < to; turn += 1) {
    const at = (second: number) => new Date(START + turn * 60_000 + second * 1000).toISOString();
    const line = (second: number, type: string, payload: object) => JSON.stringify({ type, timestamp: at(second), payload });
    lines.push(
      line(0, 'event_msg', { type: 'task_started' }),
      line(1, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: `question ${turn}` }] }),
      line(2, 'response_item', { type: 'function_call', name: 'exec_command', call_id: `call-${turn}`, arguments: JSON.stringify({ cmd: `step ${turn}` }) }),
      line(3, 'response_item', { type: 'function_call_output', call_id: `call-${turn}`, output: `output ${turn}` }),
      line(4, 'response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `answer ${turn}` }] }),
      line(5, 'event_msg', { type: 'task_complete' }),
    );
  }
  return lines.join('\n') + '\n';
}

async function stage(turns: number): Promise<{ root: string; file: string }> {
  const root = await mkdtemp(join(tmpdir(), 'resident-turns-'));
  disposers.push(() => rm(root, { recursive: true, force: true }));
  const dayDir = join(root, '2026', '06', '18');
  await mkdir(dayDir, { recursive: true });
  const file = join(dayDir, `rollout-2026-06-18T07-00-00-${THREAD_ID}.jsonl`);
  await writeFile(file, turnLines(0, turns));
  return { root, file };
}

function memoryStore(): TimelineTurnStore & { segments: Map<string, string> } {
  const segments = new Map<string, string>();
  return {
    segments,
    async write(generation, segment, data) { segments.set(`${generation}/${segment}`, JSON.stringify(data)); },
    async read(generation, segment) {
      const data = segments.get(`${generation}/${segment}`);
      if (data === undefined) throw new Error(`no segment ${generation}/${segment}`);
      return JSON.parse(data) as TimelineSegment;
    },
  };
}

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

/** As the fold thread does: read on from the checkpoint, hand over the next one, stop. */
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
  const snapshot = timeline.getSnapshot();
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
  // The checkpoint holds the resident turns only; the rest are whole segments in the store.
  expect(third.stored.count).toBeGreaterThanOrEqual(192);
  expect(third.stored.count % 64).toBe(0);
  expect(third.parser.transcript.committed.length).toBeLessThan(64 * 2);

  const notes = [START - 30_000, START + 10 * 60_000 + 30_000, START + 150 * 60_000 + 30_000, START + 299 * 60_000 + 30_000];
  const whole = await open(root, { journal: journal(notes) });
  const stored = await open(root, { store, checkpoint: third, journal: journal(notes) });
  const expected = whole.getSnapshot({ limit: Number.MAX_SAFE_INTEGER }).turns;
  expect(expected).toHaveLength(304);

  const { cursor: _a, ...wholeSnapshot } = whole.getSnapshot();
  const { cursor: _b, ...storedSnapshot } = stored.getSnapshot();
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
  const failed = [10, 299].map((after) => ({ place: null, insert: { id: `failed-${after}`, text: 'not sent', sentAt: START + after * 60_000 + 30_000, undelivered: true as const } }));
  const whole = await open(root, {});
  const stored = await open(root, { store: memoryStore() });
  whole.syncInserts(failed);
  stored.syncInserts(failed);
  const expected = whole.getSnapshot({ limit: Number.MAX_SAFE_INTEGER }).turns;
  expect(expected.flatMap((turn, index) => (turn.id.startsWith('pending:') ? [[index, turn.id]] : []))).toEqual([[11, 'pending:failed-10:turn'], [301, 'pending:failed-299:turn']]);
  // Each stands between two places (the last after them all): every other turn keeps its place.
  expect(expected.filter((turn) => !turn.id.startsWith('pending:')).map((turn) => turn.seq)).toEqual(Array.from({ length: 300 }, (_, index) => index));
  expect(expected.map((turn) => turn.seq)).toEqual([...expected.map((turn) => turn.seq)].sort((a, b) => a - b));
  expect(await allPages(stored)).toEqual(expected);
  expect(await scrolledBack(stored, 20)).toEqual(expected);
});

it('drains as it reads: a record read cold with a store holds the same turns', async () => {
  const { root } = await stage(300);
  const store = memoryStore();
  const whole = await open(root, {});
  const stored = await open(root, { store });
  const checkpoint = await stored.archive!();
  expect(checkpoint!.stored.count).toBeGreaterThan(0);
  expect(store.segments.size).toBe(checkpoint!.stored.count / 64);
  expect(await allPages(stored)).toEqual(whole.getSnapshot({ limit: Number.MAX_SAFE_INTEGER }).turns);
});

it('remembers an echo in the next native segment in either read order and after a reopen', async () => {
  const { root } = await stage(300);
  const store = memoryStore();
  const checkpoint = await fold(root, store, null);
  const whole = await open(root, {});
  const expected = whole.getSnapshot({ limit: 500 }).turns;
  const echoed = expected[64]!.items.find(item => item.kind === 'message' && item.role === 'user')!;
  const failed = [{ place: null, insert: { id: echoed.id, text: 'not the same words', sentAt: START + 63 * 60_000 + 30_000, undelivered: true as const } }];
  for (const reverse of [false, true]) {
    const stored = await open(root, { store, checkpoint });
    stored.syncInserts(failed);
    const read = reverse ? (tl: SessionTimeline) => scrolledBack(tl, 20) : allPages;
    expect((await read(stored)).map(row => row.id)).toEqual(expected.map(row => row.id));
    expect((await read(stored)).map(row => row.id)).toEqual(expected.map(row => row.id));
    stored.dispose();
  }
});

it('a journal echo stands for a pending input across the resident cut and after a reset', async () => {
  const { root } = await stage(300);
  const notes = [START + 271 * 60_000 + 30_000];
  const note = { ...journal(notes) };
  let sink!: Parameters<SessionRecordSource['start']>[0];
  note.start = async events => { sink = events; };
  const timeline = await open(root, { store: memoryStore(), journal: note });
  const input = { id: 'failed-next-page', text: 'sent from another device', sentAt: START + 10 * 60_000 + 30_000, undelivered: true as const };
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

it('retires a visible placeholder as an older segment first supplies its message', async () => {
  const { root } = await stage(300);
  const store = memoryStore();
  const checkpoint = await fold(root, store, null);
  const whole = await open(root, {});
  const history = whole.getSnapshot({ limit: 500 }).turns;
  const id = history[5]!.items.find(item => item.kind === 'message' && item.role === 'user')!.id;
  const timeline = await open(root, { store, checkpoint });
  const inputs = [{ place: null, insert: { id, text: 'delayed', sentAt: START + 291 * 60_000, undelivered: true as const } }];
  timeline.syncInserts(inputs);
  const placeholder = 'pending:' + id + ':turn';
  const visible = () => timeline.getSnapshot().turns.some(row => row.id === placeholder);
  expect(visible()).toBe(true); // No cold scan at open.
  const removed: string[] = [];
  const stop = timeline.subscribe(timeline.getCursor(), change => {
    if (change.ok) removed.push(...change.batch.removedTurnIds);
  });
  // The placeholder is already in the collected tail when the same read reaches its echo.
  const page = await timeline.getOlder({ beforeTurnId: history[299]!.id, until: history[0]!.id });
  expect(page.turns.map(row => row.id)).toEqual(history.slice(0, 299).map(row => row.id));
  expect(removed).toEqual([placeholder]);
  expect(visible()).toBe(false);
  // Neither visiting the resident turns nor evicting an old segment withdraws its evidence.
  await allPages(timeline);
  expect(visible()).toBe(false);
  stop();
});

it('drops native evidence on a new branch, even if the pending id survives', async () => {
  let sink!: Parameters<SessionRecordSource['start']>[0];
  const timeline = await createSessionTimeline({
    locator: { harness: 'codex', providerSessionId: 'record', roots: [] },
    async start(events) { sink = events; }, stop() {},
  }, { sessionId: 'reset' });
  disposers.push(() => timeline.dispose());
  sink.onEntries([{ key: 't', event: { kind: 'message', messageId: 'input', role: 'user', text: 'sent' }, at: START }]);
  const id = timeline.getSnapshot().turns[0]!.items[0]!.id;
  timeline.syncInserts([{ place: null, insert: { id, text: 'sent', sentAt: START, undelivered: true } }]);
  expect(timeline.getSnapshot().turns.map(t => t.id)).not.toContain('pending:' + id + ':turn');
  sink.onReset('source_replaced');
  sink.onEntries([{ key: 'changed', event: { kind: 'message', messageId: 'other', role: 'user', text: 'sent' }, at: START + 1 }]);
  expect(timeline.getSnapshot().turns.map(t => t.id)).toContain('pending:' + id + ':turn');
});

/** Gugu's journal as a file: `count` turns started at `startAt(index)`, each with a tool call carrying 20 KB, as a real one carries output. */
async function journalFile(count: number, startAt: (index: number) => number): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'resident-journal-'));
  disposers.push(() => rm(root, { recursive: true, force: true }));
  const lines = Array.from({ length: count }, (_, index) => {
    const startedAt = startAt(index);
    const id = `note-${index}`;
    return JSON.stringify({ id, at: startedAt, turn: { id, seq: 0, initiator: 'agent', startedAt, endedAt: startedAt + 1000, outcome: { kind: 'done' }, items: [
      { kind: 'message', id: `${id}:message:ask`, seq: 0, role: 'user', text: `ask ${index}` },
      { kind: 'execute-tool-call', id: `${id}:tool:call-${index}`, seq: 1, toolCallId: `note-call-${index}`, title: 'run', status: 'done',
        toolName: 'Bash', rawInput: 'x'.repeat(20_000), command: `step ${index}` },
      { kind: 'message', id: `${id}:message:reply`, seq: 2, role: 'assistant', text: `reply ${index}` },
    ] } });
  });
  await writeFile(join(root, 'S.jsonl'), lines.join('\n') + '\n');
  return root;
}

/**
 * The same record and journal read twice: paged (its lines read back) and held whole (a source that cannot read a line
 * back). Every reader sees the same turns; the paged one keeps whole only its resident journal turns, at most a store's worth.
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
  expect(heldWhole()).toBeGreaterThan(0);
  expect(heldWhole()).toBeLessThan(64 * 2);
  const { cursor: _a, ...wholeSnapshot } = whole.getSnapshot();
  const { cursor: _b, ...storedSnapshot } = stored.getSnapshot();
  expect(storedSnapshot).toEqual(wholeSnapshot);
  expect(await allPages(stored)).toEqual(expected);
  // Scrolled back, a journal turn placed just before a stored record turn is there too.
  expect(await scrolledBack(stored, 20)).toEqual(expected);
  expect(await scrolledBack(whole, 20)).toEqual(expected);
  // Older turns were read back for those reads, and did not stay.
  expect(read.length).toBeGreaterThanOrEqual(count - heldWhole());
  expect(heldWhole()).toBeLessThan(64 * 2);
}

it('pages a long journal: only its resident turns stay whole, and every reader sees what a whole journal shows', async () => {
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
  const slow: TimelineTurnStore = { ...store, async write(generation, segment, data) { writes += 1; await gate; await store.write(generation, segment, data); } };
  const opening = open(root, { store: slow, journal: counted });
  await expect.poll(() => writes).toBe(1);
  await new Promise((resolve) => setTimeout(resolve, 100));
  // Read back whole: the first segment, to be written, and the resident tail (at most 127 turns); the segments queued
  // behind the first one wait as skeletons.
  expect(read.length).toBeLessThanOrEqual(64 + 127);
  release();
  const timeline = await opening;
  const { readCommitted: _whole, ...held } = createGuguJournalSource({ harness: 'gugu', providerSessionId: 'S', roots: [journalRoot] });
  const expected = await allPages(await open(root, { store: memoryStore(), journal: held }));
  expect(expected.filter((turn) => turn.id.startsWith('note-'))).toHaveLength(400);
  expect(await allPages(timeline)).toEqual(expected);
});
