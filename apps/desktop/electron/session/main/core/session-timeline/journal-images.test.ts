import { appendFile, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { TIMELINE_SEGMENT_TURNS } from '@gugu/session-core/session-record/contract';
import { openFold, readCheckpoint, type FoldRequest } from './fold';

const disposers: Array<() => unknown> = [];
afterEach(async () => { while (disposers.length) await disposers.pop()!(); });

// A screenshot as a tool returns it: long enough to be left in the line it was written in.
const PICTURE = Buffer.from(Array.from({ length: 3000 }, (_, index) => index % 251)).toString('base64');

/** Journal lines of settled turns `from`…`until - 1`; turn 0's tool call returned `PICTURE`. */
function journalLines(from: number, until: number): string {
  const lines: string[] = [];
  for (let seq = from; seq < until; seq += 1) {
    const items: unknown[] = [{ kind: 'message', id: `m${seq}`, seq: 0, role: 'assistant', text: `answer ${seq}` }];
    if (seq === 0) items.push({ kind: 'mcp-tool-call', id: 'shot', seq: 1, toolCallId: 'shot', title: 'screenshot', status: 'completed',
      server: 'browser', tool: 'screenshot', images: [{ mimeType: 'image/png', data: PICTURE }] });
    const turn = { id: `t${seq}`, seq, initiator: 'agent', startedAt: seq * 10 + 1, endedAt: seq * 10 + 2, outcome: { kind: 'done' }, items };
    lines.push(JSON.stringify({ id: `t${seq}`, at: seq * 10 + 1, turn }));
  }
  return lines.join('\n') + '\n';
}

/** A gugu journal of `count` settled turns. */
async function stageJournal(count: number): Promise<FoldRequest> {
  const root = await mkdtemp(join(tmpdir(), 'journal-images-'));
  disposers.push(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'S.jsonl'), journalLines(0, count));
  return { sessionId: 'S', journalPrimary: true, locator: null, checkpoint: join(root, 'checkpoint.json'), turns: join(root, 'turns'),
    journal: { harness: 'gugu', providerSessionId: 'S', roots: [root] } };
}

async function storedText(request: FoldRequest): Promise<string> {
  const [generation] = await readdir(request.turns);
  return readFile(join(request.turns, generation!, (await readdir(join(request.turns, generation!)))[0]!), 'utf8');
}

it('leaves a journal turn\'s tool picture in its line, as a record\'s is: stored as its place, read from the line when shown', async () => {
  const request = await stageJournal(TIMELINE_SEGMENT_TURNS + 2);
  const first = await openFold(request, { live: false });
  try { await first.write(); await first.fold.whenWritten(); } finally { first.fold.dispose(); }
  const checkpoint = (await readCheckpoint(request.checkpoint))!;
  expect(checkpoint.stored.count).toBeGreaterThanOrEqual(TIMELINE_SEGMENT_TURNS);
  // The stored segment names the picture by its place in the journal, and holds none of it.
  const stored = await storedText(request);
  expect(stored).not.toContain(PICTURE.slice(0, 64));
  expect(stored).toContain('"imageRefs"');
  expect(stored).toContain(join(request.journal!.roots[0]!, 'S.jsonl'));
  // Shown again: read back from the journal line, whole.
  const reopened = await openFold(request, { live: false });
  try {
    expect(await reopened.fold.readToolImage('shot', 0)).toEqual({ mimeType: 'image/png', data: PICTURE });
  } finally {
    reopened.fold.dispose();
    await reopened.fold.whenWritten();
  }
});

it('leaves the picture of a journal turn written while the fold is open in its line too', async () => {
  const request = await stageJournal(0);
  const opened = await openFold(request, { live: true });
  disposers.push(async () => { opened.fold.dispose(); await opened.fold.whenWritten(); });
  // Written as the session runs: each turn read whole as it lands, then stored with the segment it settles into.
  await appendFile(join(request.journal!.roots[0]!, 'S.jsonl'), journalLines(0, TIMELINE_SEGMENT_TURNS + 2));
  // The host says when it wrote the journal (`onJournalWritten`): the fold reads on then.
  await opened.fold.catchUp();
  await opened.fold.whenWritten();
  expect(opened.fold.storedCount).toBeGreaterThanOrEqual(TIMELINE_SEGMENT_TURNS);
  const stored = await storedText(request);
  expect(stored).not.toContain(PICTURE.slice(0, 64));
  expect(stored).toContain('"imageRefs"');
  expect(await opened.fold.readToolImage('shot', 0)).toEqual({ mimeType: 'image/png', data: PICTURE });
});
