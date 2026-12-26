import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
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
vi.mock('./locate', () => ({ sessionRecordHarnessForProvider: (provider?: string) => provider === 'codex' ? 'codex' : null }));

const { journalCommittedTurn, journalLocator, ensureJournal } = await import('../sessions/session-journal');
const { openFold } = await import('./fold');

beforeEach(async () => { mocks.userData = await mkdtemp(join(tmpdir(), 'journal-order-')); });
afterEach(async () => { await rm(mocks.userData, { recursive: true, force: true }); });

const THREAD = '019a0000-0000-7000-8000-000000000001';
const at = (s: number) => Date.UTC(2026, 11, 17, 14, 36, s);
const iso = (s: number) => new Date(at(s)).toISOString();
const turn = (n: number): TranscriptTurn => ({
  id: `S:source:${n}`, referenceId: `source:${n}`, seq: n, initiator: 'user', trigger: { kind: 'owner' }, startedAt: at(n * 10), endedAt: at(n * 10 + 8),
  outcome: { kind: 'done', reason: 'end_turn' },
  items: [
    { kind: 'message', id: `c${n}`, seq: 0, role: 'user', text: `q${n}`, _meta: { guguClientMessageId: `c${n}` } },
    { kind: 'message', id: `S:source:${n}:message:msg_${n}`, seq: 1, role: 'assistant', text: `a${n}` },
  ],
} as TranscriptTurn);
// As a whisper the agent sent its owner while its turn ran: a turn of its own, with no record, committed at once.
const notify = (n: number): TranscriptTurn => ({
  id: `owner-notify:r${n}`, seq: 0, initiator: 'agent', trigger: { kind: 'agent' }, startedAt: at(n * 10 + 3), endedAt: at(n * 10 + 3), outcome: { kind: 'done' },
  items: [{ kind: 'message', id: `owner-notify:r${n}:message:r${n}`, seq: 0, role: 'assistant', text: 'red.png', at: at(n * 10 + 3),
    ownerNotification: { requestId: `r${n}`, requestHash: 'h', sourceTurnId: `S:source:${n}`, files: [] } }],
} as unknown as TranscriptTurn);
const lines = (n: number) => [
  { timestamp: iso(n * 10), type: 'event_msg', payload: { type: 'task_started', turn_id: `t${n}` } },
  { timestamp: iso(n * 10), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `q${n}` }] } },
  { timestamp: iso(n * 10 + 6), type: 'response_item', payload: { type: 'message', id: `msg_${n}`, role: 'assistant', content: [{ type: 'output_text', text: `a${n}` }] } },
  { timestamp: iso(n * 10 + 7), type: 'event_msg', payload: { type: 'task_complete', turn_id: `t${n}` } },
].map((one) => JSON.stringify(one) + '\n').join('');

it('a turn whose journal line comes after a turn that ran inside it (an owner notification) is drawn from its record, not missing', async () => {
  const root = join(mocks.userData, 'codex-sessions');
  const day = join(root, '2026', '12', '17');
  await mkdir(day, { recursive: true });
  const rollout = join(day, `rollout-2026-12-17T14-36-00-${THREAD}.jsonl`);
  await writeFile(rollout, JSON.stringify({ timestamp: iso(0), type: 'session_meta', payload: { id: THREAD, timestamp: iso(0), cwd: '/w', originator: 'codex', cli_version: '0.141.0', source: 'cli' } }) + '\n');
  await ensureJournal('S');
  const commit = (one: TranscriptTurn) => journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: THREAD, transcriptPath: rollout, source: 'live', turn: one });
  // A notification turn is the host's own, written with no record (its line refers to none).
  const notified = (one: TranscriptTurn) => journalCommittedTurn({ sessionId: 'S', source: 'live', turn: one });
  const request = { locator: { harness: 'codex', providerSessionId: THREAD, roots: [root] }, journal: journalLocator('S'), journalPrimary: true, sessionId: 'S',
    checkpoint: join(mocks.userData, 'archive', 'S.json'), turns: join(mocks.userData, 'archive', 'S.turns') };
  const opened = await openFold(request as never, { live: true });
  try {
    // The order the journal and the record were written in (a real session's): turn 1; the notification turn 2 sent,
    // journaled while turn 2 ran; turn 2's record to its end, read; only then turn 2's line; then turn 3.
    await appendFile(rollout, lines(1));
    await commit(turn(1));
    await opened.fold.catchUp();
    await notified(notify(2));
    await opened.fold.catchUp();
    await appendFile(rollout, lines(2));
    await opened.fold.catchUp();
    await commit(turn(2));
    await opened.fold.catchUp();
    await appendFile(rollout, lines(3));
    await commit(turn(3));
    await opened.fold.catchUp();
    const stored = [];
    for (let index = 0; index * 50 < opened.fold.storedCount; index += 1) stored.push(...(await opened.fold.segment(index)).turns);
    const turns = [...stored, ...opened.fold.tail()];
    const said = turns.map((one) => one.items.map((item) => item.kind === 'message' ? item.text : `${item.kind}:${(item as { detail?: string }).detail ?? ''}`));
    expect(said).toEqual([['q1', 'a1'], ['q2', 'a2'], ['red.png'], ['q3', 'a3']]);
  } finally {
    await opened.fold.dispose();
  }
});
