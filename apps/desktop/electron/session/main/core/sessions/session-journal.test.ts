import { mkdir, mkdtemp, readFile, readdir, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TerminalState, TranscriptTurn } from '@gugu/session-core/acp';
import { UNRECORDED_PROMPT } from '@gugu/session-core/acp/native-prompt';
import { createSessionRecordSource, createSessionTimeline, emptyRecordSource } from '@gugu/session-core/session-record';

const mocks = vi.hoisted(() => ({ userData: '', receipts: [] as unknown[] }));
vi.mock('electron', () => ({ app: { getPath: () => mocks.userData } }));
vi.mock('@main/db/client', () => ({ db: {} }));
vi.mock('@main/db/schema', () => ({ sessions: {} }));
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('./native-prompt-receipts', () => ({ keepNativePromptReceipts: (sessionId: string, turn: unknown) => mocks.receipts.push({ sessionId, turn }) }));
vi.mock('../session-timeline/locate', () => ({ sessionRecordHarnessForProvider: (provider?: string) => provider === 'codex' ? 'codex' : null }));

const { commitLeftRunningTurns, journalCommittedTurn, journalLocator, journalTurns, keepHistoryAcrossRestart, keepRunningTurn } = await import('./session-journal');

beforeEach(async () => { mocks.userData = await mkdtemp(join(tmpdir(), 'journal-')); mocks.receipts = []; });
afterEach(async () => { await rm(mocks.userData, { recursive: true, force: true }); });

const goalLine = '/goal find ten fun places';
const committed = (meta: Record<string, unknown> | undefined): TranscriptTurn => ({
  id: 'S:turn:7', referenceId: 'source:7', seq: 7, initiator: 'user', startedAt: 1000, endedAt: 5000, outcome: { kind: 'done' },
  items: [
    { kind: 'message', id: 'S:turn:7:message:goal:c1', seq: 0, role: 'user', text: goalLine, ...(meta ? { _meta: meta } : {}) },
    { kind: 'message', id: 'S:turn:7:message:a1', seq: 1, role: 'assistant', text: 'Here are ten places.' },
  ],
} as TranscriptTurn);

// A recorded agent's turn is journaled whole, as its host drew it: the input its agent keeps no record of (Codex records
// a /goal as a thread goal, not a user message), gugu's own notices, the agent's work, in the order they were drawn. So
// it stays as it was once the turn settles, on reload and on restart (the journal is a file the timeline reads like a record).
it('journals a recorded agent\'s turn whole, under its own name', async () => {
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', source: 'live', turn: committed({ [UNRECORDED_PROMPT]: true }) });
  const lines = (await readFile(join(mocks.userData, 'session-journal', 'S.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as { id: string; recorded?: true; turn: TranscriptTurn });
  expect(lines.map((line) => [line.id, line.recorded])).toEqual([['S:turn:7@1000', true]]);
  expect(lines[0]!.turn).toMatchObject({ id: 'S:turn:7', referenceId: 'source:7', startedAt: 1000 });
  expect(lines[0]!.turn.items.map((item) => item.kind === 'message' ? item.text : '')).toEqual([goalLine, 'Here are ten places.']);
});

// A reconnect commits the same turn again; it must still be one line of the journal, not two.
it('writes a turn once when it is committed twice unchanged', async () => {
  const turn = committed(undefined);
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', source: 'live', turn });
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', source: 'live', turn });
  const lines = (await readFile(join(mocks.userData, 'session-journal', 'S.jsonl'), 'utf8')).trim().split('\n');
  expect(lines.map((line) => (JSON.parse(line) as { id: string }).id)).toEqual(['S:turn:7@1000']);
});

// The host died mid-reply (quit, crash, update): the runtime never committed the turn, and an agent that died with it
// wrote nothing past the prompt to its own record. The copy of what had streamed is committed by the next host, as failed:
// its agent's process closed with the host; nobody stopped it.
it('commits a running turn the last host left, as failed with its process closed, once', async () => {
  const running = { ...committed(undefined), outcome: undefined, endedAt: undefined } as TranscriptTurn;
  await keepRunningTurn('S', 'codex', running);
  expect(await commitLeftRunningTurns()).toEqual(['S']);
  // What it sent is kept as for a committed turn: its prompt's receipt and the session context it carried.
  expect(mocks.receipts).toEqual([{ sessionId: 'S', turn: expect.objectContaining({ id: 'S:turn:7', outcome: { kind: 'error', reason: 'process_closed' } }) }]);
  const lines = (await readFile(join(mocks.userData, 'session-journal', 'S.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as { recorded?: true; turn: TranscriptTurn });
  expect(lines).toHaveLength(1);
  expect(lines[0]!.recorded).toBe(true);
  expect(lines[0]!.turn.outcome).toEqual({ kind: 'error', reason: 'process_closed' });
  expect(lines[0]!.turn.items.map((item) => item.kind === 'message' ? item.text : '')).toEqual([goalLine, 'Here are ten places.']);
  expect(await commitLeftRunningTurns()).toEqual([]);
});

it('leaves nothing to commit once the runtime committed the turn itself', async () => {
  await keepRunningTurn('S', 'codex', { ...committed(undefined), outcome: undefined, endedAt: undefined } as TranscriptTurn);
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', source: 'live', turn: committed(undefined) });
  expect(await readdir(runningDir())).toEqual([]);
  expect(await commitLeftRunningTurns()).toEqual([]);
});

const journalFile = () => join(mocks.userData, 'session-journal', 'S.jsonl');
const ids = async () => (await readFile(journalFile(), 'utf8')).trim().split('\n').map((line) => (JSON.parse(line) as { id: string }).id);
const failed = { ...committed(undefined), outcome: { kind: 'error', reason: 'prompt_failed', detail: 'quota exceeded' } } as TranscriptTurn;

// The same turn committed again unchanged, by a reconnect, a revision or a backfill that changed nothing, or once more for every
// delivery that met the same quota error, is the journal's last line of that turn already: nothing is written.
it('writes a failed turn committed again unchanged once, whatever committed it again', async () => {
  for (const source of ['live', 'revision', 'backfill', 'live', 'revision']) {
    await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', source, turn: failed });
  }
  expect(await ids()).toEqual(['S:turn:7@1000']);
  // A real change to it is a line of its own, and the reader takes the last.
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', source: 'revision', turn: { ...failed, endedAt: 6000 } });
  expect(await ids()).toEqual(['S:turn:7@1000', 'S:turn:7@1000']);
  expect((await journalTurns('S')).map((turn) => turn.endedAt)).toEqual([6000]);
});

// A restarted host knows nothing of what the last one wrote: it reads the journal's last lines from the file, an old
// journal with many copies of one turn included, and adds no copy of a turn it commits again unchanged.
it('adds no copy to a journal a previous host wrote, old copies included', async () => {
  const line = `${JSON.stringify({ id: 'S:turn:7@1000', at: 1000, turn: failed, recorded: true })}\n`;
  await mkdir(join(mocks.userData, 'session-journal'), { recursive: true });
  await writeFile(journalFile(), line.repeat(3), 'utf8');
  vi.resetModules();
  const restarted = await import('./session-journal');
  await restarted.journalCommittedTurn({ sessionId: 'S', providerId: 'codex', source: 'live', turn: failed });
  expect(await ids()).toHaveLength(3);
  expect(await restarted.journalTurns('S')).toEqual([failed]);
});

// The record's copy of a recorded turn keeps its own terminals. A terminal the turn started that exits later changes only the terminals: nothing is written.
it('keeps a recorded turn without its terminals, so a terminal exiting later writes nothing', async () => {
  const terminal: TerminalState = { terminalId: 't1', owner: 'agent', canKill: false, command: 'npm run dev', args: [], cwd: '/w', output: 'ready', truncated: false, exitStatus: null };
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', source: 'live', turn: { ...failed, terminals: [terminal] } });
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', source: 'backfill', turn: { ...failed, terminals: [{ ...terminal, output: 'ready\nbye', exitStatus: { exitCode: 0, signal: null } }] } });
  expect(await ids()).toEqual(['S:turn:7@1000']);
  expect((await journalTurns('S'))[0]!.terminals).toBeUndefined();
});

const live = (startedAt: number): TranscriptTurn => ({ ...committed(undefined), startedAt, outcome: undefined, endedAt: undefined });
const runningDir = () => join(mocks.userData, 'session-journal', 'running');

it('does not replace a completed stop with a stale copy after an interrupted cleanup', async () => {
  const stopped = { ...committed(undefined), outcome: { kind: 'cancelled', reason: 'cancelled' } } as TranscriptTurn;
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', source: 'live', turn: stopped });
  // The previous host used a single file named after the session.
  await mkdir(runningDir(), { recursive: true });
  await writeFile(join(runningDir(), 'S.json'), JSON.stringify({ providerId: 'codex', at: 2000, turn: live(1000) }));
  vi.resetModules();
  const fresh = await import('./session-journal');
  expect(await fresh.commitLeftRunningTurns()).toEqual([]);
  expect(await fresh.journalTurns('S')).toEqual([stopped]);
  expect(await readdir(runningDir())).toEqual([]);
  expect(mocks.receipts).toEqual([]);
});

it('leaves the running copy available when a commit cannot be written', async () => {
  await keepRunningTurn('S', 'codex', live(1000));
  await mkdir(journalFile());
  await expect(journalCommittedTurn({ sessionId: 'S', providerId: 'codex', source: 'live', turn: committed(undefined) })).rejects.toThrow();
  await rmdir(journalFile());
  expect(await commitLeftRunningTurns()).toEqual(['S']);
  expect(await journalTurns('S')).toHaveLength(1);
});

it('retires only the copy of the exact committed turn even when the runtime reused a turn id', async () => {
  await keepRunningTurn('S', 'codex', live(1000));
  await keepRunningTurn('S', 'codex', live(6000));
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', source: 'revision', turn: committed(undefined) });
  expect(await readdir(runningDir())).toHaveLength(1);
  expect(await commitLeftRunningTurns()).toEqual(['S']);
  expect((await journalTurns('S')).map(t => [t.startedAt, t.outcome?.kind])).toEqual([[1000, 'done'], [6000, 'error']]);
});

it('keeps the previous single-file format readable when no journal entry exists yet', async () => {
  await mkdir(runningDir(), { recursive: true });
  await writeFile(join(runningDir(), 'S.json'), JSON.stringify({ providerId: 'codex', at: 2000, turn: live(1000) }));
  expect(await commitLeftRunningTurns()).toEqual(['S']);
  expect(await journalTurns('S')).toEqual([{ ...live(1000), outcome: { kind: 'error', reason: 'process_closed' }, endedAt: 2000 }]);
});

it('does not discard another unfinished turn on the next write after a failed commit', async () => {
  await keepRunningTurn('S', 'codex', live(1000));
  await mkdir(journalFile());
  await expect(journalCommittedTurn({ sessionId: 'S', providerId: 'codex', source: 'live', turn: committed(undefined) })).rejects.toThrow();
  await keepRunningTurn('S', 'codex', live(6000));
  await rmdir(journalFile());
  await commitLeftRunningTurns();
  expect((await journalTurns('S')).map(t => t.startedAt).sort()).toEqual([1000, 6000]);
});

const exchange = (id: string, startedAt: number, said: string, reply: string): TranscriptTurn => ({
  id: `S:${id}`, referenceId: id, seq: 0, initiator: 'user', startedAt, endedAt: startedAt + 100, outcome: { kind: 'done' },
  items: [
    { kind: 'message', id: `S:${id}:user`, seq: 0, role: 'user', text: said },
    { kind: 'message', id: `S:${id}:reply`, seq: 1, role: 'assistant', text: reply },
  ],
} as TranscriptTurn);

// A session whose engine record is gone holds what was typed meanwhile; "continue in a new engine session" sends it there.
// The first held message opens its turn at its send time, before the restart. The line "the engine started a new session"
// still stands above it: that is the first message the new session received.
it('draws the new engine session line above every message the new session received, the held ones too', async () => {
  async function* old() { yield [exchange('old-1', 1000, 'round 1', 'R1'), exchange('old-2', 2000, 'round 2', 'R2')]; }
  const clock = vi.spyOn(Date, 'now').mockReturnValue(9000);
  try { await keepHistoryAcrossRestart('S', 'old-thread', old()); } finally { clock.mockRestore(); }
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', source: 'live', turn: exchange('new-1', 5000, 'first', 'A1-OK') });
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', source: 'live', turn: exchange('new-2', 9200, 'second', 'A2-OK') });
  const timeline = await createSessionTimeline(emptyRecordSource(journalLocator('S')), {
    sessionId: 'S', newEpoch: () => 'e', journal: createSessionRecordSource(journalLocator('S')),
  });
  try {
    const drawn = timeline.getSnapshot().turns.flatMap((turn) => turn.items.map((item) => item.kind === 'message' ? item.text : item.kind));
    expect(drawn).toEqual(['round 1', 'R1', 'round 2', 'R2', 'context-reset', 'first', 'A1-OK', 'second', 'A2-OK']);
  } finally { timeline.dispose(); }
});
