import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TerminalState, TranscriptTurn } from '@gugu/session-core/acp';
import { UNRECORDED_PROMPT } from '@gugu/session-core/acp/native-prompt';

const mocks = vi.hoisted(() => ({ userData: '', receipts: [] as unknown[] }));
vi.mock('electron', () => ({ app: { getPath: () => mocks.userData } }));
vi.mock('@main/db/client', () => ({ db: {} }));
vi.mock('@main/db/schema', () => ({ sessions: {} }));
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('./native-prompt-receipts', () => ({ keepNativePromptReceipts: (sessionId: string, turn: unknown) => mocks.receipts.push({ sessionId, turn }) }));
vi.mock('../session-timeline/locate', () => ({ sessionRecordHarnessForProvider: (provider?: string) => provider === 'codex' ? 'codex' : null }));

const { commitLeftRunningTurns, dropRunningTurn, journalCommittedTurn, journalTurns, keepRunningTurn } = await import('./session-journal');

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

// Codex records a /goal as a thread goal, not a user message: its turn has the agent's work and no input. The person's
// line is journaled as its own turn and placed before Codex's turn, so it stays once the turn settles, on reload and on
// restart (the journal is a file the timeline reads like a record).
it('journals the input the agent keeps no record of as a turn of its own, without the agent\'s work', async () => {
  journalCommittedTurn({ sessionId: 'S', providerId: 'codex', source: 'live', turn: committed({ [UNRECORDED_PROMPT]: true }) });
  await vi.waitFor(async () => expect(await journalTurns('S')).toHaveLength(1));
  const [input] = await journalTurns('S');
  expect(input!.items).toEqual([expect.objectContaining({ role: 'user', text: goalLine })]);
  // Placed by when it started (`withJournalTurns`): before the record's turn for the work it asked for.
  expect(input!.startedAt).toBe(1000);
  expect(input!.id).not.toBe('S:turn:7');
  expect(input!.referenceId).toBeUndefined();
});

// #1878 A startup notice (the session opened under another permission than the one picked) is the runtime's own event:
// a recorded agent's record never has it, so without the journal the agent conversation drew nothing.
it('journals the runtime\'s own session notices of a recorded agent, not the provider\'s', async () => {
  const turn = {
    id: 'S:turn:3', seq: 3, initiator: 'agent', startedAt: 900, endedAt: 900, outcome: { kind: 'done' },
    items: [
      { kind: 'session-notice', id: 'S:turn:3:notice:auto-review-unavailable', seq: 0, code: 'auto-review-unavailable', detail: 'x', effectiveValue: 'read-only' },
      { kind: 'session-notice', id: 'S:turn:3:notice:provider-notice:1', seq: 1, code: 'provider-notice', detail: 'from the hook' },
    ],
  } as TranscriptTurn;
  journalCommittedTurn({ sessionId: 'S', providerId: 'codex', source: 'live', turn });
  journalCommittedTurn({ sessionId: 'S', providerId: 'codex', source: 'live', turn });
  await vi.waitFor(async () => expect(await journalTurns('S')).toHaveLength(1));
  const [notices] = await journalTurns('S');
  expect(notices!.items).toEqual([expect.objectContaining({ code: 'auto-review-unavailable' })]);
  expect(notices!.startedAt).toBe(900);
});

it('leaves a recorded agent\'s ordinary input to its record', async () => {
  journalCommittedTurn({ sessionId: 'S', providerId: 'codex', source: 'live', turn: committed(undefined) });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(await journalTurns('S')).toEqual([]);
});

// A reconnect commits the same turn again; its input must still be one line of the journal, not two.
it('writes the input once when the same turn is committed twice', async () => {
  const turn = committed({ [UNRECORDED_PROMPT]: true });
  journalCommittedTurn({ sessionId: 'S', providerId: 'codex', source: 'live', turn });
  journalCommittedTurn({ sessionId: 'S', providerId: 'codex', source: 'live', turn });
  await vi.waitFor(async () => expect(await journalTurns('S')).toHaveLength(1));
  await new Promise((resolve) => setTimeout(resolve, 50));
  const lines = (await readFile(join(mocks.userData, 'session-journal', 'S.jsonl'), 'utf8')).trim().split('\n');
  expect(lines.map((line) => (JSON.parse(line) as { id: string }).id)).toEqual(['S:turn:7~input@1000']);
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
  await dropRunningTurn('S');
  expect(await commitLeftRunningTurns()).toEqual([]);
});

const journalFile = () => join(mocks.userData, 'session-journal', 'S.jsonl');
const ids = async () => (await readFile(journalFile(), 'utf8')).trim().split('\n').map((line) => (JSON.parse(line) as { id: string }).id);
const failed = { ...committed(undefined), outcome: { kind: 'error', reason: 'prompt_failed', detail: 'quota exceeded' } } as TranscriptTurn;

// A recorded agent's failed turn is journaled whole (its record may hold less than the runtime streamed). The same turn
// committed again unchanged, by a reconnect, a revision or a backfill that changed nothing, or once more for every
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

// A recorded turn is journaled for its end and the items the record may lack; the record's copy keeps its own
// terminals. A terminal the turn started that exits later changes only the terminals: nothing is written.
it('keeps a recorded turn without its terminals, so a terminal exiting later writes nothing', async () => {
  const terminal: TerminalState = { terminalId: 't1', owner: 'agent', canKill: false, command: 'npm run dev', args: [], cwd: '/w', output: 'ready', truncated: false, exitStatus: null };
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', source: 'live', turn: { ...failed, terminals: [terminal] } });
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', source: 'backfill', turn: { ...failed, terminals: [{ ...terminal, output: 'ready\nbye', exitStatus: { exitCode: 0, signal: null } }] } });
  expect(await ids()).toEqual(['S:turn:7@1000']);
  expect((await journalTurns('S'))[0]!.terminals).toBeUndefined();
});
