import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { TranscriptTurn } from '@gugu/session-core/acp';
import { createTurnStore } from './turn-store';

const disposers: Array<() => unknown> = [];
afterEach(async () => { while (disposers.length) await disposers.pop()!(); });

async function store() {
  const dir = await mkdtemp(join(tmpdir(), 'turn-store-'));
  disposers.push(() => rm(dir, { recursive: true, force: true }));
  return { dir, store: createTurnStore(dir) };
}

const turn = (seq: number, text: string) => ({ id: `t${seq}`, seq, initiator: 'agent', startedAt: seq, endedAt: seq + 1, outcome: { kind: 'done' },
  items: [{ kind: 'message', id: `m${seq}`, seq: 0, role: 'assistant', text }] }) as unknown as TranscriptTurn;
const texts = (turns: readonly TranscriptTurn[]) => turns.map((one) => [one.seq, (one.items[0] as { text: string }).text]);

it('reads a segment as appended: a turn written again at its place, and an item\'s pictures, replace the earlier ones', async () => {
  const { store: turns } = await store();
  await turns.append('g', 0, { turns: [turn(0, 'a'), turn(1, 'b')], images: [['m0', []]] });
  await turns.append('g', 0, { turns: [turn(2, 'c')], images: [] });
  await turns.append('g', 0, { turns: [turn(1, 'b again')], images: [['m0', [{ path: 'r', start: 1, bytes: 2 } as never]]] });
  const read = await turns.read('g', 0);
  expect(texts(read.turns)).toEqual([[0, 'a'], [1, 'b again'], [2, 'c']]);
  expect(read.images).toEqual([['m0', [{ path: 'r', start: 1, bytes: 2 }]]]);
});

it('leaves out a last line an append did not finish, and the next append removes it', async () => {
  const { dir, store: turns } = await store();
  await turns.append('g', 0, { turns: [turn(0, 'a')], images: [] });
  // What a write cut short leaves: a line without its newline.
  const file = join(dir, 'g', '0.jsonl');
  await appendFile(file, JSON.stringify({ turn: turn(1, 'cut') }).slice(0, 40));
  expect(texts((await turns.read('g', 0)).turns)).toEqual([[0, 'a']]);
  await turns.append('g', 0, { turns: [turn(1, 'b')], images: [] });
  expect(texts((await turns.read('g', 0)).turns)).toEqual([[0, 'a'], [1, 'b']]);
  expect((await readFile(file, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line).turn.seq)).toEqual([0, 1]);
});

it('reads a line longer than one read, whole', async () => {
  const { store: turns } = await store();
  const long = 'x'.repeat(3 * 2 ** 20 + 17);
  await turns.append('g', 0, { turns: [turn(0, long), turn(1, 'after')], images: [] });
  expect(texts((await turns.read('g', 0)).turns)).toEqual([[0, long], [1, 'after']]);
});
