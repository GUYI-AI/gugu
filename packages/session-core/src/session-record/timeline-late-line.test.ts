import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';

import type { TranscriptTurn } from '../acp/models/turns/turn';
import type { PromptTurn } from '../acp/native-prompt';
import { memoryTurnStore } from './test-support';
import { createSessionTimeline } from './index';
import { createCodexJsonlSource } from './sources/codex-jsonl';
import { createGuguJournalSource } from './sources/gugu-journal';

// A runtime that dies mid-turn (user 119319): its agent writes the turn's end in the record at once, while the host writes
// the turn's line only when the worker restarts (`commitLeftRunningTurns`). The fold reads the record in between.

const THREAD = '01a299c4-5571-7471-9c55-4cfa28f109b0';
const START = Date.UTC(2026, 11, 21, 18, 2, 0);
const disposers: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (disposers.length > 0) await disposers.pop()?.();
});

const at = (second: number) => new Date(START + second * 1000).toISOString();
const line = (second: number, type: string, payload: object) => JSON.stringify({ timestamp: at(second), type, payload });

/** Turn K, done; then turn E, its command still running when the runtime was killed. */
const RECORD = [
  line(0, 'session_meta', { id: THREAD, timestamp: at(0), cwd: '/work', originator: 'gugu', cli_version: '0.179.0' }),
  line(1, 'event_msg', { type: 'task_started', turn_id: 'turn-k' }),
  line(1, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'run K' }] }),
  line(2, 'response_item', { type: 'message', id: 'msg_k1', role: 'assistant', content: [{ type: 'output_text', text: 'K3' }] }),
  line(3, 'event_msg', { type: 'task_complete', turn_id: 'turn-k' }),
  line(10, 'event_msg', { type: 'task_started', turn_id: 'turn-e' }),
  line(10, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'run E' }] }),
  line(12, 'response_item', { type: 'message', id: 'msg_e1', role: 'assistant', content: [{ type: 'output_text', text: 'running E1 to E30' }] }),
];
/** What the agent writes once its runtime is killed: the turn's end, then the command it ran, failed. */
const KILLED = [
  line(20, 'event_msg', { type: 'turn_aborted', turn_id: 'turn-e', reason: 'interrupted' }),
  line(21, 'event_msg', { type: 'item_completed', turn_id: 'turn-e', item: { type: 'CommandExecution', id: 'exec-e', command: ['/bin/bash', '-lc', 'seq 1 30'],
    cwd: 'file:///work', status: 'failed', aggregated_output: 'E1\nE2\n', exit_code: -1 } }),
];

/** The host's turns: each opened by the person's prompt, named by its reference (`@@@turn-identity`). */
const turnOf = (name: string, startedAt: number, user: string, reply: string, outcome: TranscriptTurn['outcome']): TranscriptTurn => ({
  id: `S:source:${name}`, referenceId: `source:${name}`, seq: 0, initiator: 'user', startedAt, endedAt: startedAt + 5000, outcome, items: [
    { kind: 'message', id: `S:source:${name}:user`, seq: 0, role: 'user', text: user },
    { kind: 'message', id: `S:source:${name}:message:${reply}`, seq: 1, role: 'assistant', text: reply },
  ] } as TranscriptTurn);
const K = turnOf('k', START + 1000, 'run K', 'K3', { kind: 'done', reason: 'end_turn' });
const E = turnOf('e', START + 10_000, 'run E', 'running E1 to E30', { kind: 'error', reason: 'process_closed' });
const F = turnOf('f', START + 40_000, 'run F', 'F5', { kind: 'done', reason: 'end_turn' });
const journalLine = (turn: TranscriptTurn) => JSON.stringify({ id: turn.id, at: turn.startedAt, turn }) + '\n';

/** The host's links from the agent's message ids to the turns it ran (`session_prompt_receipts`). */
const links = new Map<string, PromptTurn>([
  ['msg_k1', { turn: K.id, referenceId: K.referenceId!, opened: true }],
  ['msg_e1', { turn: E.id, referenceId: E.referenceId!, opened: true }],
  ['msg_f1', { turn: F.id, referenceId: F.referenceId!, opened: true }],
]);
/** The next turn the host runs, on the restarted worker: still running, so no line of it yet. */
const NEXT = [
  line(40, 'event_msg', { type: 'task_started', turn_id: 'turn-f' }),
  line(40, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'run F' }] }),
  line(42, 'response_item', { type: 'message', id: 'msg_f1', role: 'assistant', content: [{ type: 'output_text', text: 'F5' }] }),
];

async function stage() {
  const root = await mkdtemp(join(tmpdir(), 'late-line-'));
  disposers.push(() => rm(root, { recursive: true, force: true }));
  const day = join(root, 'record', '2026', '12', '21');
  await mkdir(day, { recursive: true });
  const record = join(day, `rollout-2026-12-21T18-02-00-${THREAD}.jsonl`);
  await writeFile(record, RECORD.join('\n') + '\n');
  const journal = join(root, 'journal');
  await mkdir(journal);
  await writeFile(join(journal, 'S.jsonl'), journalLine(K));
  const source = () => createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD, roots: [join(root, 'record')] });
  const lines = () => createGuguJournalSource({ harness: 'gugu', providerSessionId: 'S', roots: [join(root, 'journal')] });
  const store = memoryTurnStore();
  const timeline = await createSessionTimeline(source(), {
    sessionId: 'S', newEpoch: () => 'e', turnStore: store, reopen: () => ({ source: source(), journal: lines() }),
    journal: lines(), promptTurns: { byReceipt: () => [], byNativeId: (native) => links.get(native) },
  });
  disposers.push(() => timeline.dispose());
  return { timeline, store, record, journal: join(journal, 'S.jsonl') };
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 1200));
}

it('a turn whose agent wrote its end before its line was written is drawn once, with its words, when the line comes', async () => {
  const { timeline, record, journal } = await stage();
  await settle();
  // The runtime is killed: its agent ends the turn in the record, the fold reads it; the line comes a second later.
  await appendFile(record, KILLED.join('\n') + '\n');
  await settle();
  await appendFile(journal, journalLine(E));
  await settle();

  const turns = (await timeline.getSnapshot({ limit: 100 })).turns;
  const said = (text: string) => turns.filter((turn) => turn.items.some((item) => item.kind === 'message' && item.role === 'user' && item.text === text));
  expect(said('run E').map((turn) => turn.id)).toEqual([E.id]);
  expect(said('run K').map((turn) => turn.id)).toEqual([K.id]);
  expect(turns.flatMap((turn) => turn.items).filter((item) => item.kind === 'session-notice')).toEqual([]);
});

it('a turn whose line never comes is stored once the host runs a later turn', async () => {
  const { timeline, store, record } = await stage();
  await settle();
  // The runtime is killed and E's line is never written (its commit failed); the restarted worker runs F.
  await appendFile(record, KILLED.join('\n') + '\n');
  await settle();
  await appendFile(record, NEXT.join('\n') + '\n');
  await settle();

  expect([...store.segments.values()].flat().some((one) => one.includes(`"id":"${E.id}"`))).toBe(true);
  const turns = (await timeline.getSnapshot({ limit: 100 })).turns;
  const said = (text: string) => turns.filter((turn) => turn.items.some((item) => item.kind === 'message' && item.role === 'user' && item.text === text));
  expect(said('run E').map((turn) => turn.id)).toEqual([E.id]);
  expect(said('run F').map((turn) => turn.id)).toEqual([F.id]);
});

it('a turn interrupted by a message is drawn once though the record has that message before the turn\'s line is written', async () => {
  const { timeline, record, journal } = await stage();
  await settle();
  // The message is in the record a moment before the interrupted turn ends there; the turn's line follows both.
  await appendFile(record, [...KILLED, ...[
    line(19.9, 'event_msg', { type: 'task_started', turn_id: 'turn-f' }),
    line(19.9, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'run F' }] }),
    line(22, 'response_item', { type: 'message', id: 'msg_f1', role: 'assistant', content: [{ type: 'output_text', text: 'F5' }] }),
  ]].join('\n') + '\n');
  await settle();
  await appendFile(journal, journalLine({ ...E, outcome: { kind: 'cancelled', reason: 'interrupted_for_message' } }));
  await settle();

  const turns = (await timeline.getSnapshot({ limit: 100 })).turns;
  const said = (text: string) => turns.filter((turn) => turn.items.some((item) => item.kind === 'message' && item.role === 'user' && item.text === text));
  expect(said('run E').map((turn) => turn.id)).toEqual([E.id]);
  expect(said('run F').map((turn) => turn.id)).toEqual([F.id]);
});
