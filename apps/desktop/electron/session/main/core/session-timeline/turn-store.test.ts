import { appendFile, mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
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

// 12-17: one write per turn was slower than a fold reads turns, and the turns waiting for their segment's write were
// held: a 1 GB record's first read ended with ~6,500 turns, 400 MB, queued.
it('appends a segment in a write per few MB, not a write per turn; a line as long as that goes alone, all read back as appended', async () => {
  const { dir, store: turns } = await store();
  const handleProto = Object.getPrototypeOf(await open(join(dir, 'probe'), 'w').then(async (one) => { await one.close(); return one; })) as { write: (...args: unknown[]) => Promise<unknown> };
  const write = vi.spyOn(handleProto, 'write');
  disposers.push(() => write.mockRestore());
  const small = Array.from({ length: 64 }, (_, seq) => turn(seq, `turn ${seq}`));
  await turns.append('g', 0, { turns: small, images: [['m0', []], ['m1', []]] });
  expect(write).toHaveBeenCalledTimes(1);

  write.mockClear();
  const long = 'x'.repeat(5 * 2 ** 20);
  await turns.append('g', 1, { turns: [turn(64, 'before'), turn(65, long), turn(66, 'after')], images: [] });
  expect(write).toHaveBeenCalledTimes(3);
  expect(texts((await turns.read('g', 0)).turns)).toEqual(small.map((one) => [one.seq, `turn ${one.seq}`]));
  expect(texts((await turns.read('g', 1)).turns)).toEqual([[64, 'before'], [65, long], [66, 'after']]);
});
