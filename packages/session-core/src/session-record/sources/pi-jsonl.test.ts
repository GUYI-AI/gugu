import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { awaitFact } from '../../../../../tests/support/awaitFact';
import { createPiJsonlSource } from './pi-jsonl';
import { createSessionTimeline } from '../timeline';

const SESSION = '0e8f6a52-3c1d-4b7e-9a10-6f2d5c8b4e31';
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

/** pi `docs/session-format.md` lines; the compaction entry as `docs/compaction.md` `CompactionEntry` gives it. */
const line = (value: Record<string, unknown>) => JSON.stringify(value) + '\n';

describe('a pi record with a compaction', () => {
  it('reads the compaction entry as a completed compaction with its summary, inside the turn it happened in', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pi-jsonl-'));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    await mkdir(join(root, '--work--'), { recursive: true });
    await writeFile(join(root, '--work--', `2026-11-30T10-00-00-000Z_${SESSION}.jsonl`),
      line({ type: 'session', version: 3, id: SESSION, timestamp: '2026-11-30T10:00:00.000Z', cwd: '/work' })
      + line({ type: 'message', id: 'u1', parentId: null, timestamp: '2026-11-30T10:00:01.000Z', message: { role: 'user', content: 'refactor the parser', timestamp: 1 } })
      + line({ type: 'message', id: 'a1', parentId: 'u1', timestamp: '2026-11-30T10:00:02.000Z', message: { role: 'assistant', content: [{ type: 'toolCall', id: 't1', name: 'read', arguments: { path: 'a.ts' } }], stopReason: 'toolUse', timestamp: 2 } })
      + line({ type: 'message', id: 'r1', parentId: 'a1', timestamp: '2026-11-30T10:00:03.000Z', message: { role: 'toolResult', toolCallId: 't1', toolName: 'read', content: [{ type: 'text', text: 'a.ts' }], isError: false, timestamp: 3 } })
      + line({ type: 'compaction', id: 'c1', parentId: 'r1', timestamp: '2026-11-30T10:00:04.000Z', summary: 'The parser keeps two call sites.', firstKeptEntryId: 'u1', tokensBefore: 120_000 })
      + line({ type: 'message', id: 'a2', parentId: 'c1', timestamp: '2026-11-30T10:00:05.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Continuing' }], stopReason: 'stop', timestamp: 5 } }));
    const timeline = await createSessionTimeline(createPiJsonlSource({ harness: 'pi', providerSessionId: SESSION, roots: [root] }), { sessionId: 'pi-compaction' });
    cleanups.push(() => timeline.dispose());
    await awaitFact('the record read', () => timeline.getSnapshot().turns.length > 0 ? true : undefined);
    const turns = timeline.getSnapshot().turns;
    expect(turns).toHaveLength(1);
    expect(turns[0]!.items.filter(item => item.kind === 'compaction')).toEqual([expect.objectContaining({
      compactionId: 'c1', status: 'completed', preTokens: 120_000, summary: 'The parser keeps two call sites.' })]);
  });
});
