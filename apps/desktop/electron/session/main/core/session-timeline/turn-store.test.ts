import { appendFile, mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { TranscriptTurn } from '@gugu/session-core/acp';
import { TurnDirectory } from './turn-directory';
import { createTurnStore, type TurnStore } from './turn-store';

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

const lines = (...turns: TranscriptTurn[]) => ({ turns: turns.map((one) => ({ turn: one })), images: [] });
const read = async (turns: TurnStore, from: number, to: number) => texts((await turns.read('g', from, to)).map((one) => one.turn));

it('reads turns as appended: one written again at its place, and an item\'s pictures, replace the earlier ones', async () => {
  const { store: turns } = await store();
  await turns.append('g', 0, { ...lines(turn(0, 'a'), turn(1, 'b')), images: [['m0', []]] });
  await turns.append('g', 0, lines(turn(2, 'c')));
  await turns.append('g', 0, { ...lines(turn(1, 'b again')), images: [['m0', [{ path: 'r', start: 1, bytes: 2 } as never]]] });
  expect(await read(turns, 0, 64)).toEqual([[0, 'a'], [1, 'b again'], [2, 'c']]);
  expect(await turns.pictures('g', 0, 'm0')).toEqual([{ path: 'r', start: 1, bytes: 2 }]);
});

it('leaves out a last line an append did not finish, and the next append removes it', async () => {
  const { dir, store: turns } = await store();
  await turns.append('g', 0, lines(turn(0, 'a')));
  // What a write cut short leaves: a line without its newline.
  const file = join(dir, 'g', '0.jsonl');
  await appendFile(file, JSON.stringify({ turn: turn(1, 'cut') }).slice(0, 40));
  expect(await read(turns, 0, 64)).toEqual([[0, 'a']]);
  expect(await read(createTurnStore(dir), 0, 64)).toEqual([[0, 'a']]);
  await turns.append('g', 0, lines(turn(1, 'b')));
  expect(await read(turns, 0, 64)).toEqual([[0, 'a'], [1, 'b']]);
  expect((await readFile(file, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line).turn.seq)).toEqual([0, 1]);
});

it('reads a line longer than one read, whole', async () => {
  const { dir, store: turns } = await store();
  const long = 'x'.repeat(3 * 2 ** 20 + 17);
  await turns.append('g', 0, lines(turn(0, long), turn(1, 'after')));
  expect(await read(turns, 0, 64)).toEqual([[0, long], [1, 'after']]);
  // The same without the directory: read from the file.
  await rm(join(dir, 'g', 'directory-1.sqlite'));
  expect(await read(createTurnStore(dir), 0, 64)).toEqual([[0, long], [1, 'after']]);
});

// 12-17: one write per turn was slower than a fold reads turns, and the turns waiting for their segment's write were
// held: a 1 GB record's first read ended with ~6,500 turns, 400 MB, queued.
it('appends a segment in a write per few MB, not a write per turn; a line as long as that goes alone, all read back as appended', async () => {
  const { dir, store: turns } = await store();
  const handleProto = Object.getPrototypeOf(await open(join(dir, 'probe'), 'w').then(async (one) => { await one.close(); return one; })) as { write: (...args: unknown[]) => Promise<unknown> };
  const write = vi.spyOn(handleProto, 'write');
  disposers.push(() => write.mockRestore());
  const small = Array.from({ length: 64 }, (_, seq) => turn(seq, `turn ${seq}`));
  await turns.append('g', 0, { ...lines(...small), images: [['m0', []], ['m1', []]] });
  expect(write).toHaveBeenCalledTimes(1);

  write.mockClear();
  const long = 'x'.repeat(5 * 2 ** 20);
  await turns.append('g', 1, lines(turn(64, 'before'), turn(65, long), turn(66, 'after')));
  expect(write).toHaveBeenCalledTimes(3);
  expect(await read(turns, 0, 64)).toEqual(small.map((one) => [one.seq, `turn ${one.seq}`]));
  expect(await read(turns, 64, 128)).toEqual([[64, 'before'], [65, long], [66, 'after']]);
});

/** The bytes read from segment files, by what asked for them. */
async function reads() {
  const probe = await mkdtemp(join(tmpdir(), 'turn-store-probe-'));
  disposers.push(() => rm(probe, { recursive: true, force: true }));
  const handle = await open(join(probe, 'probe'), 'w');
  const proto = Object.getPrototypeOf(handle) as { read: (...args: unknown[]) => Promise<{ bytesRead: number }> };
  await handle.close();
  const original = proto.read;
  let bytes = 0;
  const spy = vi.spyOn(proto, 'read').mockImplementation(async function (this: unknown, ...args: unknown[]) {
    const out = await original.apply(this, args);
    bytes += out.bytesRead;
    return out;
  });
  disposers.push(() => spy.mockRestore());
  return async (run: () => Promise<unknown>) => { bytes = 0; await run(); return bytes; };
}

const person = (seq: number) => ({ id: `t${seq}`, seq, initiator: 'user', startedAt: seq * 1000, endedAt: seq * 1000 + 1, outcome: { kind: 'done' },
  items: [{ kind: 'message', id: `input-${String(seq).padStart(20, '0')}`, seq: 0, role: 'user', text: `question ${String(seq).padStart(6, '0')}` },
    { kind: 'message', id: `m${seq}`, seq: 1, role: 'assistant', text: 'x'.repeat(2000) }] }) as unknown as TranscriptTurn;

// @@@turn-directory: what an operation reads is what it returns, however long the session is.
it('a page, a turn by name and an input\'s echo read the same bytes of a session of 10,000 turns as of one of 100', async () => {
  const measure = await reads();
  const cost: Record<string, number>[] = [];
  for (const count of [100, 10_000]) {
    const { dir, store: writing } = await store();
    for (let segment = 0; segment * 64 < count; segment += 1) {
      await writing.append('g', segment, lines(...Array.from({ length: Math.min(64, count - segment * 64) }, (_, at) => person(segment * 64 + at))));
    }
    // Another process's store: nothing of the session is in memory.
    const turns = createTurnStore(dir);
    cost.push({
      page: await measure(async () => { expect(await turns.read('g', count - 16, count)).toHaveLength(16); }),
      named: await measure(async () => {
        const seq = await turns.find('g', `input-${String(count - 40).padStart(20, '0')}`, count);
        expect(seq).toBe(count - 40);
        await turns.read('g', seq!, seq! + 1);
      }),
      echo: await measure(async () => {
        expect(await turns.echoes('g', { id: `input-${String(count - 70).padStart(20, '0')}`, sources: [] }, Math.max(0, count - 128), count)).toMatchObject([{ seq: count - 70, turn: `t${count - 70}` }]);
      }),
      outline: await measure(async () => { expect(await turns.outline('g', count - 64, count)).toHaveLength(64); }),
    });
  }
  // The turns' numbers are longer in the longer session, by a few characters a turn.
  for (const [what, bytes] of Object.entries(cost[1]!)) expect([what, Math.abs(bytes - cost[0]![what]!) <= 16 * 32]).toEqual([what, true]);
  expect(cost[1]).toMatchObject({ echo: 0, outline: 0 });
}, 180_000);

it('reads on what an older build wrote: a file without a directory, and lines added after it', async () => {
  const { dir, store: turns } = await store();
  const file = join(dir, 'g', '0.jsonl');
  await mkdir(join(dir, 'g'));
  await writeFile(file, `${JSON.stringify({ turn: person(0) })}\n`);
  expect(await turns.echoes('g', { id: 'input-00000000000000000000', sources: [] }, 0, 64)).toMatchObject([{ seq: 0, native: false }]);
  // An older build goes on with the same file (a downgrade), and this one reads it again.
  await appendFile(file, `${JSON.stringify({ turn: person(1) })}\n${JSON.stringify({ turn: turn(0, 'written again') })}\n`);
  const again = createTurnStore(dir);
  expect((await again.read('g', 0, 64)).map((one) => one.turn.id)).toEqual(['t0', 't1']);
  expect(await read(again, 0, 1)).toEqual([[0, 'written again']]);
  expect(await again.echoes('g', { id: 'input-00000000000000000000', sources: [] }, 0, 64)).toEqual([]);
  await again.append('g', 0, lines(turn(2, 'c')));
  expect(await read(again, 2, 3)).toEqual([[2, 'c']]);
});

it('makes a damaged directory again from the segment files', async () => {
  const { dir, store: turns } = await store();
  await turns.append('g', 0, lines(turn(0, 'a'), turn(1, 'b')));
  await writeFile(join(dir, 'g', 'directory-1.sqlite'), 'not a database, and long enough to be read as one'.repeat(100));
  expect(await read(createTurnStore(dir), 0, 64)).toEqual([[0, 'a'], [1, 'b']]);
});

it.each(['deleted', 'garbled'])('answers whole from a directory %s under it, whatever is asked first', async (damage) => {
  const { dir, store: turns } = await store();
  const file = join(dir, 'g', 'directory-1.sqlite');
  const input = { id: 'input-00000000000000000000', sources: [] };
  await turns.append('g', 0, lines(person(0), ...Array.from({ length: 63 }, (_, n) => turn(n + 1, `t${n + 1}`))));
  await turns.append('g', 1, { turns: [{ turn: turn(64, 'last') }], images: [['m64', [{ path: 'r', start: 1, bytes: 2 } as never]]] });
  const asked = [
    () => read(turns, 0, 65), () => turns.outline('g', 0, 65), () => turns.began('g', 0), () => turns.find('g', 't5', 65),
    () => turns.echoes('g', input, 0, 65), () => turns.pictures('g', 64, 'm64'),
    async () => { await turns.cover('g', 65); return new TurnDirectory(join(dir, 'g')).since(null, 0).written.length; },
  ];
  for (const ask of asked) {
    const before = await ask();
    expect(before).toBeTruthy();
    if (damage === 'deleted') await rm(file); else await writeFile(file, Buffer.alloc(8192, 7));
    expect(await ask()).toEqual(before);
  }
  // Several at once, and one that writes on.
  await rm(file);
  await Promise.all([...asked.map((ask) => ask()), turns.append('g', 1, lines(turn(65, 'after')))]);
  expect((await read(turns, 0, 66)).length).toBe(66);
});

it('knows an input in a stored turn by its id or by all of its sources, and by whose word', async () => {
  const { store: turns } = await store();
  const one = person(0);
  await turns.append('g', 0, { turns: [{ turn: one, native: [{ id: 'msg_gugu_0123456789abcdef01:text:user', sources: ['s1', 's2'] }] }], images: [] });
  expect(await turns.echoes('g', { id: '0123456789abcdef01', sources: [] }, 0, 64)).toMatchObject([{ native: true, turn: 't0' }]);
  expect(await turns.echoes('g', { id: 'x', sources: ['s1', 's2'] }, 0, 64)).toMatchObject([{ native: true }]);
  expect(await turns.echoes('g', { id: 'x', sources: ['s1', 's3'] }, 0, 64)).toEqual([]);
  // What the turn draws is there too, as the host's word.
  expect(await turns.echoes('g', { id: 'input-00000000000000000000', sources: [] }, 0, 64)).toMatchObject([{ native: false }]);
});
