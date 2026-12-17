import { appendFile, copyFile, mkdir, mkdtemp, stat, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { transcriptTurnSchema } from '../../acp/models/turns/turn';
import type { RecordEntry, SessionRecordResume } from '../contract';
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

it('rebuilds v1 once and carries only the complete-line offset across a move', async () => {
  const root = await mkdtemp(join(tmpdir(), 'move-journal-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'S.jsonl');
  const first = line('one', 1, [{ kind: 'message', text: '汉'.repeat(90_000) }]);
  const next = line('two', 2, []);
  const read = async (dir: string, resume: SessionRecordResume) => {
    const source = createGuguJournalSource({ harness: 'gugu', providerSessionId: 'S', roots: [dir] }, { tailDriver: 'external' });
    cleanups.push(() => source.stop());
    const keys: string[] = [];
    await source.start({ onEntries: entries => keys.push(...entries.map(e => e.key)), onReset: () => { keys.push('reset'); } }, resume);
    return { keys, point: await source.resumePoint!(), stamp: await source.stamp!() };
  };
  await writeFile(file, first + next.slice(0, -1));
  const { ino, size, mtimeMs } = await stat(file);
  const v1 = { data: { version: 1, path: file, tail: { ino, size, mtimeMs, lineOffset: size } }, fingerprint: 'v1' };
  const { keys, point } = await read(root, v1);
  expect(keys).toEqual(['reset', 'gugu:one']);
  expect(point!.data).toEqual({ version: 3, file: 'S.jsonl', lineOffset: Buffer.byteLength(first), mark: expect.any(String) });
  expect(JSON.stringify(point)).not.toContain(root);
  const moved = join(root, 'account');
  await mkdir(moved);
  await copyFile(file, join(moved, 'S.jsonl'));
  await appendFile(join(moved, 'S.jsonl'), '\n');
  expect((await read(moved, point!)).keys).toEqual(['gugu:two']);
  await writeFile(file, next);
  expect((await read(root, point!)).keys).toEqual(['reset', 'gugu:two']);
  await rm(file);
  const absent = await read(root, point!);
  expect(absent).toMatchObject({ keys: ['reset'], point: { data: { lineOffset: 0 } }, stamp: null });
  await writeFile(file, next);
  expect((await read(root, absent.point!)).keys).toEqual(['gugu:two']);
});

it('does not go on from a point in a journal rewritten with other lines before it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rewritten-journal-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'S.jsonl');
  const read = async (resume?: SessionRecordResume) => {
    const source = createGuguJournalSource({ harness: 'gugu', providerSessionId: 'S', roots: [root] }, { tailDriver: 'external' });
    cleanups.push(() => source.stop());
    const keys: string[] = [];
    await source.start({ onEntries: entries => keys.push(...entries.map(e => e.key)), onReset: () => { keys.push('reset'); } }, resume);
    return { keys, point: await source.resumePoint!() };
  };
  await writeFile(file, line('one', 1, []) + line('two', 2, []));
  const { point } = await read();
  // Rewritten (a revert, a merge): other lines, longer than the point's offset, under the same name. Nothing tells the
  // point it is stale but the bytes before it.
  await writeFile(file, line('zero', 0, [{ kind: 'message', text: 'earlier' }]) + line('one', 1, []) + line('two', 2, []));
  expect((await read(point!)).keys).toEqual(['reset', 'gugu:zero', 'gugu:one', 'gugu:two']);
  // The same journal, copied elsewhere and grown, still goes on from it.
  await writeFile(file, line('one', 1, []) + line('two', 2, []) + line('three', 3, []));
  expect((await read(point!)).keys).toEqual(['gugu:three']);
});
