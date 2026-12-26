import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { awaitFact } from '../../../../../tests/support/awaitFact';
import { createPiJsonlSource } from './pi-jsonl';
import { createSessionTimeline } from '../timeline';
import type { RecordEntry, TimelineTurnStore } from '../contract';
import { memoryTurnStore } from '../test-support';
import type { FoldCheckpoint } from '../turn-fold';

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

describe('a reply Pi tried again for', () => {
  const at = (second: number) => new Date(Date.parse('2026-12-20T16:32:00.000Z') + second * 1000).toISOString();
  const said = (id: string, parentId: string | null, second: number, message: Record<string, unknown>) =>
    line({ type: 'message', id, parentId, timestamp: at(second), message });
  const asked = said('u1', null, 0, { role: 'user', content: 'draw the chart' });
  const broke = (id: string, parentId: string, second: number) =>
    said(id, parentId, second, { role: 'assistant', content: [], stopReason: 'error', errorMessage: 'Stream ended without finish_reason' });

  async function turnsOf(...entries: string[]) {
    const root = await mkdtemp(join(tmpdir(), 'pi-jsonl-'));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const path = join(root, 'session.jsonl');
    await writeFile(path, line({ type: 'session', version: 3, id: 'retried', cwd: root, timestamp: at(0) }) + entries.join(''));
    const timeline = await createSessionTimeline(createPiJsonlSource({ harness: 'pi', providerSessionId: path, roots: [root] }), { sessionId: 'retried' });
    cleanups.push(() => timeline.dispose());
    await timeline.catchUp();
    return (await timeline.getSnapshot()).turns;
  }

  it('is one finished turn, with no failure left in it', async () => {
    const turns = await turnsOf(asked, broke('f1', 'u1', 5),
      said('a1', 'f1', 9, { role: 'assistant', content: [{ type: 'text', text: 'Here it is' }], stopReason: 'stop' }));
    expect(turns).toHaveLength(1);
    expect(turns[0]!.outcome).toEqual({ kind: 'done', reason: 'end_turn' });
  });

  it('goes on with a tool the same way', async () => {
    const turns = await turnsOf(asked, broke('f1', 'u1', 5),
      said('a1', 'f1', 9, { role: 'assistant', content: [{ type: 'toolCall', id: 't1', name: 'read', arguments: {} }], stopReason: 'toolUse' }),
      said('r1', 'a1', 10, { role: 'toolResult', toolCallId: 't1', content: 'rows' }),
      said('a2', 'r1', 12, { role: 'assistant', content: [{ type: 'text', text: 'Here it is' }], stopReason: 'stop' }));
    expect(turns).toHaveLength(1);
    expect(turns[0]!.outcome).toEqual({ kind: 'done', reason: 'end_turn' });
  });

  it('fails once when every try failed', async () => {
    const turns = await turnsOf(asked, broke('f1', 'u1', 5), broke('f2', 'f1', 9), broke('f3', 'f2', 15));
    expect(turns.map((turn) => turn.outcome)).toEqual([expect.objectContaining({ kind: 'error', detail: 'Stream ended without finish_reason', replyCut: true })]);
  });

  it('is said to be cut off when the connection dropped, and only then', async () => {
    const failed = async (errorMessage: string) => (await turnsOf(asked, said('f1', 'u1', 5, { role: 'assistant', content: [{ type: 'text', text: 'Half' }], stopReason: 'error', errorMessage })))[0]!.outcome;
    for (const words of ['terminated', 'terminated: other side closed (UND_ERR_SOCKET)', 'terminated: read ECONNRESET']) expect(await failed(words)).toMatchObject({ detail: words, replyCut: true });
    for (const words of ['terminated: this account broke the rules', 'terminated: ERROR', 'terminated: account EXPIRED']) expect(await failed(words)).not.toHaveProperty('replyCut');
    expect(await failed('Your account was terminated')).not.toHaveProperty('replyCut');
    expect(await failed('fetch failed')).not.toHaveProperty('replyCut');
  });

  it('keeps the words of a provider that refused', async () => {
    const turns = await turnsOf(asked, said('f1', 'u1', 5, { role: 'assistant', content: [], stopReason: 'error', errorMessage: 'Your credits ran out' }));
    expect(turns[0]!.outcome).toMatchObject({ kind: 'error', said: 'Your credits ran out' });
    expect(turns[0]!.outcome).not.toHaveProperty('replyCut');
  });

  it('ends as its last try did, though that one drew nothing', async () => {
    const refused = said('f2', 'f1', 9, { role: 'assistant', content: [], stopReason: 'error', errorMessage: 'Your credits ran out' });
    const [turn, ...more] = await turnsOf(asked, broke('f1', 'u1', 5), refused);
    expect(more).toEqual([]);
    expect(turn!.outcome).toMatchObject({ kind: 'error', said: 'Your credits ran out' });
    expect(turn!.outcome).not.toHaveProperty('replyCut');
    const stopped = said('f2', 'f1', 9, { role: 'assistant', content: [], stopReason: 'aborted', errorMessage: 'Request aborted' });
    expect((await turnsOf(asked, broke('f1', 'u1', 5), stopped)).map((one) => one.outcome?.kind)).toEqual(['cancelled']);
  });

  it('stays failed when the person asked again', async () => {
    const turns = await turnsOf(asked, broke('f1', 'u1', 5), said('u2', 'f1', 60, { role: 'user', content: 'again' }),
      said('a1', 'u2', 65, { role: 'assistant', content: [{ type: 'text', text: 'Here it is' }], stopReason: 'stop' }));
    expect(turns.map((turn) => turn.outcome?.kind)).toEqual(['error', 'done']);
  });

  const answered = (id: string, parentId: string, second: number) =>
    said(id, parentId, second, { role: 'assistant', content: [{ type: 'text', text: 'Here it is' }], stopReason: 'stop' });
  const compacted = (id: string, parentId: string, second: number) =>
    line({ type: 'compaction', id, parentId, timestamp: at(second), summary: 'A chart was asked for.', firstKeptEntryId: 'u1', tokensBefore: 90_000 });

  it('is one finished turn when Pi made room first', async () => {
    const turns = await turnsOf(asked, broke('f1', 'u1', 5), compacted('c1', 'f1', 7), answered('a1', 'c1', 9));
    expect(turns).toHaveLength(1);
    expect(turns[0]!.outcome).toEqual({ kind: 'done', reason: 'end_turn' });
    expect(turns[0]!.items.map((item) => item.kind)).toEqual(['message', 'compaction', 'message']);
  });

  it('stays failed when Pi only made room', async () => {
    const turns = await turnsOf(asked, broke('f1', 'u1', 5), compacted('c1', 'f1', 7));
    expect(turns.map((turn) => turn.outcome?.kind)).toEqual(['error']);
  });

  it('stays failed when an extension told the model something new', async () => {
    const turns = await turnsOf(asked, broke('f1', 'u1', 5),
      line({ type: 'custom_message', id: 'x1', parentId: 'f1', timestamp: at(60), customType: 'reminder', content: 'Stand-up is at ten', display: false }),
      answered('a1', 'x1', 65));
    expect(turns.map((turn) => turn.outcome?.kind)).toEqual(['error', 'done']);
  });

  // Every line may be the last one read before the app closed.
  it.each([1, 2, 3, 4, 5])('reads the same when the app closed after line %i and read on from what it saved', async (read) => {
    const root = await mkdtemp(join(tmpdir(), 'pi-jsonl-'));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const path = join(root, 'session.jsonl');
    const lines = [line({ type: 'session', version: 3, id: 'closed', cwd: root, timestamp: at(0) }), asked,
      broke('f1', 'u1', 5), broke('f2', 'f1', 9), compacted('c1', 'f2', 12), answered('a1', 'c1', 15)];
    const source = () => createPiJsonlSource({ harness: 'pi', providerSessionId: path, roots: [root] });
    const open = async (turnStore: TimelineTurnStore, checkpoint?: FoldCheckpoint) => {
      const timeline = await createSessionTimeline(source(), { sessionId: 'closed', newEpoch: () => 'e', turnStore,
        reopen: () => ({ source: source(), journal: null }), ...(checkpoint ? { checkpoint } : {}) });
      cleanups.push(() => timeline.dispose());
      await timeline.catchUp();
      return timeline;
    };
    await writeFile(path, lines.slice(0, read + 1).join(''));
    const store = memoryTurnStore();
    const before = await open(store);
    const checkpoint = JSON.parse(JSON.stringify(await before.archive!())) as FoldCheckpoint;
    before.dispose();
    await writeFile(path, lines.join(''));
    const readOn = (await (await open(store, checkpoint)).getSnapshot()).turns;
    expect(readOn).toEqual((await (await open(memoryTurnStore())).getSnapshot()).turns);
    expect(readOn.map((turn) => turn.outcome)).toEqual([{ kind: 'done', reason: 'end_turn' }]);
  });

  it('opens its turn again while the app is running and keeps finished turns on disk', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pi-jsonl-'));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const path = join(root, 'session.jsonl');
    const source = () => createPiJsonlSource({ harness: 'pi', providerSessionId: path, roots: [root] });
    await writeFile(path, line({ type: 'session', version: 3, id: 'live', cwd: root, timestamp: at(0) }) + asked + broke('f1', 'u1', 5));
    const timeline = await createSessionTimeline(source(), { sessionId: 'live', turnStore: memoryTurnStore(), reopen: () => ({ source: source(), journal: null }) });
    cleanups.push(() => timeline.dispose());
    await timeline.catchUp();
    expect((await timeline.getSnapshot()).turns.map((turn) => turn.outcome?.kind)).toEqual(['error']);
    await appendFile(path, answered('a1', 'f1', 9));
    await timeline.catchUp();
    expect((await timeline.getSnapshot()).turns.map((turn) => turn.outcome?.kind)).toEqual(['done']);
  });
});
