import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';

import type { TranscriptTurn } from '../acp/models/turns/turn';
import type { SessionRecordSource, SessionTimeline, TimelineArchive, TimelineSegment, TimelineTurnStore } from './index';
import { createSessionTimeline } from './index';
import { createCodexJsonlSource } from './sources/codex-jsonl';

// @@@resident-turns: a long record's settled turns leave memory for the turn store, and every reader still sees the
// timeline a whole read in memory shows: the same turns, ids and seqs, however often it was archived and restored.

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

async function open(root: string, options: { store?: TimelineTurnStore; archive?: TimelineArchive | null; journal?: SessionRecordSource }) {
  const timeline = await createSessionTimeline(createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] }), {
    sessionId: 'long', newEpoch: () => 'e',
    ...(options.store ? { turnStore: options.store } : {}),
    ...(options.archive ? { archive: options.archive } : {}),
    ...(options.journal ? { journal: options.journal } : {}),
  });
  disposers.push(() => timeline.dispose());
  return timeline;
}

/** As the fold thread does: read on from the archive, hand over the next one, stop. */
async function fold(root: string, store: TimelineTurnStore, archive: TimelineArchive | null): Promise<TimelineArchive> {
  const timeline = await open(root, { store, archive });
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

it('reads a long record in segments across archive round trips as one whole read in memory shows it', async () => {
  const { root, file } = await stage(100);
  const store = memoryStore();
  const first = await fold(root, store, null);
  await appendFile(file, turnLines(100, 230));
  const second = await fold(root, store, first);
  expect(second.stored.generation).toBe(first.stored.generation);
  await appendFile(file, turnLines(230, 300));
  const third = await fold(root, store, second);
  // The archive holds the resident turns only; the rest are whole segments in the store.
  expect(third.stored.count).toBeGreaterThanOrEqual(192);
  expect(third.stored.count % 64).toBe(0);
  expect(third.parser.transcript.committed.length).toBeLessThan(64 * 2);

  const notes = [START - 30_000, START + 10 * 60_000 + 30_000, START + 150 * 60_000 + 30_000, START + 299 * 60_000 + 30_000];
  const whole = await open(root, { journal: journal(notes) });
  const stored = await open(root, { store, archive: third, journal: journal(notes) });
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
  expect(expected.map((turn) => turn.seq)).toEqual(expected.map((_, index) => index));
  expect(await allPages(stored)).toEqual(expected);
  expect(await scrolledBack(stored, 20)).toEqual(expected);
});

it('drains as it reads: a record read cold with a store holds the same turns', async () => {
  const { root } = await stage(300);
  const store = memoryStore();
  const whole = await open(root, {});
  const stored = await open(root, { store });
  const archive = await stored.archive!();
  expect(archive!.stored.count).toBeGreaterThan(0);
  expect(store.segments.size).toBe(archive!.stored.count / 64);
  expect(await allPages(stored)).toEqual(whole.getSnapshot({ limit: Number.MAX_SAFE_INTEGER }).turns);
});

it('remembers an echo in the next native segment in either read order and after a reopen', async () => {
  const { root } = await stage(300);
  const store = memoryStore();
  const archive = await fold(root, store, null);
  const whole = await open(root, {});
  const expected = whole.getSnapshot({ limit: 500 }).turns;
  const echoed = expected[64]!.items.find(item => item.kind === 'message' && item.role === 'user')!;
  const failed = [{ place: null, insert: { id: echoed.id, text: 'not the same words', sentAt: START + 63 * 60_000 + 30_000, undelivered: true as const } }];
  for (const reverse of [false, true]) {
    const stored = await open(root, { store, archive });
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
  expect(copies(await allPages(timeline))).toEqual(['pending:failed-next-page:turn']);
  write();
  expect(copies(await allPages(timeline))).toEqual(['held']);
});

it('retires a visible placeholder as an older segment first supplies its message', async () => {
  const { root } = await stage(300);
  const store = memoryStore();
  const archive = await fold(root, store, null);
  const whole = await open(root, {});
  const history = whole.getSnapshot({ limit: 500 }).turns;
  const id = history[5]!.items.find(item => item.kind === 'message' && item.role === 'user')!.id;
  const timeline = await open(root, { store, archive });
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
