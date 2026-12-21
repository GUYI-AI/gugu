import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { awaitFact } from '../../../../../tests/support/awaitFact';
import { createPiJsonlSource } from './pi-jsonl';
import { createSessionTimeline } from '../timeline';
import type { RecordEntry } from '../contract';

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
    await awaitFact('the record read', async () => (await timeline.getSnapshot()).turns.length > 0 ? true : undefined);
    const turns = (await timeline.getSnapshot()).turns;
    expect(turns).toHaveLength(1);
    expect(turns[0]!.items.filter(item => item.kind === 'compaction')).toEqual([expect.objectContaining({
      compactionId: 'c1', status: 'completed', preTokens: 120_000, summary: 'The parser keeps two call sites.' })]);
  });
});

it('a person\'s message in a pi record is named by its entry id, the id pi-acp answers the prompt with', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pi-jsonl-'));
  const path = join(root, 'session.jsonl');
  const line = (entry: object) => JSON.stringify(entry) + '\n';
  const at = '2026-11-30T06:00:00.000Z';
  await writeFile(path, line({ type: 'session', version: 3, id: 'pi-session', cwd: root, timestamp: at })
    + line({ type: 'message', id: 'e1a2b3c4', parentId: null, timestamp: at, message: { role: 'user', content: 'hello' } })
    + line({ type: 'message', id: 'f5d6e7a8', parentId: 'e1a2b3c4', timestamp: at,
      message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }], stopReason: 'stop' } }));
  const timeline = await createSessionTimeline(createPiJsonlSource({ harness: 'pi', providerSessionId: path, roots: [root] }), { sessionId: 'pi-session' });
  try {
    await timeline.catchUp();
    const user = (await timeline.getSnapshot({})).turns[0]!.items.find(item => item.kind === 'message' && item.role === 'user');
    expect(user?.id).toMatch(/:message:e1a2b3c4$/);
  } finally { timeline.dispose(); await rm(root, { recursive: true, force: true }); }
});

it('keeps running after a truncated tool block and forwards the next recorded failure detail', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pi-jsonl-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'session.jsonl');
  const timestamp = '2026-11-30T06:00:00.000Z';
  await writeFile(path,
    line({ type: 'session', version: 3, id: 'failure', cwd: root, timestamp })
    + line({ type: 'message', id: 'user', parentId: null, timestamp, message: { role: 'user', content: 'start' } })
    + line({ type: 'message', id: 'cut', parentId: 'user', timestamp, message: {
      role: 'assistant', stopReason: 'length', content: [{ type: 'toolCall', id: 'read', name: 'read' }],
    } })
    + line({ type: 'message', id: 'result', parentId: 'cut', timestamp, message: {
      role: 'toolResult', toolCallId: 'read', isError: true, content: 'tool cut short',
    } })
    + line({ type: 'message', id: 'failed', parentId: 'result', timestamp, message: {
      role: 'assistant', stopReason: 'error', errorMessage: 'Provider rejected the request',
    } }));
  const source = createPiJsonlSource({ harness: 'pi', providerSessionId: path, roots: [root] });
  cleanups.push(() => source.stop());
  const entries: RecordEntry[] = [];
  await source.start({ onEntries: batch => entries.push(...batch), onReset() {} });
  expect(entries.filter(entry => entry.boundary)).toMatchObject([
    { key: 'pi:failed#end', at: Date.parse(timestamp), boundary: {
      kind: 'turn_failed', detail: 'Provider rejected the request',
    } },
  ]);
});

it('ends a turn when Pi wrote the finished reply, not when its model call began', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pi-jsonl-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'session.jsonl');
  const asked = Date.parse('2026-12-20T16:32:00.000Z');
  const called = asked + 20;
  const written = '2026-12-20T16:32:41.000Z';
  await writeFile(path,
    line({ type: 'session', version: 3, id: 'timing', cwd: root, timestamp: new Date(asked).toISOString() })
    + line({ type: 'message', id: 'user', parentId: null, timestamp: new Date(asked).toISOString(), message: { role: 'user', content: 'what can you do?', timestamp: asked } })
    + line({ type: 'message', id: 'reply', parentId: 'user', timestamp: written, message: {
      role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'A long answer.' }], timestamp: called, durationMs: 40_980,
    } }));
  const source = createPiJsonlSource({ harness: 'pi', providerSessionId: path, roots: [root] });
  cleanups.push(() => source.stop());
  const entries: RecordEntry[] = [];
  await source.start({ onEntries: batch => entries.push(...batch), onReset() {} });
  expect(entries.find(entry => entry.event?.kind === 'message' && entry.event.role === 'assistant')).toMatchObject({ at: called });
  expect(entries.filter(entry => entry.boundary)).toMatchObject([{ key: 'pi:reply#end', at: Date.parse(written), boundary: { kind: 'turn_end' } }]);
});
