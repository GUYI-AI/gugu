import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getHeapStatistics, setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterEach, expect, it } from 'vitest';
import { openFold, type FoldRequest, type OpenedFold } from './fold';

// A real collection between steps: what is still held after it is what the fold keeps.
setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;
const heldMb = () => { gc(); gc(); return getHeapStatistics().used_heap_size / 2 ** 20; };

const disposers: Array<() => unknown> = [];
afterEach(async () => { while (disposers.length) await disposers.pop()!(); });

/** A gugu journal of `count` settled turns, each an answer of `bytes` letters: `count * bytes` of text in all. */
async function stageJournal(root: string, id: string, count: number, bytes: number): Promise<FoldRequest> {
  const lines: string[] = [];
  for (let seq = 0; seq < count; seq += 1) {
    const turn = { id: `${id}-${seq}`, seq, initiator: 'agent', startedAt: seq * 10 + 1, endedAt: seq * 10 + 2, outcome: { kind: 'done' },
      items: [{ kind: 'message', id: `${id}-m${seq}`, seq: 0, role: 'assistant', text: `${seq} `.padEnd(bytes, 'x') }] };
    lines.push(JSON.stringify({ id: `${id}-${seq}`, at: seq * 10 + 1, turn }));
  }
  await writeFile(join(root, `${id}.jsonl`), lines.join('\n') + '\n');
  return { sessionId: id, journalPrimary: true, locator: null, checkpoint: join(root, `${id}.checkpoint.json`), turns: join(root, `${id}.turns`),
    journal: { harness: 'gugu', providerSessionId: id, roots: [root] } };
}

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'fold-heap-'));
  disposers.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function keep(opened: OpenedFold): OpenedFold {
  disposers.push(async () => { opened.fold.dispose(); await opened.fold.whenWritten(); });
  return opened;
}

it('keeps only the tail of live folds: ten large journals open at once hold what one small one holds', async () => {
  const dir = await root();
  const before = heldMb();
  // 10 journals of 2…20 MB: 110 MB of turns in all.
  for (let index = 1; index <= 10; index += 1) {
    const opened = keep(await openFold(await stageJournal(dir, `s${index}`, 64 * index, 32 * 1024), { live: true }));
    await opened.write();
    await opened.fold.whenWritten();
    // The last turn stays in the tail: the journal may still fill it in.
    expect(opened.fold.storedCount).toBe(64 * index - 1);
  }
  expect(heldMb() - before).toBeLessThan(16);
}, 120_000);

it('lets go of the turns once the store fails: what is kept of the failure is its text', async () => {
  const dir = await root();
  // One segment of large turns, 32 MB: what a write of it fails with is the first failure. Journal turns not written are
  // held as their skeletons (read back from the journal), so the fold itself holds little of them.
  const request = await stageJournal(dir, 'failing', 64, 512 * 1024);
  // A store path no file can have: every write throws in the fold's own frames (as the path that carried the first
  // failure here did), so the error's stack reaches what those frames held.
  request.turns += '\0';
  const failures: unknown[] = [];
  const before = heldMb();
  const opened = keep(await openFold(request, { live: true, onError: (error) => { failures.push(String(error)); } }));
  await opened.write().catch(() => {});
  await opened.fold.whenWritten();
  expect(failures.join('\n')).toMatch(/ERR_INVALID_ARG_VALUE|null bytes/);
  expect(heldMb() - before).toBeLessThan(8);
}, 120_000);
