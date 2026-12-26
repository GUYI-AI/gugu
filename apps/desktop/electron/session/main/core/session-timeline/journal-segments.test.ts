import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TranscriptTurn } from '@gugu/session-core/acp';

const mocks = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => mocks.userData } }));
vi.mock('@main/db/session-data-dir', () => ({ sessionDataDir: () => mocks.userData }));
vi.mock('@main/db/client', () => ({ db: {} }));
vi.mock('@main/db/schema', () => ({ sessions: {} }));
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../sessions/native-prompt-receipts', () => ({ keepNativePromptReceipts: () => {} }));
vi.mock('../sessions/session-tombstones', () => ({ sessionWasPermanentlyDeleted: () => false }));
vi.mock('./locate', async (original) => ({ ...await original<typeof import('./locate')>(), sessionRecordHarnessForProvider: (provider?: string) => provider === 'codex' ? 'codex' : null }));

const { journalCommittedTurn, releaseHeldTurn, journalConversion, journalLineId, journalLocator, ensureJournal, fillJournalTurn, keepHeldTurnsWhole, heldTurnKeys } = await import('../sessions/session-journal');
const { encodeJournalTurn } = await import('@gugu/session-core/session-record');
const { openFold } = await import('./fold');
const { rename, unlink } = await import('node:fs/promises');

beforeEach(async () => { mocks.userData = await mkdtemp(join(tmpdir(), 'journal-segments-')); });
afterEach(async () => { await rm(mocks.userData, { recursive: true, force: true }); });

const THREADS = ['019a0000-0000-7000-8000-000000000001', '019a0000-0000-7000-8000-000000000002', '019a0000-0000-7000-8000-000000000003'];
const at = (s: number) => Date.UTC(2026, 11, 17, 14, 0, 0) + s * 1000;
const iso = (s: number) => new Date(at(s)).toISOString();
const turn = (n: number, revised = false): TranscriptTurn => ({
  id: `S:source:${n}`, referenceId: `source:${n}`, seq: n, initiator: 'user', trigger: { kind: 'owner' }, startedAt: at(n * 10), endedAt: at(n * 10 + 8),
  outcome: { kind: 'done', reason: 'end_turn' },
  items: [
    { kind: 'message', id: `c${n}`, seq: 0, role: 'user', text: `q${n}${revised ? ' (revised)' : ''}`, _meta: { guguClientMessageId: `c${n}` } },
    { kind: 'message', id: `S:source:${n}:message:msg_${n}`, seq: 1, role: 'assistant', text: `a${n}` },
  ],
} as TranscriptTurn);
const lines = (n: number) => [
  { timestamp: iso(n * 10), type: 'event_msg', payload: { type: 'task_started', turn_id: `t${n}` } },
  { timestamp: iso(n * 10), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `q${n}` }] } },
  { timestamp: iso(n * 10 + 6), type: 'response_item', payload: { type: 'message', id: `msg_${n}`, role: 'assistant', content: [{ type: 'output_text', text: `a${n}` }] } },
  { timestamp: iso(n * 10 + 7), type: 'event_msg', payload: { type: 'task_complete', turn_id: `t${n}` } },
].map((one) => JSON.stringify(one) + '\n').join('');

async function session() {
  const root = join(mocks.userData, 'codex-sessions');
  const day = join(root, '2026', '12', '17');
  await mkdir(day, { recursive: true });
  const rollouts = THREADS.map((thread, index) => join(day, `rollout-2026-12-17T14-0${index}-00-${thread}.jsonl`));
  for (const [index, rollout] of rollouts.entries()) {
    await writeFile(rollout, JSON.stringify({ timestamp: iso(0), type: 'session_meta', payload: { id: THREADS[index], timestamp: iso(0), cwd: '/w', originator: 'codex', cli_version: '0.141.0', source: 'cli' } }) + '\n');
  }
  await ensureJournal('S');
  const commit = (record: number, one: TranscriptTurn) => journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: THREADS[record], transcriptPath: rollouts[record], source: 'live', turn: one });
  // An ACP session's request: where Codex keeps records; the journal names which.
  const request = { locator: null, place: { harness: 'codex', roots: [root] }, journal: journalLocator('S'), journalPrimary: true, sessionId: 'S',
    checkpoint: join(mocks.userData, 'archive', 'S.json'), turns: join(mocks.userData, 'archive', 'S.turns') };
  const said = async (fold: Awaited<ReturnType<typeof openFold>>['fold']) => {
    const stored = [];
    for (let index = 0; index * 64 < fold.storedCount; index += 1) stored.push(...(await fold.segment(index)).turns);
    return [...stored, ...fold.tail()].map((one) => one.items.map((item) => item.kind === 'message' ? item.text : `${item.kind}:${(item as { detail?: string }).detail ?? ''}`.slice(0, 40)));
  };
  const drawn = async () => {
    const opened = await openFold(request as never, { live: false });
    try { return await said(opened.fold); } finally { await opened.fold.dispose(); }
  };
  const live = async () => openFold(request as never, { live: true });
  // A notification the agent sent its owner while turn `n` ran: no record, committed at once.
  const notify = (n: number) => journalCommittedTurn({ sessionId: 'S', source: 'live', turn: {
    id: `owner-notify:r${n}`, seq: 0, initiator: 'agent', trigger: { kind: 'agent' }, startedAt: at(n * 10 + 3), endedAt: at(n * 10 + 3), outcome: { kind: 'done' },
    items: [{ kind: 'message', id: `owner-notify:r${n}:message:r${n}`, seq: 0, role: 'assistant', text: `sent in ${n}`, at: at(n * 10 + 3) }] } as TranscriptTurn });
  return { rollouts, commit, drawn, live, said, notify, request };
}

it('a session of two records draws each record\'s turns from it, in order', async () => {
  const { rollouts, commit, drawn } = await session();
  for (const n of [1, 2]) { await appendFile(rollouts[0]!, lines(n)); await commit(0, turn(n)); }
  for (const n of [3, 4]) { await appendFile(rollouts[1]!, lines(n)); await commit(1, turn(n)); }
  expect(await drawn()).toEqual([['q1', 'a1'], ['q2', 'a2'], ['q3', 'a3'], ['q4', 'a4']]);
});

it('a first-record turn whose line is written after the second record is named is drawn from the first record', async () => {
  const { rollouts, commit, drawn } = await session();
  for (const n of [1, 2]) { await appendFile(rollouts[0]!, lines(n)); await commit(0, turn(n)); }
  await appendFile(rollouts[1]!, lines(3));
  await commit(1, turn(3));
  // A revision of turn 2, into the first record, written after the second record's `source` line.
  await commit(0, turn(2, true));
  await appendFile(rollouts[1]!, lines(4));
  await commit(1, turn(4));
  expect(await drawn()).toEqual([['q1', 'a1'], ['q2 (revised)', 'a2'], ['q3', 'a3'], ['q4', 'a4']]);
});

it('a notification sent during the new record\'s first turn is drawn after that turn', async () => {
  const { rollouts, commit, drawn, notify } = await session();
  for (const n of [1, 2]) { await appendFile(rollouts[0]!, lines(n)); await commit(0, turn(n)); }
  // Restarted: the next turn is the second record's first; the agent notifies its owner during it, before it commits.
  await notify(3);
  await appendFile(rollouts[1]!, lines(3));
  await commit(1, turn(3));
  expect(await drawn()).toEqual([['q1', 'a1'], ['q2', 'a2'], ['q3', 'a3'], ['sent in 3']]);
});

it('a new record while open goes on after the first record\'s turns without reading it again, its own refold and a reopen too', async () => {
  const { rollouts, commit, live, said, drawn } = await session();
  for (const n of [1, 2]) { await appendFile(rollouts[0]!, lines(n)); await commit(0, turn(n)); }
  const opened = await live();
  try {
    await opened.fold.catchUp();
    await unlink(rollouts[1]!);
    // The second record's turn commits before its agent wrote the record: folded from the journal for now.
    await commit(1, turn(3));
    await opened.fold.catchUp();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(opened.fold.segmentSrc).toBe(1);
    // Gone from disk once the fold went on to the second record: a read of it again would draw its replies missing.
    await unlink(rollouts[0]!);
    await commit(1, turn(4));
    await opened.fold.catchUp();
    await new Promise((resolve) => setTimeout(resolve, 200));
    // Now written: only this record's part is folded again.
    await writeFile(rollouts[1]!, JSON.stringify({ timestamp: iso(0), type: 'session_meta', payload: { id: THREADS[1], timestamp: iso(0), cwd: '/w', originator: 'codex', cli_version: '0.141.0', source: 'cli' } }) + '\n' + lines(3) + lines(4));
    await commit(1, turn(5));
    await appendFile(rollouts[1]!, lines(5));
    for (let tries = 0; tries < 10; tries += 1) { await opened.fold.catchUp(); await new Promise((resolve) => setTimeout(resolve, 100)); }
    expect(opened.fold.storedCount).toBeGreaterThan(2);
    // The second record written again as a new file: it is folded again from its start, and only it.
    const resets: string[] = [];
    opened.fold.subscribe((change) => { if (change.reset) resets.push(change.reset); });
    await writeFile(`${rollouts[1]!}.next`, JSON.stringify({ timestamp: iso(0), type: 'session_meta', payload: { id: THREADS[1], timestamp: iso(0), cwd: '/w', originator: 'codex', cli_version: '0.141.0', source: 'cli' } }) + '\n' + lines(3) + lines(4) + lines(5));
    await rename(`${rollouts[1]!}.next`, rollouts[1]!);
    for (let tries = 0; tries < 10; tries += 1) { await opened.fold.catchUp(); await new Promise((resolve) => setTimeout(resolve, 100)); }
    expect(resets.length).toBeGreaterThan(0);
    expect(await said(opened.fold)).toEqual([['q1', 'a1'], ['q2', 'a2'], ['q3', 'a3'], ['q4', 'a4'], ['q5', 'a5']]);
    expect(await opened.write()).toBeNull();
  } finally { await opened.fold.dispose(); }
  // Reopened from its checkpoint: the second record, after the first's stored turns.
  expect(await drawn()).toEqual([['q1', 'a1'], ['q2', 'a2'], ['q3', 'a3'], ['q4', 'a4'], ['q5', 'a5']]);
});

it('a record whose last turn has no end yet when the next record is named settles it, and the fold goes on', async () => {
  const { rollouts, commit, live, said } = await session();
  // The first record's second turn: its question written, then the agent restarted before it replied or ended the turn.
  await appendFile(rollouts[0]!, lines(1) + lines(2).split('\n').slice(0, 2).join('\n') + '\n');
  await commit(0, turn(1));
  await commit(0, turn(2));
  const opened = await live();
  try {
    await opened.fold.catchUp();
    await appendFile(rollouts[1]!, lines(3));
    await commit(1, turn(3));
    for (let tries = 0; tries < 10 && opened.fold.segmentSrc !== 1; tries += 1) { await opened.fold.catchUp(); await new Promise((resolve) => setTimeout(resolve, 50)); }
    expect(opened.fold.segmentSrc).toBe(1);
    // Its reply is not in the record: the turn as its runtime drew it, written whole before the next record was named
    // (@@@held-turn-copy), draws it.
    expect(await said(opened.fold)).toEqual([['q1', 'a1'], ['q2', 'a2'], ['q3', 'a3']]);
  } finally { await opened.fold.dispose(); }
});

// A record's `source` line is written before the first turn that names it: a checkpoint can fall between the two.
it('a checkpoint written between a record\'s source line and its first turn goes on to that record when the turn comes', async () => {
  const { rollouts, commit, live, drawn } = await session();
  for (const n of [1, 2]) { await appendFile(rollouts[0]!, lines(n)); await commit(0, turn(n)); }
  const file = join(journalLocator('S').roots[0]!, 'S.v2.jsonl');
  const earlier = await readFile(file, 'utf8');
  await appendFile(rollouts[1]!, lines(3));
  await commit(1, turn(3));
  // The first record's held turns, written whole before the second is named, stay before the cut.
  const added = (await readFile(file, 'utf8')).slice(earlier.length).trimEnd().split('\n');
  const named = added.findIndex((line) => line.startsWith('{"k":"source"'));
  const before = earlier + added.slice(0, named).map((line) => `${line}\n`).join('');
  const [sourceLine, turnLine] = added.slice(named);
  expect([sourceLine!.startsWith('{"k":"source"'), turnLine!.startsWith('{"k":"turn"')]).toEqual([true, true]);
  await writeFile(file, before);
  const opened = await live();
  try {
    await opened.fold.catchUp();
    await appendFile(file, sourceLine + '\n');
    await opened.fold.catchUp();
    // Checkpointed on the first record, past the second's source line.
    expect(opened.fold.segmentSrc).toBe(0);
    expect(await opened.write()).toBeNull();
  } finally { await opened.fold.dispose(); }
  await appendFile(file, turnLine + '\n');
  expect(await drawn()).toEqual([['q1', 'a1'], ['q2', 'a2'], ['q3', 'a3']]);
});

it('a journal turn of a record no source line names fails the fold, never read on as the record before', async () => {
  const { rollouts, commit, request } = await session();
  for (const n of [1, 2]) { await appendFile(rollouts[0]!, lines(n)); await commit(0, turn(n)); }
  const errors: unknown[] = [];
  const opened = await openFold(request as never, { live: true, onError: (error) => { errors.push(error); } });
  try {
    await opened.fold.catchUp();
    const file = join(journalLocator('S').roots[0]!, 'S.v2.jsonl');
    const written = await readFile(file, 'utf8');
    const last = JSON.parse(written.trimEnd().split('\n').at(-1)!) as { src: number };
    await appendFile(file, written.trimEnd().split('\n').at(-1)!.replace(`"src":${last.src}`, '"src":7').replace(/"key":"[^"]*"/, '"key":"stray"') + '\n');
    await opened.fold.catchUp();
    await opened.fold.catchUp();
    expect(String(errors[0])).toContain('journal turn of record 7: no source line names it');
  } finally { await opened.fold.dispose(); }
});

// @@@held-turn-copy: a record nothing more is read past lets its held turns go whole, the record they are of kept.
const v2 = async () => (await readFile(join(journalLocator('S').roots[0]!, 'S.v2.jsonl'), 'utf8')).trimEnd().split('\n').map((line) => JSON.parse(line) as { k: string; key?: string; src?: number; seq?: number; turn?: { items: object[] } });
const whole = (line: { turn?: { items: object[] } }) => line.turn!.items.every((element) => 'o' in element);

it('writes the held turns of a record whole before the next record is named, and draws each once', async () => {
  const { rollouts, commit, drawn, live, said } = await session();
  const opened = await live();
  try {
    await appendFile(rollouts[0]!, lines(1));
    await commit(0, turn(1));
    await opened.fold.catchUp();
    expect(await heldTurnKeys('S')).toEqual([journalLineId(turn(1))]);
    await appendFile(rollouts[1]!, lines(2));
    await commit(1, turn(2));
    const written = await v2();
    const filled = written.findLastIndex((line) => line.key === journalLineId(turn(1)));
    // Whole, still the first record's, and before the line that names the second.
    expect(written[filled]).toMatchObject({ src: 0 });
    expect(whole(written[filled]!)).toBe(true);
    expect(filled).toBeLessThan(written.findIndex((line) => line.k === 'source' && line.seq === 1));
    expect(await heldTurnKeys('S')).toEqual([journalLineId(turn(2))]);
    await opened.fold.catchUp();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await opened.fold.catchUp();
    expect(await said(opened.fold)).toEqual([['q1', 'a1'], ['q2', 'a2']]);
  } finally { await opened.fold.dispose(); }
  expect(await drawn()).toEqual([['q1', 'a1'], ['q2', 'a2']]);
});

it('writes a held turn whole when its runtime ends, the fold not yet past it, and draws it once, live and on reopen', async () => {
  const { rollouts, commit, drawn, live, said } = await session();
  const opened = await live();
  try {
    // The record has the question and not yet the answer: the turn is held, and the fold has not stored it.
    await appendFile(rollouts[0]!, lines(1).split('\n').slice(0, 2).join('\n') + '\n');
    await commit(0, turn(1));
    await opened.fold.catchUp();
    expect(opened.fold.storedCount).toBe(0);
    await keepHeldTurnsWhole('S');
    expect(await heldTurnKeys('S')).toEqual([]);
    const line = (await v2()).findLast((one) => one.key === journalLineId(turn(1)))!;
    expect(line).toMatchObject({ src: 0 });
    expect(whole(line)).toBe(true);
    await opened.fold.catchUp();
    expect(await said(opened.fold)).toEqual([['q1', 'a1']]);
  } finally { await opened.fold.dispose(); }
  expect(await drawn()).toEqual([['q1', 'a1']]);
});

it('many journal turns of one record in a read make one switch, not one each', async () => {
  const { rollouts, commit, request } = await session();
  for (const n of [1, 2]) { await appendFile(rollouts[0]!, lines(n)); await commit(0, turn(n)); }
  const errors: unknown[] = [];
  const opened = await openFold(request as never, { live: true, onError: (error) => { errors.push(error); } });
  try {
    await opened.fold.catchUp();
    const file = join(journalLocator('S').roots[0]!, 'S.v2.jsonl');
    const last = (await readFile(file, 'utf8')).trimEnd().split('\n').at(-1)!;
    const src = (JSON.parse(last) as { src: number }).src;
    // A record no source line names, so each switch to it fails and says so: the failures count the switches.
    await appendFile(file, [1, 2, 3, 4, 5].map((n) => last.replace(`"src":${src}`, '"src":7').replace(/"key":"[^"]*"/, `"key":"stray${n}"`) + '\n').join(''));
    await opened.fold.catchUp();
    await opened.fold.catchUp();
    expect(errors.map(String)).toEqual([expect.stringContaining('journal turn of record 7: no source line names it')]);
  } finally { await opened.fold.dispose(); }
});

it('one read that names two new records goes on to the last before a catch-up returns', async () => {
  const { rollouts, commit, live, said } = await session();
  for (const n of [1, 2]) { await appendFile(rollouts[0]!, lines(n)); await commit(0, turn(n)); }
  const opened = await live();
  try {
    await opened.fold.catchUp();
    await appendFile(rollouts[1]!, lines(3));
    await commit(1, turn(3));
    await appendFile(rollouts[2]!, lines(4));
    await commit(2, turn(4));
    await opened.fold.catchUp();
    expect(opened.fold.segmentSrc).toBe(2);
    expect(await said(opened.fold)).toEqual([['q1', 'a1'], ['q2', 'a2'], ['q3', 'a3'], ['q4', 'a4']]);
  } finally { await opened.fold.dispose(); }
});

it('an earlier record gone from disk does not fail the open: its turns are drawn from the journal, the later record\'s from it', async () => {
  const { rollouts, commit, drawn } = await session();
  for (const n of [1, 2]) { await appendFile(rollouts[0]!, lines(n)); await commit(0, turn(n)); }
  for (const n of [3, 4]) { await appendFile(rollouts[1]!, lines(n)); await commit(1, turn(n)); }
  await unlink(rollouts[0]!);
  const turns = await drawn();
  expect(turns.map((one) => one[0])).toEqual(['q1', 'q2', 'q3', 'q4']);
  expect(turns.slice(2)).toEqual([['q3', 'a3'], ['q4', 'a4']]);
});

// #5824 cause 1: the session opened before its agent named a record. No following the row: the turn names its record.
it('a session opened before its agent named a record draws the first turn from the record its line names', async () => {
  const { rollouts, commit, live, said } = await session();
  const opened = await live();
  try {
    await opened.fold.catchUp();
    await appendFile(rollouts[0]!, lines(1));
    await commit(0, turn(1));
    await opened.fold.catchUp();
    for (let tries = 0; tries < 10 && opened.fold.segmentSrc === null; tries += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    await opened.fold.catchUp();
    expect(await said(opened.fold)).toEqual([['q1', 'a1']]);
  } finally { await opened.fold.dispose(); }
});

// @@@rollback-v1: rolled back to a build before v2 (0.3.26), the agent went on in its record, and that build committed
// the turns into a v1 file; the upgrade back keeps them whole, and the record's copy of each is the same turn.
it('turns a rolled-back build committed into a v1 file, which the record holds too, are drawn once, from the checkpoint and from the start', async () => {
  const { rollouts, commit, drawn, request } = await session();
  for (const n of [1, 2]) { await appendFile(rollouts[0]!, lines(n)); await commit(0, turn(n)); }
  const opened = await openFold(request as never, { live: false });
  try { expect(await opened.write()).toBeNull(); } finally { await opened.fold.dispose(); }
  await appendFile(rollouts[0]!, lines(3) + lines(4));
  const v1 = join(journalLocator('S').roots[0]!, 'S.jsonl');
  await writeFile(v1, [turn(3), turn(4)].map((one) => `${JSON.stringify({ id: journalLineId(one), at: one.startedAt, turn: one, recorded: true })}\n`).join(''));
  expect(await journalConversion('S')).toBeNull();
  const all = [['q1', 'a1'], ['q2', 'a2'], ['q3', 'a3'], ['q4', 'a4']];
  expect(await drawn()).toEqual(all);
  await rm(request.checkpoint, { force: true });
  expect(await drawn()).toEqual(all);
});

// @@@stored-line-replace: a line read for a turn the live fold already holds (stored, or still in its tail) replaces it in
// place: the live fold ends where a cold fold of the same journal ends, the turn keeping its id and place, told once.
// Compared whole, every field: what a reader is sent.
const shown = (turns: TranscriptTurn[]): TranscriptTurn[] => JSON.parse(JSON.stringify(turns));
async function allTurns(fold: Awaited<ReturnType<typeof openFold>>['fold']): Promise<TranscriptTurn[]> {
  const stored: TranscriptTurn[] = [];
  for (let index = 0; index * 64 < fold.storedCount; index += 1) stored.push(...(await fold.segment(index)).turns);
  return [...stored, ...fold.tail()];
}
const journalFile = () => join(journalLocator('S').roots[0]!, 'S.v2.jsonl');
const lastLineOf = async (key: string) => (await readFile(journalFile(), 'utf8')).trimEnd().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>).findLast((line) => line.key === key)!;

type Env = Awaited<ReturnType<typeof session>>;
/**
 * Turns 1..count committed (`lacking`: its record has no reply; `open`: its record has no end yet; `before`: lines written
 * after them), a live fold reading
 * them (`resume`: from the checkpoint a first one wrote), then `revise`; the live fold against a cold one.
 */
async function liveAndCold(count: number, revise: (env: Env) => Promise<void>,
  { open = 0, lacking = 0, resume = false, before }: { open?: number; lacking?: number; resume?: boolean; before?: () => Promise<void> } = {}) {
  const env = await session();
  for (let n = 1; n <= count; n += 1) {
    const record = lines(n).split('\n').filter((line, index) => !(n === open && index === 3) && !(n === lacking && index === 2)).join('\n');
    await appendFile(env.rollouts[0]!, record);
    await env.commit(0, turn(n));
  }
  await before?.();
  if (resume) {
    const first = await env.live();
    try { await first.fold.catchUp(); await first.write(); } finally { await first.fold.dispose(); }
  }
  const opened = await env.live();
  const told: string[] = [];
  try {
    await opened.fold.catchUp();
    // What the first read stored is on disk, and told, before the revision.
    await opened.write();
    const stored = opened.fold.storedCount;
    const stop = opened.fold.subscribe((change) => { for (const one of change.left ?? []) told.push(one.id); });
    await revise(env);
    await opened.fold.catchUp();
    stop();
    const live = shown(await allTurns(opened.fold));
    const cold = await openFold({ ...env.request, checkpoint: join(mocks.userData, 'cold.json'), turns: join(mocks.userData, 'cold-turns') } as never, { live: false });
    try { return { live, cold: shown(await allTurns(cold.fold)), stored, told }; } finally { await cold.fold.dispose(); }
  } finally { await opened.fold.dispose(); }
}

// A whole line with the person's words revised, under the line's key and `src`.
const wholeLine = async (n: number) => {
  const line = await lastLineOf(journalLineId(turn(n)));
  await appendFile(journalFile(), JSON.stringify({ ...line, turn: encodeJournalTurn(turn(n, true), false) }) + '\n');
};
// What the record lacks of it (its reply) written in its line from the turn's held copy, as the host fills it.
const fill = async (n: number) => {
  const line = await lastLineOf(journalLineId(turn(n)));
  const reply = (line.turn as { items: { r?: string; t?: string }[] }).items.find((element) => element.r?.endsWith(`msg_${n}`))!;
  await fillJournalTurn('S', journalLineId(turn(n)), [reply.t ? `${reply.r}/${reply.t}` : reply.r!]);
  expect(await lastLineOf(journalLineId(turn(n)))).not.toEqual(line);
};
const cancel = async (env: Env, n: number) => { await env.commit(0, { ...turn(n), outcome: { kind: 'cancelled', reason: 'cancelled' } } as TranscriptTurn); };
const REVISIONS = [
  ['a whole line', (_env: Env, n: number) => wholeLine(n), `user:q{n} (revised)`, 'done'],
  ['a fill of what its record lacks', (_env: Env, n: number) => fill(n), 'assistant:a{n}', 'done'],
  ['a revision of how it ended', cancel, 'user:q{n}', 'cancelled'],
] as const;
const drawnAs = (turns: TranscriptTurn[], n: number, item: string, outcome: string) => {
  const mine = turns.filter((one) => one.id === turn(n).id);
  expect(mine).toHaveLength(1);
  expect(mine[0]!.items.map((one) => one.kind === 'message' ? `${one.role}:${one.text}` : one.kind)).toContain(item.replace('{n}', String(n)));
  expect(mine[0]!.outcome?.kind).toBe(outcome);
};

it.each(REVISIONS)('%s of a stored turn replaces it in place, live as cold, told once', async (name, revise, item, outcome) => {
  // A turn whose record lacks its reply is held for a fill while it is among the newest; past them, it is stored.
  const count = name.startsWith('a fill') ? 20 : 3;
  const { live, cold, stored, told } = await liveAndCold(count, (env) => revise(env, 2), { lacking: name.startsWith('a fill') ? 2 : 0 });
  expect(stored).toBeGreaterThanOrEqual(2);
  expect(live).toEqual(cold);
  drawnAs(live, 2, item, outcome);
  expect(live.findIndex((one) => one.id === turn(2).id)).toBe(1);
  expect(told.filter((id) => id === turn(2).id)).toHaveLength(1);
});

it.each(REVISIONS)('%s of a turn still in the tail replaces it there, live as cold', async (name, revise, item, outcome) => {
  const { live, cold, stored } = await liveAndCold(3, (env) => revise(env, 3), name.startsWith('a fill') ? { lacking: 3 } : { open: 3 });
  expect(stored).toBeLessThan(3);
  expect(live).toEqual(cold);
  drawnAs(live, 3, item, outcome);
});

it.each(REVISIONS)('%s of a stored turn, read on from a checkpoint, replaces it in place, live as cold', async (name, revise, item, outcome) => {
  const count = name.startsWith('a fill') ? 20 : 3;
  const { live, cold, told } = await liveAndCold(count, (env) => revise(env, 2), { lacking: name.startsWith('a fill') ? 2 : 0, resume: true });
  expect(live).toEqual(cold);
  drawnAs(live, 2, item, outcome);
  expect(told.filter((id) => id === turn(2).id)).toHaveLength(1);
});

it('a revision of a turn 300 stored turns back replaces it in place, live as cold', { timeout: 120_000 }, async () => {
  const { live, cold, told } = await liveAndCold(302, () => wholeLine(2));
  expect(live).toEqual(cold);
  drawnAs(live, 2, 'user:q{n} (revised)', 'done');
  expect(told.filter((id) => id === turn(2).id)).toHaveLength(1);
});

// What a line alone gives a stored turn is the later line's, not the earlier one's: the stored turn is not its record.
const PNG = 'iVBORw0KGgo' + 'A'.repeat(300) + 'END';
const withCall = (n: number, output: string, extra: Record<string, unknown> = {}): TranscriptTurn => {
  const base = turn(n);
  return { ...base, items: [...base.items, { kind: 'tool', id: `S:source:${n}:tool:x${n}`, seq: 2, toolCallId: `x${n}`, title: 'Run', status: 'completed', outputText: output, ...extra }] } as TranscriptTurn;
};
const terminal = (exited: boolean) => ({ terminalId: 'term1', owner: 'agent', canKill: false, command: 'sleep', args: ['9'], cwd: '/w', output: '', truncated: false,
  exitStatus: exited ? { exitCode: 0, signal: null } : null });
// A whole line of `one` under turn n's key and `src`: what a held copy written whole is.
const writeWhole = async (n: number, one: TranscriptTurn) => {
  const line = await lastLineOf(journalLineId(turn(n)));
  await appendFile(journalFile(), JSON.stringify({ ...line, turn: encodeJournalTurn(one, false) }) + '\n');
};
const calls = (one: TranscriptTurn) => one.items.filter((item) => (item.kind as string) === 'tool') as unknown as { outputText?: string; images?: unknown[]; imageRefs?: unknown[] }[];

it('a terminal that ends after its turn reaches the stored turn, live as cold', async () => {
  const { live, cold, stored } = await liveAndCold(3, async () => {
    await writeWhole(2, { ...turn(2), terminals: [terminal(true)] } as TranscriptTurn);
  }, { before: () => writeWhole(2, { ...turn(2), terminals: [terminal(false)] } as TranscriptTurn) });
  expect(stored).toBeGreaterThanOrEqual(2);
  expect(live).toEqual(cold);
  expect(live[1]!.terminals?.[0]?.exitStatus).toEqual({ exitCode: 0, signal: null });
});

it('a call only the journal holds, revised in a later line of the stored turn, is drawn as revised, live as cold', async () => {
  const { live, cold } = await liveAndCold(3, () => writeWhole(2, withCall(2, 'new')), { before: () => writeWhole(2, withCall(2, 'old')) });
  expect(live).toEqual(cold);
  expect(calls(live[1]!).map((call) => call.outputText)).toEqual(['new']);
});

it('a picture in a later line of a stored turn is left in the journal, live as cold', async () => {
  const { live, cold } = await liveAndCold(3, () => writeWhole(2, withCall(2, 'pic', { images: [{ mimeType: 'image/png', data: PNG }] })));
  expect(live).toEqual(cold);
  expect(calls(live[1]!).map((call) => [!!call.images, !!call.imageRefs])).toEqual([[false, true]]);
});

it('a second revision that drops a call the first added (its record lacks it) drops it, live as cold', async () => {
  const { live, cold } = await liveAndCold(3, async () => {
    await writeWhole(2, withCall(2, 'added'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    await writeWhole(2, turn(2, true));
  });
  expect(live).toEqual(cold);
  expect(calls(live[1]!)).toEqual([]);
});

// @@@journal-version: a line names the record its runtime was writing when it committed the turn, whether or not it
// refers into it. A turn written whole (every reference filled, a held copy kept whole, a turn with nothing its agent
// numbered) stays that record's turn: drawn once, where the record has it.
const allRefs = async (n: number) => {
  const line = await lastLineOf(journalLineId(turn(n)));
  return (line.turn as { items: { r?: string; t?: string }[] }).items.flatMap((element) => element.r ? [element.t ? `${element.r}/${element.t}` : element.r] : []);
};

it('a turn filled with every reference it holds is drawn once, live as cold', async () => {
  const { live, cold } = await liveAndCold(3, async () => {
    await fillJournalTurn('S', journalLineId(turn(2)), await allRefs(2));
    expect((await lastLineOf(journalLineId(turn(2))))).toMatchObject({ src: 0 });
  });
  expect(live).toEqual(cold);
  expect(cold.map((one) => one.id)).toEqual([turn(1).id, turn(2).id, turn(3).id]);
});

it('a turn with nothing its agent numbered, committed while a record is written, is that record\'s turn: once, in place', async () => {
  // Cancelled before the agent wrote anything: every item is gugu's own.
  const own = (n: number) => ({ ...turn(n), outcome: { kind: 'cancelled', reason: 'cancelled' }, items: [turn(n).items[0]!] } as TranscriptTurn);
  const env = await session();
  await appendFile(env.rollouts[0]!, lines(1));
  await env.commit(0, turn(1));
  await env.commit(0, own(2));
  expect(await lastLineOf(journalLineId(own(2)))).toMatchObject({ src: 0 });
  await appendFile(env.rollouts[1]!, lines(3));
  await env.commit(1, turn(3));
  const opened = await env.live();
  try {
    await opened.fold.catchUp();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await opened.fold.catchUp();
    expect(await env.said(opened.fold)).toEqual([['q1', 'a1'], ['q2'], ['q3', 'a3']]);
    expect(await opened.write()).toBeNull();
  } finally { await opened.fold.dispose(); }
  // From the checkpoint, and from the start.
  expect(await env.drawn()).toEqual([['q1', 'a1'], ['q2'], ['q3', 'a3']]);
  await rm(env.request.checkpoint, { force: true });
  expect(await env.drawn()).toEqual([['q1', 'a1'], ['q2'], ['q3', 'a3']]);
});

it('a turn committed before the session named any record has no record: placed by when it ran', async () => {
  const env = await session();
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', source: 'live', turn: turn(1) });
  expect(await lastLineOf(journalLineId(turn(1)))).not.toHaveProperty('src');
  await appendFile(env.rollouts[0]!, lines(2));
  await env.commit(0, turn(2));
  expect(await env.drawn()).toEqual([['q1', 'a1'], ['q2', 'a2']]);
});

it('inspects journal references against the right source line without touching the session', async () => {
  const { inspectJournal } = await import('@tooling/inspect-journal');
  const { rollouts, commit, request } = await session();
  for (const [source, n] of [[0, 1], [1, 2]]) {
    await appendFile(rollouts[source], '\n'.repeat(n) + lines(n));
    await commit(source, turn(n));
    // The host releases a stored turn before switching records. Otherwise the next source writes it whole.
    if (source === 0) await releaseHeldTurn('S', journalLineId(turn(n)));
  }
  await commit(1, turn(3));
  const dir = request.journal.roots[0];
  const paths = [join(dir, 'S.v2.jsonl'), ...rollouts];
  const snapshot = () => Promise.all(paths.map(path => readFile(path, 'utf8')));
  const before = await snapshot();
  const report: string[] = [];
  await inspectJournal('S', dir, [], false, line => report.push(line));
  expect(report).toHaveLength(3);
  expect(report[0]).toContain('message:msg_1/text" resolved');
  expect(report[0]).toContain(THREADS[0] + '.jsonl:5');
  expect(report[1]).toContain(THREADS[1] + '.jsonl:6');
  expect(report[2]).toContain('message:msg_3/text" missing');
  expect(report.join('\n')).not.toContain('a1"');
  const messages: string[] = [];
  await inspectJournal('S', dir, [], true, line => messages.push(line));
  expect(messages[0]).toContain('assistant "a1"');
  expect(messages[1]).toContain('assistant "a2"');
  expect(await snapshot()).toEqual(before);
  await expect(readFile(request.checkpoint)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(inspectJournal('../S', dir, [], true, () => {})).rejects.toThrow('Invalid session id');
});

it('inspects the last revision in the base unless the main journal replaces that turn', async () => {
  const { inspectJournal } = await import('@tooling/inspect-journal');
  const { rollouts, commit, request } = await session();
  await appendFile(rollouts[0]!, lines(1) + lines(2));
  await commit(0, turn(1));
  await commit(0, turn(2));
  const [head, source, first, second] = await v2();
  const base = { k: 'base', file: 'S.v2base.jsonl', from: { v1: 'S.jsonl', size: 10 } };
  const dir = request.journal.roots[0]!;
  const jsonl = (rows: unknown[]) => rows.map(row => JSON.stringify(row) + '\n').join('');
  await writeFile(join(dir, base.file), jsonl([{ ...first, turn: encodeJournalTurn(turn(1), false) }, first, second]));
  await writeFile(journalFile(), jsonl([head, base, source, { ...second, turn: encodeJournalTurn(turn(2, true), false) }]));

  const report: string[] = [];
  await inspectJournal('S', dir, [], true, line => report.push(line));
  expect(report).toHaveLength(2);
  expect(report[0]).toContain('S.v2base.jsonl:2');
  expect(report[0]).toContain('message:msg_1/text" resolved');
  expect(report[1]).toContain('S.v2.jsonl:4');
  expect(report[1]).toContain('q2 (revised)');
  expect(report[1]).not.toContain('message:msg_2');
});
