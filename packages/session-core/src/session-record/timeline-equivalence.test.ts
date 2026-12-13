import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';

import type { TranscriptTurn } from '../acp/models/turns/turn';
import type { FoldCheckpoint, SessionRecordSource, SessionTimeline, TimelineSegment, TimelineTurnStore } from './index';
import { createSessionTimeline } from './index';
import { createCodexJsonlSource } from './sources/codex-jsonl';
import { createGuguJournalSource } from './sources/gugu-journal';
import { SessionRecordNotFoundError } from './sources/shared';

// The timeline a session's record and journal fold into, turn for turn as dev (before #5519's rewrite) showed it: every
// scenario's turns were read whole by the dev build and kept here (`timeline-equivalence.golden.json`: their ids, and
// a digest of the turns whole, their places aside). `GUGU_TIMELINE_GOLDEN=write` writes them again, from the build it runs on.

const GOLDEN = join(__dirname, '__fixtures__', 'timeline-equivalence.golden.json');
const writing = process.env.GUGU_TIMELINE_GOLDEN === 'write';
const golden: Record<string, { count: number; turns: string[]; digest: string }> = writing || !existsSync(GOLDEN) ? {} : JSON.parse(readFileSync(GOLDEN, 'utf8'));
const THREAD_ID = '019ed98a-a0ce-7f63-a9aa-04e0760a80c2';
const START = Date.UTC(2026, 5, 18, 7, 0, 0);
const disposers: Array<() => void | Promise<void>> = [];

afterAll(async () => {
  while (disposers.length > 0) await disposers.pop()?.();
  if (writing) writeFileSync(GOLDEN, JSON.stringify(golden, null, 1) + '\n');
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
      line(3, 'response_item', { type: 'function_call_output', call_id: `call-${turn}`, output: `output ${turn} `.repeat(40) }),
      line(4, 'response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `answer ${turn}` }] }),
      line(5, 'event_msg', { type: 'task_complete' }),
    );
  }
  return lines.join('\n') + '\n';
}

async function dir(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  disposers.push(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function record(turns: number): Promise<string> {
  const root = await dir('equivalence-record-');
  const day = join(root, '2026', '06', '18');
  await mkdir(day, { recursive: true });
  await writeFile(join(day, `rollout-2026-06-18T07-00-00-${THREAD_ID}.jsonl`), turnLines(0, turns));
  return root;
}

type Line = { id: string; at: number; turn: TranscriptTurn; recorded?: true };

async function journal(lines: readonly Line[]): Promise<string> {
  const root = await dir('equivalence-journal-');
  await writeFile(join(root, 'S.jsonl'), lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
  return root;
}

/** A turn gugu added (a notice), 20 KB of output in it as a real call carries. */
function note(index: number, startedAt: number): Line {
  const id = `note-${index}`;
  return { id, at: startedAt, turn: { id, seq: 0, initiator: 'agent', startedAt, endedAt: startedAt + 1000, outcome: { kind: 'done', reason: 'end_turn' }, items: [
    { kind: 'message', id: `${id}:message:ask`, seq: 0, role: 'user', text: `ask ${index}` },
    { kind: 'execute-tool-call', id: `${id}:tool:call-${index}`, seq: 1, toolCallId: `note-call-${index}`, title: 'run', status: 'done',
      toolName: 'Bash', rawInput: 'x'.repeat(20_000), command: `step ${index}` },
    { kind: 'message', id: `${id}:message:reply`, seq: 2, role: 'assistant', text: `reply ${index}` },
  ] } as unknown as TranscriptTurn };
}

/**
 * The turn the runtime ran for record turn `turn`, as its host journaled it: the same call (so it covers the record's
 * copy), its output cut short, the reply as streamed. `failed`: it ended in an error the runtime could only name by code.
 */
function ran(turn: number, failed = false): Line {
  const id = `S:turn:${turn}`;
  const startedAt = START + turn * 60_000 + 500;
  return { id: `${id}@${startedAt}`, at: startedAt + 5000, turn: { id, seq: 0, initiator: 'user', startedAt, openedAt: startedAt, endedAt: startedAt + 5000,
    outcome: failed ? { kind: 'error', reason: 'prompt_failed' } : { kind: 'done', reason: 'end_turn' }, items: [
      { kind: 'message', id: `${id}:message:u`, seq: 0, role: 'user', text: `question ${turn}` },
      { kind: 'execute-tool-call', id: `${id}:tool:call-${turn}`, seq: 1, toolCallId: `call-${turn}`, title: `step ${turn}`, status: 'done', command: `step ${turn}` },
      { kind: 'message', id: `${id}:message:a`, seq: 2, role: 'assistant', text: `answer ${turn}` },
    ] } as unknown as TranscriptTurn };
}

function memoryStore(): TimelineTurnStore {
  const segments = new Map<string, string>();
  return {
    async write(generation, segment, data) { segments.set(`${generation}/${segment}`, JSON.stringify(data)); },
    async read(generation, segment) {
      const data = segments.get(`${generation}/${segment}`);
      if (data === undefined) throw new Error(`no segment ${generation}/${segment}`);
      return JSON.parse(data) as TimelineSegment;
    },
  };
}

type Open = { store?: TimelineTurnStore; residentTurns?: number; checkpoint?: FoldCheckpoint | null; journalPrimary?: true; notWritten?: () => boolean };

async function open(records: string, journalRoot: string | null, options: Open = {}): Promise<SessionTimeline> {
  const codex = () => createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [records] });
  // As an agent whose record is a file named for the session (Claude's) says of one not written yet.
  const notWritten = options.notWritten;
  const sources = () => ({ source: notWritten ? lateRecord(codex(), notWritten) : codex(),
    journal: journalRoot ? createGuguJournalSource({ harness: 'gugu', providerSessionId: 'S', roots: [journalRoot] }) : null });
  const { source, journal } = sources();
  const timeline = await createSessionTimeline(source, {
    sessionId: 'S', newEpoch: () => 'e', turnStore: options.store ?? memoryStore(), reopen: sources,
    ...(options.residentTurns ? { residentTurns: options.residentTurns } : {}),
    ...(options.checkpoint ? { checkpoint: options.checkpoint } : {}),
    ...(options.journalPrimary ? { journalPrimary: true } : {}),
    ...(journal ? { journal } : {}),
  });
  disposers.push(() => timeline.dispose());
  return timeline;
}

function lateRecord(source: SessionRecordSource, notWritten: () => boolean): SessionRecordSource {
  return {
    ...source,
    async start(events, resume) {
      if (notWritten()) throw new SessionRecordNotFoundError('not written yet', []);
      await source.start(events, resume);
    },
    recordPath: async () => notWritten() ? null : source.recordPath!(),
  };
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
    turns = [...page.turns, ...turns];
    hasOlder = page.hasOlder;
  }
  return turns;
}

/**
 * A turn's `seq` is its place, and only the order of places is compared: dev left a place unused where a journal turn
 * covered the record's copies, the fold numbers the turns it keeps one after another.
 */
function expectGolden(name: string, turns: readonly TranscriptTurn[]): void {
  expect(turns.every((turn, index) => index === 0 || turn.seq > turns[index - 1]!.seq)).toBe(true);
  const placeless = turns.map(({ seq: _seq, ...turn }) => turn);
  const found = { count: turns.length, turns: turns.map((turn) => turn.id),
    digest: createHash('sha256').update(JSON.stringify(placeless)).digest('hex') };
  if (writing) { golden[name] = found; return; }
  expect(golden[name], `no golden for ${name}`).toBeDefined();
  expect(found.turns).toEqual(golden[name]!.turns);
  expect(found.digest).toBe(golden[name]!.digest);
}

async function expectScenario(name: string, records: number, lines: readonly Line[]): Promise<void> {
  const recordRoot = await record(records);
  const journalRoot = lines.length ? await journal(lines) : null;
  const timeline = await open(recordRoot, journalRoot);
  const turns = await allPages(timeline);
  expectGolden(name, turns);
  if (writing) return;
  // Every reader sees the same: the snapshot is the newest page, and paging back from it reaches every turn.
  expect(timeline.getSnapshot().turns).toEqual(turns.slice(-20));
  expect(await scrolledBack(timeline, 20)).toEqual(turns);
  expect(await scrolledBack(timeline, 70)).toEqual(turns);
  // Folded holding only a first page (Dot's P1: the snapshot is the tail's), settled turns leave as the record is read:
  // the same turns, the same places.
  const store = memoryStore();
  const tight = await open(recordRoot, journalRoot, { store, residentTurns: 20 });
  expect(await allPages(tight)).toEqual(turns);
  expect(await scrolledBack(tight, 20)).toEqual(turns);
  // And reopened from its checkpoint, read on from both cursors.
  const checkpoint = await tight.archive!();
  expect(checkpoint).not.toBeNull();
  if (turns.length >= 20 + 64) expect(checkpoint!.stored.count).toBeGreaterThan(0);
  tight.dispose();
  const reopened = await open(recordRoot, journalRoot, { store, residentTurns: 20, checkpoint });
  expect(await allPages(reopened)).toEqual(turns);
  expect(reopened.getSnapshot().turns).toEqual(turns.slice(-20));
}

// Journal turns among the starts of the first 61 record turns, clear of each record turn's own first seconds.
const among61 = (count: number) => (index: number) => {
  const minute = (index * 61) / count;
  return START + Math.floor(minute) * 60_000 + 10_000 + Math.floor((minute % 1) * 40_000);
};

// Dot's matrix (review of #5519): record turns either side of a segment, journal turns crowded among the first 61.
it.each([63, 64, 65, 128].flatMap((records) => [127, 128, 256].map((count) => [records, count] as const)))(
  'pty: %i record turns, %i notices among the first 61', async (records, count) => {
    const at = among61(count);
    await expectScenario(`pty-${records}-${count}`, records, Array.from({ length: count }, (_, index) => note(index, at(index))));
  });

it('pty: a long record with a few notices, before, among and after its turns', async () => {
  const starts = [START - 30_000, START + 10 * 60_000 + 30_000, START + 150 * 60_000 + 30_000, START + 299 * 60_000 + 30_000];
  await expectScenario('pty-300-notes', 300, starts.map((at, index) => note(index, at)));
});

it('pty: a record alone', async () => {
  await expectScenario('pty-200-alone', 200, []);
});

it('acp: the runtime ran turns 10 on, the record before them is imported, a few failed, notices among them', async () => {
  const lines = [
    ...Array.from({ length: 140 }, (_, index) => ran(index + 10, index % 37 === 5)),
    note(0, START + 20 * 60_000 + 30_000), note(1, START + 149 * 60_000 + 30_000),
  ].sort((a, b) => a.at - b.at);
  await expectScenario('acp-150', 150, lines);
});

it('acp: the journal runs ahead of the record by a few turns', async () => {
  await expectScenario('acp-ahead', 100, Array.from({ length: 106 }, (_, index) => ran(index)));
});

// An ACP session's turns are its journal's: one whose agent has not written its record yet opens from the journal, and
// the record, once written, fills its turns in as if it had been there from the start, stored turns or not.
for (const [name, count, residentTurns] of [['nothing stored', 6, undefined], ['turns stored', 140, 8]] as const) {
  it(`acp: a record written after the session opened is folded in (${name})`, async () => {
    const lines = Array.from({ length: count }, (_, index) => ran(index));
    const journalRoot = await journal(lines);
    const records = await dir('equivalence-late-record-');
    let written = false;
    const timeline = await open(records, journalRoot, { journalPrimary: true, notWritten: () => !written, ...(residentTurns ? { residentTurns } : {}) });
    expect((await allPages(timeline)).map((turn) => turn.items.at(-1))).toEqual(lines.map((line) => line.turn.items.at(-1)));

    const day = join(records, '2026', '06', '18');
    await mkdir(day, { recursive: true });
    await writeFile(join(day, `rollout-2026-06-18T07-00-00-${THREAD_ID}.jsonl`), turnLines(0, count));
    written = true;
    await timeline.catchUp();
    const both = await open(await record(count), journalRoot, { journalPrimary: true, ...(residentTurns ? { residentTurns } : {}) });
    expect(await allPages(timeline)).toEqual(await allPages(both));
  });
}

it('pty: a record not written yet still fails, the journal being no session of its own', async () => {
  const journalRoot = await journal([note(0, START)]);
  await expect(open(await dir('equivalence-no-record-'), journalRoot, { notWritten: () => true })).rejects.toMatchObject({ name: 'SessionRecordNotFoundError' });
});
