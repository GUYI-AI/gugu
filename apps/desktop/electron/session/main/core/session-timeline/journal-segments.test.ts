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

const { journalCommittedTurn, journalConversion, journalLineId, journalLocator, ensureJournal } = await import('../sessions/session-journal');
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
    try { return await said(opened.fold); } finally { opened.fold.dispose(); }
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
  } finally { opened.fold.dispose(); }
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
    // Its reply is not in the record: said so, as for any turn whose record lacks what the journal drew.
    const turns = await said(opened.fold);
    expect(turns.map((one) => one[0])).toEqual(['q1', 'q2', 'q3']);
    expect(turns[1]![1]).toMatch(/^session-notice:transcript file /);
    expect([turns[0], turns[2]]).toEqual([['q1', 'a1'], ['q3', 'a3']]);
  } finally { opened.fold.dispose(); }
});

// A record's `source` line is written before the first turn that names it: a checkpoint can fall between the two.
it('a checkpoint written between a record\'s source line and its first turn goes on to that record when the turn comes', async () => {
  const { rollouts, commit, live, drawn } = await session();
  for (const n of [1, 2]) { await appendFile(rollouts[0]!, lines(n)); await commit(0, turn(n)); }
  const file = join(journalLocator('S').roots[0]!, 'S.v2.jsonl');
  const before = await readFile(file, 'utf8');
  await appendFile(rollouts[1]!, lines(3));
  await commit(1, turn(3));
  const [sourceLine, turnLine] = (await readFile(file, 'utf8')).slice(before.length).trimEnd().split('\n');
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
  } finally { opened.fold.dispose(); }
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
  } finally { opened.fold.dispose(); }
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
  } finally { opened.fold.dispose(); }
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
  } finally { opened.fold.dispose(); }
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
  } finally { opened.fold.dispose(); }
});

// @@@rollback-v1: rolled back to a build before v2 (0.3.26), the agent went on in its record, and that build committed
// the turns into a v1 file; the upgrade back keeps them whole, and the record's copy of each is the same turn.
it('turns a rolled-back build committed into a v1 file, which the record holds too, are drawn once, from the checkpoint and from the start', async () => {
  const { rollouts, commit, drawn, request } = await session();
  for (const n of [1, 2]) { await appendFile(rollouts[0]!, lines(n)); await commit(0, turn(n)); }
  const opened = await openFold(request as never, { live: false });
  try { expect(await opened.write()).toBeNull(); } finally { opened.fold.dispose(); }
  await appendFile(rollouts[0]!, lines(3) + lines(4));
  const v1 = join(journalLocator('S').roots[0]!, 'S.jsonl');
  await writeFile(v1, [turn(3), turn(4)].map((one) => `${JSON.stringify({ id: journalLineId(one), at: one.startedAt, turn: one, recorded: true })}\n`).join(''));
  expect(await journalConversion('S')).toBeNull();
  const all = [['q1', 'a1'], ['q2', 'a2'], ['q3', 'a3'], ['q4', 'a4']];
  expect(await drawn()).toEqual(all);
  await rm(request.checkpoint, { force: true });
  expect(await drawn()).toEqual(all);
});
