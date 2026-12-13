import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { transcriptTurnSchema } from '../../acp/models/turns/turn';
import type { RecordEntry } from '../contract';
import { createGuguJournalSource } from './gugu-journal';

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

const line = (id: string, at: number, items: object[]) =>
  JSON.stringify({ id, at, turn: { id, seq: 0, initiator: 'agent', startedAt: at, items, outcome: { kind: 'done' } } }) + '\n';
// What a journal written before 2026-12-02 holds: the retired "name was already in use" notice.
const renamed = (turn: string) => ({
  kind: 'session-notice', id: `${turn}:session-notice:agent-renamed`, seq: 0, code: 'agent-renamed',
  detail: '"OpenCode 1" had already been used', previousValue: 'OpenCode 1', effectiveValue: 'OpenCode 8',
});
const modelUnavailable = (turn: string) => ({
  kind: 'session-notice', id: `${turn}:session-notice:model-unavailable`, seq: 1, code: 'model-unavailable', detail: 'gone',
});

it('a stored journal with a retired notice reads, without that notice', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gugu-journal-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'S.jsonl'),
    line('t1~notices', 1_000, [renamed('t1')])
    + line('t2~notices', 2_000, [renamed('t2'), modelUnavailable('t2')]));
  const source = createGuguJournalSource({ harness: 'gugu', providerSessionId: 'S', roots: [root] });
  cleanups.push(() => source.stop());
  const entries: RecordEntry[] = [];
  // `start` returns once the first whole read has been handed to onEntries.
  await source.start({ onEntries: (batch) => entries.push(...batch), onReset: () => {} });
  const turns = entries.flatMap((entry) => entry.committed ? [entry.committed] : []);
  // The turn that held only the retired notice is gone; the other keeps its live notice.
  expect(turns.map((turn) => turn.items.map((item) => item.kind === 'session-notice' ? item.code : item.kind))).toEqual([['model-unavailable']]);
  for (const turn of turns) expect(transcriptTurnSchema.safeParse(turn).success).toBe(true);
});

it('a named turn keeps its own id; an unnamed one goes by its line id', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gugu-journal-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const named = { id: 'S:source:r1', referenceId: 'source:r1', seq: 0, initiator: 'user', startedAt: 1_000, items: [], outcome: { kind: 'done' } };
  const counted = { id: 'S:turn:0', seq: 1, initiator: 'agent', startedAt: 2_000, items: [], outcome: { kind: 'done' } };
  await writeFile(join(root, 'S.jsonl'),
    JSON.stringify({ id: 'S:source:r1@1000', at: 1_000, turn: named }) + '\n'
    + JSON.stringify({ id: 'S:turn:0@2000', at: 2_000, turn: counted }) + '\n');
  const source = createGuguJournalSource({ harness: 'gugu', providerSessionId: 'S', roots: [root] });
  cleanups.push(() => source.stop());
  const entries: RecordEntry[] = [];
  await source.start({ onEntries: (batch) => entries.push(...batch), onReset: () => {} });
  // The running turn, its settled copy and an owner notification sent from it name it alike (`sourceTurnId`).
  expect(entries.map((entry) => entry.committed?.id)).toEqual(['S:source:r1', 'S:turn:0@2000']);
});
