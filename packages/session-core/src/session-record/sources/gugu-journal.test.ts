import { createHash } from 'node:crypto';
import { appendFile, copyFile, mkdir, mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises';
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

async function journal() {
  const dir = await mkdtemp(join(tmpdir(), 'move-journal-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const original = join(dir, 'S.jsonl');
  const backup = join(dir, 'legacy', 'S.jsonl');
  await mkdir(join(dir, 'legacy'));
  const first = line('one', 1, [{ kind: 'message', text: '汉'.repeat(90_000) }]);
  const next = line('two', 2, []);
  await writeFile(original, first);
  const { ino, size, mtimeMs } = await stat(original);
  const v1 = { data: { version: 1, path: original, tail: { ino, size, mtimeMs, lineOffset: size } }, fingerprint: 'v1' };
  async function read(root: string, saved?: SessionRecordResume) {
    const source = createGuguJournalSource({ harness: 'gugu', providerSessionId: 'S', roots: [root],
      legacyJournal: { original, backup } }, { tailDriver: 'external' });
    cleanups.push(() => source.stop());
    const keys: string[] = [];
    await source.start({ onEntries: entries => keys.push(...entries.map(e => e.key)), onReset: () => { keys.push('reset'); } }, saved);
    return { source, keys, point: (await source.resumePoint!())! };
  }
  const account = join(dir, 'account');
  await mkdir(account);
  return { dir, account, original, backup, current: join(account, 'S.jsonl'), v1, first, next, read };
}

it.each(['move', 'copy'])('upgrades a v1 cursor on %s and carries it across a second move without the old tree', async mode => {
  const { dir, account, original, backup, current, v1, first, next, read } = await journal();
  if (mode === 'move') await rename(original, current);
  else { await rename(original, backup); await copyFile(backup, current); }
  await appendFile(current, next);
  const { keys, point } = await read(account, v1);
  expect(keys).toEqual(mode === 'move' ? ['reset', 'gugu:one', 'gugu:two'] : ['gugu:two']);
  expect(point.data).toEqual({ version: 2, file: 'S.jsonl', lineOffset: Buffer.byteLength(first + next) });
  expect(JSON.stringify(point)).not.toContain(dir);
  if (mode === 'copy') await rm(backup);
  const moved = join(dir, 'moved');
  await mkdir(moved);
  await copyFile(current, join(moved, 'S.jsonl'));
  expect((await read(moved, point)).keys).toEqual([]);
  // A replacement that keeps the length and ending can still differ in the middle.
  await writeFile(current, first.replace('汉', '字') + next);
  expect((await read(account, point)).keys).toEqual(['reset', 'gugu:one', 'gugu:two']);
});

it('never trusts a migrated offset without the original prefix, even when a valid tail follows it', async () => {
  const { account, original, backup, current, v1, first, next, read } = await journal();
  await rename(original, backup);
  await writeFile(current, first.replace('one', 'bad') + next);
  expect((await read(account, v1)).keys).toEqual(['reset', 'gugu:bad', 'gugu:two']);
  await rm(backup);
  await writeFile(current, first + next);
  expect((await read(account, v1)).keys).toEqual(['reset', 'gugu:one', 'gugu:two']);
});

it('hashes only through the last newline, including after a live append split across reads', async () => {
  const { dir, original, first, next, read } = await journal();
  const { source, point } = await read(dir);
  await appendFile(original, next.slice(0, -1));
  await source.catchUp!();
  expect(await source.resumePoint!()).toEqual(point);
  await appendFile(original, '\n');
  await source.catchUp!();
  const after = (await source.resumePoint!())!;
  expect((await read(dir, point)).keys).toEqual(['gugu:two']);
  expect((await read(dir, after)).keys).toEqual([]);
  await writeFile(original, first);
  expect((await read(dir, after)).keys).toEqual(['reset', 'gugu:one']);
});

it('fingerprints the exact complete input, including blank lines and CRLF, and resets on truncation', async () => {
  const { dir, first, original, next, read } = await journal();
  const complete = '  \r\n' + first.trimEnd() + '\r\n\n';
  await writeFile(original, complete + next.slice(0, -1));
  const { point, source } = await read(dir);
  expect(point.fingerprint).toBe(createHash('sha256').update(complete).digest('hex'));
  await appendFile(original, '\n');
  await source.catchUp!();
  expect((await source.resumePoint!())?.fingerprint).toBe(createHash('sha256').update(complete + next).digest('hex'));
  await writeFile(original, '');
  await source.catchUp!();
  const empty = (await source.resumePoint!())!;
  expect(empty.fingerprint).toBe(createHash('sha256').digest('hex'));
  expect((await read(dir, empty)).keys).toEqual([]);
});
