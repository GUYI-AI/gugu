import { mkdir, mkdtemp, readFile, readdir, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TerminalState, TranscriptTurn } from '@gugu/session-core/acp';
import { UNRECORDED_PROMPT } from '@gugu/session-core/acp/native-prompt';
import { createSessionRecordSource, createSessionTimeline, decodeJournalTurn, emptyRecordSource, encodeJournalTurn, type JournalV2Line } from '@gugu/session-core/session-record';

const mocks = vi.hoisted(() => ({ userData: '', receipts: [] as unknown[], row: undefined as object | undefined }));
vi.mock('electron', () => ({ app: { getPath: () => mocks.userData } }));
vi.mock('@main/db/session-data-dir', () => ({ sessionDataDir: () => mocks.userData }));
// The session row, as the migration of a format 2 journal reads it (`rowSource`).
vi.mock('@main/db/client', () => ({ db: { select: () => ({ from: () => ({ where: () => ({ get: () => mocks.row }) }) }) } }));
vi.mock('@main/db/schema', () => ({ sessions: {} }));
vi.mock('drizzle-orm', () => ({ eq: () => null }));
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('./native-prompt-receipts', () => ({ keepNativePromptReceipts: (sessionId: string, turn: unknown) => mocks.receipts.push({ sessionId, turn }) }));
vi.mock('./session-tombstones', () => ({ sessionWasPermanentlyDeleted: () => false }));
vi.mock('../session-timeline/locate', () => ({ sessionRecordHarnessForProvider: (provider?: string) => provider === 'codex' ? 'codex' : null }));

const { commitLeftRunningTurns, ensureJournal, journalCommittedTurn, journalLocator, journalTurns, keepHistoryAcrossRestart, keepRunningTurn, onJournalWritten, revertJournal } = await import('./session-journal');

beforeEach(async () => { mocks.userData = await mkdtemp(join(tmpdir(), 'journal-')); mocks.receipts = []; mocks.row = undefined; });
/** The record of a Codex thread `T`, as a running turn's copy names it. */
const CODEX = { harness: 'codex', providerSessionId: 'T' };
afterEach(async () => { await rm(mocks.userData, { recursive: true, force: true }); });

const goalLine = '/goal find ten fun places';
const committed = (meta: Record<string, unknown> | undefined): TranscriptTurn => ({
  id: 'S:turn:7', referenceId: 'source:7', seq: 7, initiator: 'user', startedAt: 1000, endedAt: 5000, outcome: { kind: 'done' },
  items: [
    { kind: 'message', id: 'S:turn:7:message:goal:c1', seq: 0, role: 'user', text: goalLine, ...(meta ? { _meta: meta } : {}) },
    { kind: 'message', id: 'S:turn:7:message:a1', seq: 1, role: 'assistant', text: 'Here are ten places.' },
  ],
} as TranscriptTurn);

const journalFile = () => join(mocks.userData, 'session-journal', 'S.v2.jsonl');
const v1File = () => join(mocks.userData, 'session-journal', 'S.jsonl');
const v2Lines = async () => (await readFile(journalFile(), 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as JournalV2Line);
const turnLines = async () => (await v2Lines()).filter((line): line is Extract<JournalV2Line, { k: 'turn' }> => line.k === 'turn');
const ids = async () => (await turnLines()).map((line) => line.key);
/** A recorded turn as its line holds it, read back: what its agent numbered as references (their shells). */
const asLine = (turn: TranscriptTurn) => decodeJournalTurn(encodeJournalTurn(turn, true))!;

// A recorded agent's turn is journaled as its host drew it: the input its agent keeps no record of (Codex records a /goal
// as a thread goal, not a user message), gugu's own notices, in the order they were drawn, and what the agent numbered as
// references to its record (the timeline reads the words there). The journal's head comes first.
it('journals a recorded agent\'s turn under its own name, what its agent numbered as references', async () => {
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T', source: 'live', turn: committed({ [UNRECORDED_PROMPT]: true }) });
  const [head, ...lines] = await v2Lines();
  expect(head).toMatchObject({ k: 'head', v: 5, sessionId: 'S' });
  expect(head).not.toHaveProperty('prefix');
  // The record its references are into is named first, and the turn refers to it.
  expect(lines.map((line) => line.k === 'turn' ? [line.key, line.src] : line.k)).toEqual(['source', ['S:turn:7@1000', 0]]);
  expect(lines[0]).toEqual({ k: 'source', seq: 0, at: expect.any(Number), harness: 'codex', providerSessionId: 'T' });
  const turn = (lines[1] as Extract<JournalV2Line, { k: 'turn' }>).turn;
  expect(turn).toMatchObject({ id: 'S:turn:7', referenceId: 'source:7', startedAt: 1000 });
  expect(turn.items).toEqual([
    { o: expect.objectContaining({ text: goalLine }) },
    { r: 'message:a1', t: 'text', len: 'Here are ten places.'.length, s: { kind: 'message', id: 'S:turn:7:message:a1', seq: 1, role: 'assistant' } },
  ]);
});

// A session journaled before v2 goes on in a v2 file whose head names the v1 file and how long it was; nothing writes
// the v1 file again, and its turns are read first.
it('goes on from the v1 journal: its head names it, and the v1 file is never written again', async () => {
  const old = { ...committed(undefined), id: 'S:turn:6', startedAt: 500 } as TranscriptTurn;
  await mkdir(join(mocks.userData, 'session-journal'), { recursive: true });
  const v1 = `${JSON.stringify({ id: 'S:turn:6@500', at: 500, turn: old })}\n`;
  await writeFile(v1File(), v1, 'utf8');
  await journalCommittedTurn({ sessionId: 'S', providerId: 'pi', source: 'live', turn: committed(undefined) });
  expect((await v2Lines())[0]).toMatchObject({ k: 'head', prefix: { v1: 'S.jsonl', size: Buffer.byteLength(v1) } });
  expect(await readFile(v1File(), 'utf8')).toBe(v1);
  expect((await journalTurns('S')).map((turn) => turn.id)).toEqual(['S:turn:6', 'S:turn:7']);
});

// A reconnect commits the same turn again; it must still be one line of the journal, not two.
it('writes a turn once when it is committed twice unchanged', async () => {
  const turn = committed(undefined);
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T', source: 'live', turn });
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T', source: 'live', turn });
  expect(await ids()).toEqual(['S:turn:7@1000']);
});

// The host died mid-reply (quit, crash, update): the runtime never committed the turn, and an agent that died with it
// wrote nothing past the prompt to its own record. The copy of what had streamed is committed by the next host, as failed:
// its agent's process closed with the host; nobody stopped it.
it('commits a running turn the last host left, as failed with its process closed, once', async () => {
  const running = { ...committed(undefined), outcome: undefined, endedAt: undefined } as TranscriptTurn;
  await keepRunningTurn('S', CODEX, running);
  expect(await commitLeftRunningTurns()).toEqual(['S']);
  // What it sent is kept as for a committed turn: its prompt's receipt and the session context it carried.
  expect(mocks.receipts).toEqual([{ sessionId: 'S', turn: expect.objectContaining({ id: 'S:turn:7', outcome: { kind: 'error', reason: 'process_closed' } }) }]);
  const lines = await turnLines();
  expect(lines).toHaveLength(1);
  expect(lines[0]!.src).toBe(0);
  expect(lines[0]!.turn.outcome).toEqual({ kind: 'error', reason: 'process_closed' });
  expect(lines[0]!.turn.items.map((element) => 'o' in element ? (element.o as { text?: string }).text : element.r)).toEqual([goalLine, 'message:a1']);
  expect(await commitLeftRunningTurns()).toEqual([]);
});

it('leaves nothing to commit once the runtime committed the turn itself', async () => {
  await keepRunningTurn('S', CODEX, { ...committed(undefined), outcome: undefined, endedAt: undefined } as TranscriptTurn);
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T', source: 'live', turn: committed(undefined) });
  expect(await readdir(runningDir())).toEqual([]);
  expect(await commitLeftRunningTurns()).toEqual([]);
});

const failed = { ...committed(undefined), outcome: { kind: 'error', reason: 'prompt_failed', detail: 'quota exceeded' } } as TranscriptTurn;

// The same turn committed again unchanged, by a reconnect, a revision or a backfill that changed nothing, or once more for every
// delivery that met the same quota error, is the journal's last line of that turn already: nothing is written.
it('writes a failed turn committed again unchanged once, whatever committed it again', async () => {
  for (const source of ['live', 'revision', 'backfill', 'live', 'revision']) {
    await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T', source, turn: failed });
  }
  expect(await ids()).toEqual(['S:turn:7@1000']);
  // A real change to it is a line of its own, and the reader takes the last.
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T', source: 'revision', turn: { ...failed, endedAt: 6000 } });
  expect(await ids()).toEqual(['S:turn:7@1000', 'S:turn:7@1000']);
  expect((await journalTurns('S')).map((turn) => turn.endedAt)).toEqual([6000]);
});

// A restarted host does not read the journal back to know what the last one wrote (design §3.4): a turn it commits again
// unchanged is one line more, which replaces itself, and the turn is read once.
it('a restarted host writes a turn committed again once more, and it is read once', async () => {
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T', source: 'live', turn: failed });
  vi.resetModules();
  const restarted = await import('./session-journal');
  await restarted.journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T', source: 'live', turn: failed });
  await restarted.journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T', source: 'live', turn: failed });
  expect(await ids()).toEqual(['S:turn:7@1000', 'S:turn:7@1000']);
  expect(await restarted.journalTurns('S')).toEqual([asLine(failed)]);
});

// The journal is the turn as drawn, its terminals too: a terminal the turn started that exits later is a revision of it.
it('keeps a recorded turn with its terminals, and a terminal exiting later as the turn\'s next line', async () => {
  const terminal: TerminalState = { terminalId: 't1', owner: 'agent', canKill: false, command: 'npm run dev', args: [], cwd: '/w', output: 'ready', truncated: false, exitStatus: null };
  const exited = { ...terminal, output: 'ready\nbye', exitStatus: { exitCode: 0, signal: null } };
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T', source: 'live', turn: { ...failed, terminals: [terminal] } });
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T', source: 'backfill', turn: { ...failed, terminals: [exited] } });
  expect(await ids()).toEqual(['S:turn:7@1000', 'S:turn:7@1000']);
  expect((await journalTurns('S'))[0]!.terminals).toEqual([exited]);
});

// A revert point the runtime learns once the turn has committed (a late receipt) revises the turn: a line of its own,
// so the journal, which an ACP session's turns are read from, holds the point and can be reverted to it.
it('keeps a revert point learned after the turn committed, and reverts to it', async () => {
  const anchored = { ...failed, items: failed.items.map((item, index) => index === 0 ? { ...item, revertAnchor: 'native-7' } : item) } as TranscriptTurn;
  await journalCommittedTurn({ sessionId: 'S', providerId: 'claude', source: 'live', turn: failed });
  await journalCommittedTurn({ sessionId: 'S', providerId: 'claude', source: 'revision', turn: anchored });
  expect(await ids()).toEqual(['S:turn:7@1000', 'S:turn:7@1000']);
  expect(await journalTurns('S')).toEqual([anchored]);
  // The revert is a line of its own; the timeline takes the turns out (`TurnFold`).
  await revertJournal('S', 'native-7');
  expect((await v2Lines()).at(-1)).toMatchObject({ k: 'revert', anchor: 'native-7', startedAt: null });
  expect(await journalTurns('S')).toEqual([]);
});

it.each(['anchor', 'time'])('cuts feedback history by %s before accepting a new branch', async (mode) => {
  const { appendJournalTurn } = await import('./session-journal');
  const add = (id: string, openedAt: number, text = id) => appendJournalTurn('S', {
    id, seq: openedAt, initiator: 'user', startedAt: openedAt - 50, openedAt,
    items: [{ id, kind: 'message', seq: 0, role: 'user', text, revertAnchor: id }],
  });
  await add('kept', 100);
  await add('anchor', 200);
  await add('removed', 300);
  await add('kept', 100, 'updated'); // Late revision, still before the cut.
  if (mode === 'anchor') await revertJournal('S', 'anchor');
  else await revertJournal('S', 'native-only', 200);
  await add('reported', 400);
  const visible = await journalTurns('S');
  expect(visible.map(turn => turn.id)).toEqual(['kept', 'reported']);
  expect(visible[0]?.items[0]).toMatchObject({ text: 'updated' });
});

const live = (startedAt: number): TranscriptTurn => ({ ...committed(undefined), startedAt, outcome: undefined, endedAt: undefined });
const runningDir = () => join(mocks.userData, 'session-journal', 'running');

it('does not replace a completed stop with a stale copy after an interrupted cleanup', async () => {
  const stopped = { ...committed(undefined), outcome: { kind: 'cancelled', reason: 'cancelled' } } as TranscriptTurn;
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T', source: 'live', turn: stopped });
  // The previous host used a single file named after the session.
  await mkdir(runningDir(), { recursive: true });
  await writeFile(join(runningDir(), 'S.json'), JSON.stringify({ providerId: 'codex', at: 2000, turn: live(1000) }));
  vi.resetModules();
  const fresh = await import('./session-journal');
  expect(await fresh.commitLeftRunningTurns()).toEqual([]);
  expect(await fresh.journalTurns('S')).toEqual([asLine(stopped)]);
  expect(await readdir(runningDir())).toEqual([]);
  expect(mocks.receipts).toEqual([]);
});

it('leaves the running copy available when a commit cannot be written', async () => {
  await keepRunningTurn('S', CODEX, live(1000));
  await mkdir(journalFile());
  await expect(journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T', source: 'live', turn: committed(undefined) })).rejects.toThrow();
  await rmdir(journalFile());
  expect(await commitLeftRunningTurns()).toEqual(['S']);
  expect(await journalTurns('S')).toHaveLength(1);
});

it('retires only the copy of the exact committed turn even when the runtime reused a turn id', async () => {
  await keepRunningTurn('S', CODEX, live(1000));
  await keepRunningTurn('S', CODEX, live(6000));
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T', source: 'revision', turn: committed(undefined) });
  expect(await readdir(runningDir())).toHaveLength(1);
  expect(await commitLeftRunningTurns()).toEqual(['S']);
  expect((await journalTurns('S')).map(t => [t.startedAt, t.outcome?.kind])).toEqual([[1000, 'done'], [6000, 'error']]);
});

// A copy from before copies named their record says only its provider: which record its references are into is not
// known, so it is kept whole.
it('keeps the previous single-file format readable when no journal entry exists yet', async () => {
  await mkdir(runningDir(), { recursive: true });
  await writeFile(join(runningDir(), 'S.json'), JSON.stringify({ providerId: 'codex', at: 2000, turn: live(1000) }));
  expect(await commitLeftRunningTurns()).toEqual(['S']);
  expect(await journalTurns('S')).toEqual([{ ...live(1000), outcome: { kind: 'error', reason: 'process_closed' }, endedAt: 2000 }]);
});

it('does not discard another unfinished turn on the next write after a failed commit', async () => {
  await keepRunningTurn('S', CODEX, live(1000));
  await mkdir(journalFile());
  await expect(journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T', source: 'live', turn: committed(undefined) })).rejects.toThrow();
  await keepRunningTurn('S', CODEX, live(6000));
  await rmdir(journalFile());
  await commitLeftRunningTurns();
  expect((await journalTurns('S')).map(t => t.startedAt).sort()).toEqual([1000, 6000]);
});

const exchange = (id: string, startedAt: number, said: string, reply: string, openedAt = startedAt): TranscriptTurn => ({
  id: `S:${id}`, referenceId: id, seq: 0, initiator: 'user', startedAt, ...(openedAt !== startedAt ? { openedAt } : {}),
  endedAt: openedAt + 100, outcome: { kind: 'done' },
  items: [
    { kind: 'message', id: `msg-${id}`, seq: 0, role: 'user', text: said, _meta: { guguClientMessageId: `msg-${id}` } },
    { kind: 'message', id: `S:${id}:reply`, seq: 1, role: 'assistant', text: reply },
  ],
} as TranscriptTurn);
/** The stand-in a held message is drawn as until its turn runs: its send time only, and the same message. */
const heldStandIn = (id: string, sentAt: number, said: string): TranscriptTurn => ({
  id: `pending:msg-${id}:turn`, seq: 0, initiator: 'user', startedAt: sentAt,
  items: [{ kind: 'message', id: `msg-${id}`, seq: 0, role: 'user', text: said, _meta: { guguClientMessageId: `msg-${id}` }, at: sentAt }],
} as TranscriptTurn);
const restartLine = (engine: string, at: number) => ({ id: `restart@${engine}`, at, turn: {
  id: `restart@${engine}`, seq: 0, initiator: 'agent', startedAt: at, endedAt: at, outcome: { kind: 'done' },
  items: [{ kind: 'context-reset', id: `restart@${engine}:context-reset`, seq: 0, at, reason: 'The session continued in a new engine session.' }],
} });
const line = (turn: TranscriptTurn, recorded = false) => ({ id: `${turn.id}@${turn.startedAt}`, at: turn.startedAt, turn, ...(recorded ? { recorded: true } : {}) });
/** What `keepHistoryAcrossRestart` writes for a turn it copies: the line id is the turn id. */
const copied = (turn: TranscriptTurn) => ({ id: turn.id, at: turn.startedAt, turn });

// A journal is read with no poll of its own: the host that writes it says when, and a reader catches up then.
it('tells its readers once a change is on disk, and a journal read with no poll follows the commit then', async () => {
  await mkdir(join(mocks.userData, 'session-journal'), { recursive: true });
  await writeFile(join(mocks.userData, 'session-journal', 'S.jsonl'), '');
  const timeline = await createSessionTimeline(emptyRecordSource(journalLocator('S')), {
    sessionId: 'S', newEpoch: () => 'e', journal: createSessionRecordSource(journalLocator('S'), { tailDriver: 'external' }),
  });
  const told: string[] = [];
  const caught: Promise<void>[] = [];
  const stop = onJournalWritten((sessionId) => { told.push(sessionId); caught.push(timeline.catchUp()); });
  try {
    await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T', source: 'live', turn: committed(undefined) });
    expect(told).toEqual(['S']);
    await Promise.all(caught);
    expect((await timeline.getSnapshot()).turns.map((turn) => turn.id)).toEqual(['S:turn:7']);
  } finally { stop(); timeline.dispose(); }
});

async function drawnFromJournal(lines: readonly object[]): Promise<string[]> {
  await mkdir(join(mocks.userData, 'session-journal'), { recursive: true });
  await writeFile(join(mocks.userData, 'session-journal', 'S.jsonl'), lines.map((one) => JSON.stringify(one) + '\n').join(''));
  const timeline = await createSessionTimeline(emptyRecordSource(journalLocator('S')), {
    sessionId: 'S', newEpoch: () => 'e', journal: createSessionRecordSource(journalLocator('S')),
  });
  try {
    return (await timeline.getSnapshot()).turns.flatMap((turn) => turn.items.map((item) => item.kind === 'message' ? item.text : item.kind));
  } finally { timeline.dispose(); }
}

// A session whose engine record is gone holds what was typed meanwhile; "continue in a new engine session" sends it there.
// The first held message's turn starts at its send time, before the click (even before an old turn began, on another
// device's clock), and opens after it. The line "the engine started a new session" stands above it: that is the first
// message the new session received. Read from journals as the builds before this one wrote them, the line dated at the click.
it.each([
  { case: 'sent after the old turns', firstSent: 5000 },
  { case: 'sent before an old turn began', firstSent: 500 },
])('draws the new engine session line above every message the new session received ($case)', async ({ firstSent }) => {
  expect(await drawnFromJournal([
    line(exchange('old-1', 1000, 'round 1', 'R1')), line(exchange('old-2', 2000, 'round 2', 'R2')), restartLine('old-thread', 9000),
    line(exchange('new-1', firstSent, 'first', 'A1-OK', 9100), true), line(exchange('new-2', 9200, 'second', 'A2-OK', 9300), true),
  ])).toEqual(['round 1', 'R1', 'round 2', 'R2', 'context-reset', 'first', 'A1-OK', 'second', 'A2-OK']);
});

// Two restarts on a build before this one: the second copied the first's wrong order (by send time) into the journal,
// ahead of its own line, with the stand-ins of the messages held each time. Each line still goes back above the first
// message its session received, however many there were, and each message is drawn once.
it.each([
  { case: 'sent after the old turn', firstSent: 5000 },
  { case: 'sent before the old turn began', firstSent: 500 },
])('puts every restart line back in place after two restarts on an earlier build ($case)', async ({ firstSent }) => {
  const first = exchange('new-1', firstSent, 'first', 'A1-OK', 9100);
  expect(await drawnFromJournal([
    copied(exchange('old-1', 1000, 'round 1', 'R1')), copied(heldStandIn('new-1', firstSent, 'first')), copied(first),
    copied(restartLine('old-thread', 9000).turn as TranscriptTurn), copied(heldStandIn('new-2', 14000, 'second')),
    restartLine('middle-thread', 15000), line(exchange('new-2', 14000, 'second', 'A2-OK', 15100), true),
  ])).toEqual(['round 1', 'R1', 'context-reset', 'first', 'A1-OK', 'context-reset', 'second', 'A2-OK']);
});

// The same journal while the second session's first message is being answered: the stand-in a restart copied of it is
// in the journal, and the turn it went into is not yet, only with the runtime; then the runtime lets go of it before the
// journal has it; then the journal has it. The message is drawn once at each, after the second restart line.
it('draws a held message once while the turn it went into runs, and until the journal has that turn', async () => {
  await mkdir(join(mocks.userData, 'session-journal'), { recursive: true });
  await writeFile(join(mocks.userData, 'session-journal', 'S.jsonl'), [
    copied(exchange('old-1', 1000, 'round 1', 'R1')), copied(heldStandIn('new-1', 5000, 'first')), copied(exchange('new-1', 5000, 'first', 'A1-OK', 9100)),
    copied(restartLine('old-thread', 9000).turn as TranscriptTurn), copied(heldStandIn('new-2', 14000, 'second')),
    restartLine('middle-thread', 15000),
  ].map((one) => JSON.stringify(one) + '\n').join(''));
  const timeline = await createSessionTimeline(emptyRecordSource(journalLocator('S')), {
    sessionId: 'S', newEpoch: () => 'e', journal: createSessionRecordSource(journalLocator('S')),
  });
  const drawn = async () => (await timeline.getSnapshot()).turns.flatMap((turn) => turn.items.map((item) => item.kind === 'message' ? item.text : item.kind));
  const settled = exchange('new-2', 14000, 'second', 'A2-OK', 15100);
  const { endedAt: _endedAt, outcome: _outcome, ...running } = settled;
  const shown = ['round 1', 'R1', 'context-reset', 'first', 'A1-OK', 'context-reset', 'second', 'A2-OK'];
  try {
    timeline.syncActiveTurn(running as TranscriptTurn);
    expect((await drawn())).toEqual(shown);
    timeline.syncActiveTurn(null);
    expect((await drawn())).toEqual(shown);
    await journalCommittedTurn({ sessionId: 'S', providerId: 'pi', source: 'live', turn: settled });
    // As its host does once it wrote the journal (`onJournalWritten`): the v2 file the write made goes on from the v1 file.
    await timeline.catchUp();
    await vi.waitFor(async () => expect((await timeline.getSnapshot()).turns.some((turn) => turn.id === settled.id && turn.endedAt !== undefined)).toBe(true), { timeout: 5000 });
    expect((await drawn())).toEqual(shown);
  } finally { timeline.dispose(); }
});

// The first held prompt keeps its send time, even though its engine turn only opens after Continue.
it.each([
  { held: 2, reopen: false }, { held: 1, reopen: false }, { held: 2, reopen: true }, { held: 0, reopen: false },
])('puts the reset before the first new turn ($held held, reopen: $reopen)', async ({ held, reopen }) => {
  const turn = (n: number, startedAt: number, openedAt: number): TranscriptTurn => ({
    id: `t${n}`, seq: n, initiator: 'user', startedAt, openedAt, endedAt: openedAt + 500, outcome: { kind: 'done' },
    items: [
      { kind: 'message', id: `u${n}`, seq: 0, role: 'user', text: `U${n}` },
      { kind: 'message', id: `a${n}`, seq: 1, role: 'assistant', text: `A${n}` },
    ],
  });
  const before = Date.now() - 10_000;
  await keepHistoryAcrossRestart('S', 'old', (async function* () { yield [{ ...turn(0, before, before), ahead: 1 }]; })());
  // Where a waiting message was drawn is the timeline's, not the journal's.
  expect(await readFile(journalFile(), 'utf8')).not.toContain('ahead');
  const at = (await journalTurns('S'))[1]!.startedAt!;
  const open = () => createSessionTimeline(emptyRecordSource(journalLocator('S')), {
    sessionId: 'S', journal: createSessionRecordSource(journalLocator('S')),
  });
  let timeline = await open();
  try {
    const first = turn(1, held ? at - 1000 : at + 1000, at + 1000);
    await journalCommittedTurn({ sessionId: 'S', providerId: 'pi', source: 'live', turn: first });
    if (held === 2) await journalCommittedTurn({ sessionId: 'S', providerId: 'pi', source: 'live', turn: turn(2, first.endedAt!, at + 2000) });
    if (reopen) { timeline.dispose(); timeline = await open(); }
    await timeline.catchUp();
    const items = (await timeline.getSnapshot()).turns.flatMap(t => t.items.map(i => i.kind === 'message' ? i.text : i.kind));
    expect(items).toEqual(['U0', 'A0', 'context-reset', 'U1', 'A1', ...(held === 2 ? ['U2', 'A2'] : [])]);
  } finally { timeline.dispose(); }
});

// The journal is only appended to: a revert, a revision and a merge are lines read on from the checkpoint, and read the
// same as from the start. A restart's history replaces the journal (a new head): the checkpoint is invalidated before.
it.each(['revert', 'cut', 'earlier', 'restart'])('reads the journal after a %s the same from its checkpoint as from the start', async mode => {
  vi.resetModules();
  const journal = await import('./session-journal');
  const { timelineArchiveFile, timelineTurnsDir } = await import('../session-timeline/archive-store');
  const { openFold } = await import('../session-timeline/fold');
  const request = { sessionId: 'S', locator: null, journal: journal.journalLocator('S'), journalPrimary: true,
    checkpoint: timelineArchiveFile('S')!, turns: timelineTurnsDir('S')! };
  const warnings: string[] = [];
  const read = async (from = request) => {
    const { fold, write } = await openFold(from, { live: false, warn: message => warnings.push(message) });
    try {
      const turns: TranscriptTurn[] = [];
      for await (const page of fold.pages()) turns.push(...page);
      await write();
      return { turns, generation: fold.generation };
    } finally { fold.dispose(); }
  };
  const one = committed(undefined);
  await journal.appendJournalTurn('S', one);
  const first = await read();
  expect(first.turns).toHaveLength(1);
  const two = { ...one, id: 'S:turn:8', startedAt: 6000, items: [{ ...one.items[0], revertAnchor: 'back' }] } as TranscriptTurn;
  if (mode === 'revert') {
    await journal.appendJournalTurn('S', two);
    await journal.revertJournal('S', 'back');
  } else if (mode === 'cut') {
    await journal.appendJournalTurn('S', { ...one, items: [{ ...one.items[0], text: 'revised'.repeat(200) }] } as TranscriptTurn);
    await journal.appendJournalTurn('S', two);
    await journal.revertJournal('S', 'external', 6000);
  } else if (mode === 'earlier') {
    await journal.appendJournalTurn('S', { ...two, startedAt: 10 });
  } else {
    await journal.keepHistoryAcrossRestart('S', 'old', (async function* () { yield [one]; })());
  }
  const resumed = await read();
  const fresh = await read({ ...request, checkpoint: join(mocks.userData, 'none.json'), turns: join(mocks.userData, 'none-turns') });
  expect(resumed.turns).toEqual(fresh.turns);
  if (mode === 'restart') {
    expect(resumed.generation).not.toBe(first.generation);
    // The read from the start it began says when it is done, and how much of the journal it read (no record here).
    expect(warnings).toEqual([expect.stringContaining('checkpoint not resumed'),
      expect.stringMatching(/^read from the start in \d+ ms: [1-9]\d* characters of the record and journal, record file null bytes$/)]);
  }
  if (mode === 'revert') expect(resumed.turns.map(t => t.id)).toEqual(['S:turn:7']);
  if (mode === 'revert') expect(resumed.turns[0]!.items.at(-1)).toMatchObject({ code: 'history-reverted' });
  if (mode === 'cut') expect(resumed.turns.map(t => t.id)).toEqual(['S:turn:7']);
  if (mode === 'cut') expect(resumed.turns[0]!.items[0]).toMatchObject({ text: 'revised'.repeat(200) });
  if (mode === 'earlier') expect(resumed.turns.map(t => t.id)).toEqual(['S:turn:8', 'S:turn:7']);
});

// @@@held-turn-copy: a committed turn that refers to its record is held as drawn until the fold has read the record past
// it. What the record turned out not to hold is written again in the turn's line from that copy, and the copy goes.
it('holds a turn that refers to its record, and fills what the record lacked from it', async () => {
  const { fillJournalTurn, heldTurnKeys, journalCommittedTurn, onTurnHeld, releaseHeldTurn } = await import('./session-journal');
  const told: string[] = [];
  const stop = onTurnHeld((sessionId) => told.push(sessionId));
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T', source: 'live', turn: committed(undefined) });
  await journalCommittedTurn({ sessionId: 'S', providerId: 'pi', source: 'live', turn: { ...committed(undefined), id: 'S:turn:9', startedAt: 9000 } });
  stop();
  // A commit tells of the session now holding a turn.
  expect(told).toContain('S');
  expect(await heldTurnKeys('S')).toEqual(['S:turn:7@1000']);
  await fillJournalTurn('S', 'S:turn:7@1000', ['message:a1/text']);
  const filled = (await turnLines()).at(-1)!;
  expect(filled.key).toBe('S:turn:7@1000');
  expect(filled.turn.items.map((element) => 'o' in element ? (element.o as { text?: string }).text : element.r)).toEqual([goalLine, 'Here are ten places.']);
  expect(await heldTurnKeys('S')).toEqual([]);
  // A second word from the fold about it finds no copy: nothing more is written.
  await fillJournalTurn('S', 'S:turn:7@1000', ['message:a1/text']);
  expect(await ids()).toEqual(['S:turn:7@1000', 'S:turn:9@9000', 'S:turn:7@1000']);
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T', source: 'live', turn: { ...committed(undefined), id: 'S:turn:10', startedAt: 10000 } });
  await releaseHeldTurn('S', 'S:turn:10@10000');
  expect(await heldTurnKeys('S')).toEqual([]);
});

// @@@fill-kept: a later line of a turn is written from the turn as drawn, which refers again to what a fill of it wrote
// whole: the fill stays, in every later line, a second fill's line and a restarted host's commit too.
it('keeps what a fill wrote whole in the turn\'s later lines, a second fill and a restarted host\'s commit too', async () => {
  const { fillJournalTurn, journalCommittedTurn } = await import('./session-journal');
  const base = committed(undefined);
  const two = { ...base, items: [...base.items, { kind: 'message', id: 'S:turn:7:message:a2', seq: 2, role: 'assistant', text: 'And two more.' }] } as TranscriptTurn;
  const commit = (turn: TranscriptTurn, source = 'live') => journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T', source, turn });
  const drawn = async () => (await turnLines()).at(-1)!.turn.items.map((element) => 'o' in element ? (element.o as { text?: string }).text : element.r);
  await commit(two);
  await fillJournalTurn('S', 'S:turn:7@1000', ['message:a1/text']);
  // A revision of it (a terminal it started exited): its line, written from the turn as drawn, holds the fill.
  await commit({ ...two, endedAt: 6000 }, 'revision');
  expect(await drawn()).toEqual([goalLine, 'Here are ten places.', 'message:a2']);
  // The revision is held too; a second fill of it keeps the first one's.
  await fillJournalTurn('S', 'S:turn:7@1000', ['message:a2/text']);
  expect(await drawn()).toEqual([goalLine, 'Here are ten places.', 'And two more.']);
  // A restarted host reads what the journal holds whole of the turn before it writes the turn again.
  vi.resetModules();
  await (await import('./session-journal')).journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T', source: 'live', turn: { ...two, endedAt: 7000 } });
  expect(await drawn()).toEqual([goalLine, 'Here are ten places.', 'And two more.']);
  // Another turn's line is not touched by it.
  await commit({ ...two, id: 'S:turn:9', startedAt: 9000 });
  expect(await drawn()).toEqual([goalLine, 'message:a1', 'message:a2']);
});

const sourceLines = async () => (await v2Lines()).filter((line) => line.k === 'source');
// @@@held-turn-copy: a restart's history replaces the journal whole, its records unnamed (`keepHistoryAcrossRestart`).
// A copy held before it names a record the journal no longer does: kept whole by when it ran, and the next record's
// commit is written as ever.
it('keeps a held turn whole whose record a restart\'s history unnamed, and the next record\'s commit goes on', async () => {
  const { heldTurnKeys } = await import('./session-journal');
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T', source: 'live', turn: committed(undefined) });
  expect(await heldTurnKeys('S')).toEqual(['S:turn:7@1000']);
  await keepHistoryAcrossRestart('S', 'T', (async function* () { yield [{ ...committed(undefined), id: 'S:turn:6', startedAt: 500 }]; })());
  expect(await sourceLines()).toEqual([]);
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T2', source: 'live', turn: { ...committed(undefined), id: 'S:turn:8', startedAt: 8000 } });
  expect(await heldTurnKeys('S')).toEqual(['S:turn:8@8000']);
  const lines = await v2Lines();
  const kept = lines.findIndex((line) => line.k === 'turn' && line.key === 'S:turn:7@1000');
  expect(lines[kept]).not.toHaveProperty('src');
  expect(kept).toBeLessThan(lines.findIndex((line) => line.k === 'source'));
  expect(await sourceLines()).toEqual([{ k: 'source', seq: 0, at: expect.any(Number), harness: 'codex', providerSessionId: 'T2' }]);
  expect((await turnLines()).at(-1)).toMatchObject({ key: 'S:turn:8@8000', src: 0 });
});


// @@@journal-version: a turn names the record its references are into. Each agent session's record is named once, by
// that session: a late revision of a turn of an earlier session refers to that session's record, not the last named.
it('names each agent session\'s record once, and a late revision of an earlier session\'s turn refers to that record', async () => {
  const next = { ...committed(undefined), id: 'S:turn:8', startedAt: 8000 } as TranscriptTurn;
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T', transcriptPath: '/r/T.jsonl', source: 'live', turn: committed(undefined) });
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T2', source: 'live', turn: next });
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T', source: 'revision', turn: { ...committed(undefined), endedAt: 6000 } });
  expect(await sourceLines()).toEqual([
    { k: 'source', seq: 0, at: expect.any(Number), harness: 'codex', providerSessionId: 'T', path: '/r/T.jsonl' },
    { k: 'source', seq: 1, at: expect.any(Number), harness: 'codex', providerSessionId: 'T2' },
  ]);
  // Naming the second record first writes the turn the first record still holds whole, into the first record.
  expect((await turnLines()).map((line) => [line.key, line.src])).toEqual([['S:turn:7@1000', 0], ['S:turn:7@1000', 0], ['S:turn:8@8000', 1], ['S:turn:7@1000', 0]]);
  // The next run finds the records the journal names in it.
  vi.resetModules();
  const fresh = await import('./session-journal');
  await fresh.journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T2', source: 'revision', turn: { ...next, endedAt: 9000 } });
  expect(await sourceLines()).toHaveLength(2);
  expect((await turnLines()).at(-1)!.src).toBe(1);
});

// Claude Code says where it writes its record from its first prompt's hook, which may come after the first commit: the
// record's line is written again with the path, and turns keep its seq. After `/clear` it says another path for the same
// agent session: another record, a new seq; the turns before it keep the old one, whose path does not change.
it('names a record\'s path once the harness says it, and another path as another record', async () => {
  const commit = (index: number, transcriptPath?: string) => journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T',
    ...(transcriptPath ? { transcriptPath } : {}), source: 'live', turn: { ...committed(undefined), id: `S:turn:${index}`, startedAt: index * 1000 } as TranscriptTurn });
  await commit(1);
  await commit(2, '/r/T.jsonl');
  await commit(3, '/r/T.jsonl');
  await commit(4);
  await commit(5, '/r/T-cleared.jsonl');
  // A late commit with no path goes to the agent session's latest record; one with the old path, to the old record.
  await commit(6);
  await commit(7, '/r/T.jsonl');
  expect((await sourceLines()).map((line) => line.k === 'source' ? [line.seq, line.path] : null))
    .toEqual([[0, undefined], [0, '/r/T.jsonl'], [1, '/r/T-cleared.jsonl']]);
  // A record's path learned names no new record; the cleared one does, and first writes the turns held of the old one
  // whole, into it.
  expect((await turnLines()).map((line) => line.src)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 0]);
  // The next run finds both records and their paths in the file: nothing is named again.
  vi.resetModules();
  const fresh = await import('./session-journal');
  await fresh.journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T', transcriptPath: '/r/T.jsonl',
    source: 'revision', turn: { ...committed(undefined), id: 'S:turn:1', startedAt: 1000 } as TranscriptTurn });
  await fresh.journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T',
    source: 'live', turn: { ...committed(undefined), id: 'S:turn:8', startedAt: 8000 } as TranscriptTurn });
  expect(await sourceLines()).toHaveLength(3);
  expect((await turnLines()).slice(-2).map((line) => line.src)).toEqual([0, 1]);
});

// @@@one-file-one-path: an earlier version wrote a Codex path as reported, on Windows in the verbatim form after a resume.
// The same file is the same record: a journal with either form, or with both, is gone on with and names nothing again.
describe('a record named in the Windows verbatim form', () => {
  const file = String.raw`.codex\sessions\2026\12\26\rollout-2026-12-26T12-52-15-T.jsonl`;
  const PLAIN = String.raw`C:\Users\g` + `\\${file}`;
  const VERBATIM = String.raw`\\?\C:\Users\g` + `\\${file}`;
  const commit = (index: number, transcriptPath: string) => journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T',
    transcriptPath, source: 'live', turn: { ...committed(undefined), id: `S:turn:${index}`, startedAt: index * 1000 } as TranscriptTurn });
  const paths = async () => (await sourceLines()).map((line) => line.k === 'source' ? [line.seq, line.path] : null);
  const srcs = async () => (await turnLines()).map((line) => [line.key.split('@')[0], line.src]);

  it.each([
    ['a drive', VERBATIM, PLAIN],
    ['a network share', String.raw`\\?\UNC\server\share` + `\\${file}`, String.raw`\\server\share` + `\\${file}`],
  ])('is the record named plainly before it: %s', async (_, verbatim, plain) => {
    await commit(1, plain);
    await commit(2, verbatim);
    expect(await paths()).toEqual([[0, plain]]);
    expect(await srcs()).toEqual([['S:turn:1', 0], ['S:turn:2', 0]]);
  });

  it.each([
    ['in the verbatim form', [VERBATIM]],
    ['in both forms, as two records', [PLAIN, VERBATIM]],
  ])('goes on in a journal an earlier version wrote %s', async (_, named) => {
    await mkdir(join(mocks.userData, 'session-journal'), { recursive: true });
    const before = [
      { k: 'head', v: 5, journalId: 'J', sessionId: 'S', createdAt: 1 },
      ...named.map((path, seq) => ({ k: 'source', seq, at: seq + 1, harness: 'codex', providerSessionId: 'T', path })),
    ].map((line) => `${JSON.stringify(line)}\n`).join('');
    await writeFile(journalFile(), before);
    await commit(3, PLAIN);
    await commit(4, VERBATIM);
    // What it held is left as it was, so a checkpoint of it is read on from; the new turns are the last record's.
    expect((await readFile(journalFile(), 'utf8')).startsWith(before)).toBe(true);
    expect(await paths()).toEqual(named.map((path, seq) => [seq, path]));
    expect(await srcs()).toEqual([['S:turn:3', named.length - 1], ['S:turn:4', named.length - 1]]);
  });
});

// Not knowing which agent session the turn ran in, there is no record to refer to: the turn is kept whole.
it('keeps a turn whole when which agent session it ran in is not known', async () => {
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', source: 'live', turn: committed(undefined) });
  expect(await readFile(journalFile(), 'utf8')).not.toContain('"r":');
  expect(await sourceLines()).toEqual([]);
  expect((await turnLines())[0]).not.toHaveProperty('src');
});

describe('a journal of format 2 (@@@journal-v3-migration)', () => {
  // A product session's journal as format 2 wrote it (fd192996, trimmed: `claude-steer-receipt` in session-core): its
  // head, and its one turn, which said `recorded` and refers to the Claude record. Its base is those turn lines, as a
  // conversion writes them.
  const product = async () => (await readFile(new URL('../../../../../../../packages/session-core/src/session-record/__fixtures__/claude-steer-receipt/journal.v2.jsonl', import.meta.url), 'utf8')).trim().split('\n');
  const baseFile = () => join(mocks.userData, 'session-journal', 'S.v2base.jsonl');
  const BASE = { k: 'base', file: 'S.v2base.jsonl', from: { v1: 'S.jsonl', size: 10 } };
  const lay = async () => {
    const [head, ...turns] = await product();
    await mkdir(join(mocks.userData, 'session-journal'), { recursive: true });
    await writeFile(baseFile(), turns.map((one) => `${one}\n`).join(''));
    await writeFile(journalFile(), [head!, JSON.stringify(BASE), ...turns].map((one) => `${one}\n`).join(''));
    return turns.map((one) => JSON.parse(one) as { k: 'turn'; key: string; at: number; recorded: true; turn: unknown });
  };
  const ROW = { provider: 'codex', providerSessionId: 'R', config: { nativeRecord: { providerSessionId: 'R', path: '/r/R.jsonl' } } };
  const asV3 = ({ recorded: _recorded, turn, ...rest }: { k: 'turn'; key: string; at: number; recorded: true; turn: unknown }) => ({ ...rest, src: 0, turn });

  it('is rewritten once before its first write: the session row\'s record is its source 0, each turn that referred to it says so', async () => {
    const turns = await lay();
    mocks.row = ROW;
    await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'R', source: 'live', turn: committed(undefined) });
    const [head, base, source, migrated, ...after] = await v2Lines();
    expect(head).toMatchObject({ k: 'head', v: 5 });
    expect(base).toEqual(BASE);
    expect(source).toEqual({ k: 'source', seq: 0, at: expect.any(Number), harness: 'codex', providerSessionId: 'R', path: '/r/R.jsonl' });
    expect(migrated).toEqual(asV3(turns[0]!));
    // The commit after it refers to the same record: no second source.
    expect(after.map((line) => line.k === 'turn' ? [line.key, line.src] : line.k)).toEqual([['S:turn:7@1000', 0]]);
    expect((await readFile(baseFile(), 'utf8')).trim().split('\n').map((one) => JSON.parse(one))).toEqual(turns.map(asV3));
    // Migrated once: a later run reads and writes it as it is.
    const migratedText = await readFile(journalFile(), 'utf8');
    const baseText = await readFile(baseFile(), 'utf8');
    vi.resetModules();
    await (await import('./session-journal')).ensureJournal('S');
    expect(await readFile(journalFile(), 'utf8')).toBe(migratedText);
    expect(await readFile(baseFile(), 'utf8')).toBe(baseText);
  });

  it('is rewritten before a read opens it, as the index opens it, and a commit arriving meanwhile waits for it', async () => {
    const turns = await lay();
    mocks.row = ROW;
    await Promise.all([
      ensureJournal('S'),
      journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'R', source: 'live', turn: committed(undefined) }),
    ]);
    expect((await v2Lines()).map((line) => line.k === 'turn' ? [line.key, line.src] : line.k))
      .toEqual(['head', 'base', 'source', [turns[0]!.key, 0], ['S:turn:7@1000', 0]]);
  });

  it('with no record the row names, keeps the references with no source: nothing says where they are', async () => {
    const turns = await lay();
    await ensureJournal('S');
    const [head, base, migrated, ...rest] = await v2Lines();
    expect(head).toMatchObject({ k: 'head', v: 5 });
    expect(base).toEqual(BASE);
    const { src: _src, ...unnamed } = asV3(turns[0]!);
    expect(migrated).toEqual(unnamed);
    expect(rest).toEqual([]);
  });
});

describe('a journal of format 3 (@@@journal-v3-migration)', () => {
  // gugu-dev#2927: format 3 referred to a Claude compaction by the adapter's id, the uuid of Claude Code's `compacting`
  // status frame, which no transcript holds. The shell is the compaction as the runtime drew it.
  const compaction = { kind: 'compaction', id: 'S:turn:1:compaction:status-uuid', seq: 1, compactionId: 'status-uuid', status: 'completed',
    summary: 'Summary drawn live.', startedAt: 1500 };
  const reply = { kind: 'message', id: 'S:turn:1:message:m1', seq: 2, role: 'assistant' };
  const lines = [
    { k: 'head', v: 3, journalId: 'J', sessionId: 'S', createdAt: 1 },
    { k: 'source', seq: 0, at: 1000, harness: 'claude', providerSessionId: 'C', path: '/c/C.jsonl' },
    { k: 'turn', key: 'S:turn:1@1000', at: 1000, src: 0, turn: { id: 'S:turn:1', seq: 1, initiator: 'user', startedAt: 1000,
      items: [{ r: 'compaction:status-uuid', s: compaction }, { r: 'message:m1', t: 'text', len: 3, s: reply }] } },
    { k: 'turn', key: 'S:turn:2@2000', at: 2000, src: 0, turn: { id: 'S:turn:2', seq: 2, initiator: 'user', startedAt: 2000,
      items: [{ r: 'compaction:other-status-uuid', s: { ...compaction, id: 'S:turn:2:compaction:other-status-uuid', compactionId: 'other-status-uuid' } }] } },
    { k: 'source', seq: 1, at: 3000, harness: 'codex', providerSessionId: 'T' },
    { k: 'turn', key: 'S:turn:3@3000', at: 3000, src: 1, turn: { id: 'S:turn:3', seq: 3, initiator: 'user', startedAt: 3000,
      items: [{ r: 'compaction:codex-item', s: { ...compaction, id: 'S:turn:3:compaction:codex-item', compactionId: 'codex-item' } }] } },
  ];
  const lay = async (text = lines.map((line) => JSON.stringify(line)).join('\n') + '\n') => {
    await mkdir(join(mocks.userData, 'session-journal'), { recursive: true });
    await writeFile(journalFile(), text);
  };

  it('writes each Claude compaction whole, once, before anything reads it; a Codex one stays a reference', async () => {
    await lay();
    await ensureJournal('S');
    const [head, ...rest] = await v2Lines();
    expect(head).toMatchObject({ k: 'head', v: 5, journalId: 'J' });
    expect(rest.map((line) => line.k)).toEqual(['source', 'turn', 'turn', 'source', 'turn']);
    const [one, two, three] = await turnLines();
    // The message stays a reference into the record; the compaction is the runtime's.
    expect(one).toEqual({ ...lines[2], turn: { ...(lines[2] as { turn: object }).turn, items: [{ o: compaction }, { r: 'message:m1', t: 'text', len: 3, s: reply }] } });
    // A turn left with no reference names no record.
    expect(two).not.toHaveProperty('src');
    expect(two!.turn.items).toEqual([{ o: expect.objectContaining({ compactionId: 'other-status-uuid', summary: 'Summary drawn live.' }) }]);
    // Codex names its compaction by the id its record holds.
    expect(three).toEqual(lines[5]);
    // Migrated once: a later run reads and writes it as it is.
    const migrated = await readFile(journalFile(), 'utf8');
    vi.resetModules();
    await (await import('./session-journal')).ensureJournal('S');
    expect(await readFile(journalFile(), 'utf8')).toBe(migrated);
  });

  it('says so when it cannot be migrated, and leaves the journal as it was for the next open', async () => {
    // It goes on from a base that is not there.
    const broken = [lines[0], { k: 'base', file: 'S.v2base.jsonl', from: { v1: 'S.jsonl', size: 10 } }, ...lines.slice(1)].map((line) => JSON.stringify(line)).join('\n') + '\n';
    await lay(broken);
    await expect(ensureJournal('S')).rejects.toThrow('ENOENT');
    expect(await readFile(journalFile(), 'utf8')).toBe(broken);
    expect((await readdir(join(mocks.userData, 'session-journal'))).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });
});

describe('a journal of format 4 (@@@journal-v3-migration, @@@fill-kept)', () => {
  const recorded = { ...committed(undefined), items: [...committed(undefined).items, { kind: 'background-command-done-tool-call', id: 'S:turn:7:done', seq: 2, toolCallId: 'call-1', status: 'done', title: 'sleep', outputText: 'bg-finished' }] } as TranscriptTurn;
  // Recreate the format 4 writer: it referred to a derived completion unless a fill supplied it.
  const line = (turn: TranscriptTurn, whole: string[] = []) => {
    const saved = encodeJournalTurn(turn, true, new Set(whole));
    if (!whole.includes('done:call-1')) {
      const { outputText: _output, ...shell } = recorded.items[2] as typeof recorded.items[number] & { outputText?: string };
      saved.items[2] = { r: 'done:call-1', s: shell };
    }
    return JSON.stringify({ k: 'turn', key: 'S:turn:7@1000', at: 1000, src: 0, turn: saved });
  };
  // A format 4 file is one format 3 became (`journalV4Lines`): its fills written over are still to be held whole again.
  const lay = async (lines: string[], v = 4, harness = 'codex') => {
    await mkdir(join(mocks.userData, 'session-journal'), { recursive: true });
    const head = JSON.stringify({ k: 'head', v, journalId: 'J', sessionId: 'S', createdAt: 1 });
    const source = JSON.stringify({ k: 'source', seq: 0, at: 1, harness, providerSessionId: 'T' });
    await writeFile(journalFile(), [head, source, ...lines].map((one) => `${one}\n`).join(''));
  };
  const drawnOf = (one: Extract<JournalV2Line, { k: 'turn' }>) => one.turn.items.map((element) => 'o' in element ? (element.o as { kind: string }).kind : element.r);

  it('holds whole again what a later line of a turn wrote over of its fill, once', async () => {
    // As written: the turn, its fill (the record held neither the reply nor the command's end), then a revision that
    // referred to both again.
    await lay([line(recorded), line(recorded, ['message:a1/text', 'done:call-1']), line({ ...recorded, endedAt: 6000 })]);
    await ensureJournal('S');
    const lines = await v2Lines();
    expect(lines[0]).toMatchObject({ k: 'head', v: 5 });
    const turns = lines.filter((one): one is Extract<JournalV2Line, { k: 'turn' }> => one.k === 'turn');
    expect(turns.map(drawnOf)).toEqual([
      ['message', 'message:a1', 'done:call-1'],
      ['message', 'message', 'background-command-done-tool-call'],
      ['message', 'message', 'background-command-done-tool-call'],
    ]);
    // The revision's own fields stay; what it holds whole is as the fill drew it.
    expect(turns[2]!.turn.endedAt).toBe(6000);
    expect((turns[2]!.turn.items[2] as { o: { outputText?: string } }).o.outputText).toBe('bg-finished');
    const migrated = await readFile(journalFile(), 'utf8');
    vi.resetModules();
    await (await import('./session-journal')).ensureJournal('S');
    expect(await readFile(journalFile(), 'utf8')).toBe(migrated);
  });

  it('from format 3, in one pass: a Claude compaction written whole (format 4), then a fill written over held whole again (format 5), once', async () => {
    const compacted = { ...recorded, items: [...recorded.items, { kind: 'compaction', id: 'S:turn:7:compaction:status-uuid', seq: 3, compactionId: 'status-uuid', status: 'completed', summary: 'Summary drawn live.', startedAt: 1500 }] } as TranscriptTurn;
    await lay([line(compacted), line(compacted, ['done:call-1']), line({ ...compacted, endedAt: 6000 })], 3, 'claude');
    await ensureJournal('S');
    const lines = await v2Lines();
    expect(lines[0]).toMatchObject({ k: 'head', v: 5 });
    const turns = lines.filter((one): one is Extract<JournalV2Line, { k: 'turn' }> => one.k === 'turn');
    expect(turns.map(drawnOf)).toEqual([
      ['message', 'message:a1', 'done:call-1', 'compaction'],
      ['message', 'message:a1', 'background-command-done-tool-call', 'compaction'],
      ['message', 'message:a1', 'background-command-done-tool-call', 'compaction'],
    ]);
    expect(turns[2]!.turn.endedAt).toBe(6000);
    const migrated = await readFile(journalFile(), 'utf8');
    vi.resetModules();
    await (await import('./session-journal')).ensureJournal('S');
    expect(await readFile(journalFile(), 'utf8')).toBe(migrated);
  });

  it('leaves a turn no fill of which was written over as it was', async () => {
    const lines = [line(recorded), line(recorded, ['message:a1/text'])];
    await lay(lines);
    await ensureJournal('S');
    expect((await readFile(journalFile(), 'utf8')).trim().split('\n').slice(2)).toEqual(lines);
  });
});

// @@@torn-line - a power loss, a kill or a full disk leaves half of the last line, with no end. The journal source always
// skipped it; what rewrites the file (a migration) and what reads it before a commit threw on it, so the session did not
// open and none of its new turns was kept.
describe('a journal whose last line was cut short (@@@torn-line)', () => {
  const head = (v: number) => JSON.stringify({ k: 'head', v, journalId: 'J', sessionId: 'S', createdAt: 1 });
  const source = JSON.stringify({ k: 'source', seq: 0, at: 1, harness: 'codex', providerSessionId: 'T' });
  const first = { ...committed(undefined), id: 'S:turn:6', referenceId: 'source:6', seq: 6, startedAt: 500 } as TranscriptTurn;
  const lineOf = (turn: TranscriptTurn, extra: object = { src: 0 }) =>
    JSON.stringify({ k: 'turn', key: `${turn.id}@${turn.startedAt}`, at: turn.startedAt, ...extra, turn: encodeJournalTurn(turn, true) });
  const next = { ...committed(undefined), id: 'S:turn:8', referenceId: 'source:8', seq: 8, startedAt: 9000 } as TranscriptTurn;
  const commitNext = () => journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: 'T', source: 'live', turn: next });
  const lay = async (text: string) => {
    await mkdir(join(mocks.userData, 'session-journal'), { recursive: true });
    await writeFile(journalFile(), text);
  };
  const rawLines = async () => (await readFile(journalFile(), 'utf8')).split('\n');
  /** The turns a page draws of it. */
  const drawn = async () => {
    const timeline = await createSessionTimeline(emptyRecordSource(journalLocator('S')), {
      sessionId: 'S', newEpoch: () => 'e', journal: createSessionRecordSource(journalLocator('S')),
    });
    try { return (await timeline.getSnapshot()).turns.map((turn) => turn.id); } finally { timeline.dispose(); }
  };

  // Cut in the middle of the turn, inside its key, and right before its end (whole: only its end is missing).
  const whole = lineOf(committed(undefined));
  const cuts: [string, string, string[]][] = [
    ['in the turn', whole.slice(0, Math.floor(whole.length / 2)), []],
    ['in its key', whole.slice(0, 20), []],
    ['after zeros a power loss left', '\0\0\0\0', []],
    ['before its end only', whole, ['S:turn:7']],
  ];
  describe.each([2, 3, 4, 5])('of format %i', (v) => {
    it.each(cuts)('cut %s: it opens, a new turn is kept and read, and every line before is as it was', async (_where, torn, kept) => {
      const old = lineOf(first, v === 2 ? { recorded: true } : { src: 0 });
      await lay([head(v), ...(v === 2 ? [] : [source]), old, v === 2 ? torn.replace('"src":0', '"recorded":true') : torn].join('\n'));
      mocks.row = { provider: 'codex', providerSessionId: 'T', config: null };
      await ensureJournal('S');
      await commitNext();
      expect((await journalTurns('S')).map((turn) => turn.id)).toEqual(['S:turn:6', ...kept, 'S:turn:8']);
      expect(await drawn()).toEqual(['S:turn:6', ...kept, 'S:turn:8']);
      const lines = await rawLines();
      expect(JSON.parse(lines[0]!)).toMatchObject({ k: 'head', v: 5, journalId: 'J' });
      expect(lines.slice(1, 3)).toEqual([expect.stringContaining('"k":"source"'), lineOf(first)]);
      // The cut line stays as it was, on a line of its own; the new turn is a whole line after it.
      if (!kept.length) expect(lines[3]).toBe(v === 2 ? torn.replace('"src":0', '"recorded":true') : torn);
      expect(JSON.parse(lines[4]!)).toMatchObject({ k: 'turn', key: 'S:turn:8@9000' });
    });
  });

  // The host was killed as it wrote the turn's line: the copy of the turn is all there is of it.
  it('commits the running copy of the turn whose line was cut short', async () => {
    await keepRunningTurn('S', CODEX, { ...committed(undefined), outcome: undefined, endedAt: undefined } as TranscriptTurn);
    await lay([head(5), source, whole.slice(0, -40)].join('\n'));
    expect(await commitLeftRunningTurns()).toEqual(['S']);
    expect((await journalTurns('S')).map((turn) => [turn.id, turn.outcome])).toEqual([['S:turn:7', { kind: 'error', reason: 'process_closed' }]]);
  });
});
