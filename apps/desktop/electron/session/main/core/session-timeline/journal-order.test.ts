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
vi.mock('./locate', () => ({ sessionRecordHarnessForProvider: (provider?: string) => provider === 'codex' ? 'codex' : null }));

const { journalCommittedTurn, journalLocator, ensureJournal } = await import('../sessions/session-journal');
const { openFold } = await import('./fold');
const { FOLD_CHECKPOINT_VERSION, TurnFold } = await import('@gugu/session-core/session-record');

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
    opened.fold.dispose();
  }
});

it('a store an earlier fold wrote with copied history under the message that waited is folded again, any other is read on', async () => {
  const root = join(mocks.userData, 'codex-sessions');
  const day = join(root, '2026', '12', '17');
  await mkdir(day, { recursive: true });
  const rollout = join(day, `rollout-2026-12-17T14-36-00-${THREAD}.jsonl`);
  // Two turns of history a fork copied at :31 and :32, while the message sent at :30 waited for its agent until :40.
  const at40 = (n: number, s: number) => lines(n).replaceAll(iso(n * 10), iso(s)).replaceAll(iso(n * 10 + 6), iso(s)).replaceAll(iso(n * 10 + 7), iso(s));
  await writeFile(rollout, JSON.stringify({ timestamp: iso(31), type: 'session_meta', payload: { id: THREAD, timestamp: iso(31), cwd: '/w', originator: 'codex', cli_version: '0.141.0', source: 'cli' } }) + '\n'
    + at40(1, 31) + at40(2, 32) + at40(3, 40));
  await ensureJournal('S');
  await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', providerSessionId: THREAD, transcriptPath: rollout, source: 'live',
    turn: { ...turn(3), startedAt: at(30), openedAt: at(40), endedAt: at(48) } });
  const checkpoint = join(mocks.userData, 'archive', 'S.json');
  const turns = join(mocks.userData, 'archive', 'S.turns');
  const request = { locator: { harness: 'codex', providerSessionId: THREAD, roots: [root] }, journal: journalLocator('S'), journalPrimary: true, sessionId: 'S', checkpoint, turns };
  const open = async () => {
    const opened = await openFold(request as never, { live: true });
    try {
      const stored = [];
      for (let index = 0; index * 64 < opened.fold.storedCount; index += 1) stored.push(...(await opened.fold.segment(index)).turns);
      const said = [...stored, ...opened.fold.tail()].map((one) => one.items.flatMap((item) => item.kind === 'message' ? [item.text] : [])[0]);
      await opened.write();
      return { said, generation: opened.fold.generation };
    } finally {
      opened.fold.dispose();
    }
  };
  const first = await open();
  expect(first.said).toEqual(['q1', 'q2', 'q3']);
  const saved = async () => JSON.parse(await readFile(checkpoint, 'utf8')) as { orderedByRan?: true; stored: { count: number; generation: string } };
  const unmarked = async () => { const one = await saved(); delete one.orderedByRan; await writeFile(checkpoint, JSON.stringify(one)); };
  expect((await saved()).stored.count).toBe(3);

  await unmarked();
  expect(await open()).toEqual(first);
  expect((await saved()).orderedByRan).toBe(true);

  // As the earlier fold left it: the message that waited, then the history.
  const segment = join(turns, first.generation, '0.jsonl');
  const [one, two, three] = (await readFile(segment, 'utf8')).trimEnd().split('\n');
  await writeFile(segment, [three!.replace('"seq":2', '"seq":0'), one!.replace('"seq":0', '"seq":1'), two!.replace('"seq":1', '"seq":2')].join('\n') + '\n');
  await unmarked();
  const again = await open();
  expect(again.said).toEqual(['q1', 'q2', 'q3']);
  expect(again.generation).not.toBe(first.generation);
});

it('copied history still in the reducer under a stored message that waited counts too', async () => {
  const checkpoint = (copied: number) => ({ version: FOLD_CHECKPOINT_VERSION, journalResume: {}, stored: { generation: 'g', count: 1 },
    parser: { transcript: { committed: [{ ...turn(1), startedAt: at(copied) }] } } }) as never;
  const store = { read: async () => ({ turns: [{ ...turn(3), seq: 0, startedAt: at(30), openedAt: at(40) }], images: [] }), append: async () => {} };
  expect(await TurnFold.storedOutOfOrder(checkpoint(31), store)).toBe(true);
  expect(await TurnFold.storedOutOfOrder(checkpoint(20), store)).toBe(false);
});
