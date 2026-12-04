import { appendFile, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { build } from 'esbuild';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSessionRecordSource, createSessionTimeline, type SessionTimeline } from '@gugu/session-core/session-record';
import { DISPLAY_HEAD_MAX_BYTES, DISPLAY_SEGMENT_BYTES, DISPLAY_SEGMENT_FORMAT, type DisplayTurn } from '@gugu/session-core/session-record/display-contract';
import { TailReader } from '../../../../../../../packages/session-core/src/session-record/sources/tail-reader';
import { openDisplayTimeline } from './display-timeline';
import { prepareDisplayRepair, prepareSessionDisplay, type FoldRequest } from './fold';
import { openDisplayStore, sessionDisplayDirectory } from './display-store';
import { writeLegacyDisplayFixture } from './display-legacy-test-fixture';

const nativeId = 'f1b2c3d4-0000-4000-8000-000000000001';
const disposers: Array<() => unknown> = [];
afterEach(async () => { vi.restoreAllMocks(); while (disposers.length) await disposers.pop()!(); });

async function stage(body?: string, harness: 'claude' | 'codex' = 'claude') {
  const root = await mkdtemp(join(tmpdir(), 'gugu-display-processing-'));
  disposers.push(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'native'));
  const file = harness === 'codex' ? `rollout-2026-12-04T04-00-00-${nativeId}.jsonl` : `${nativeId}.jsonl`;
  const record = join(root, 'native', file);
  await writeFile(record, body ?? await readFile(resolve('packages/session-core/src/session-record/__fixtures__/claude-session.jsonl'), 'utf8'));
  const request: FoldRequest = { sessionId: 'session', userData: root,
    locator: { harness, providerSessionId: nativeId, roots: [join(root, 'native')], ...(harness === 'codex' ? { recordPath: record } : {}) } };
  return { root, record, request };
}

function facts(timeline: SessionTimeline) {
  return timeline.getSnapshot().turns.map(turn => ({ id: turn.id, seq: turn.seq, outcome: turn.outcome,
    items: turn.items.map(item => ({ id: item.id, kind: item.kind, ...('text' in item ? { text: item.text } : {}) })) }));
}

function rounds(first: number, count: number, text = 'answer'): string {
  return Array.from({ length: count }, (_, offset) => {
    const seq = first + offset;
    return [
      { type: 'user', uuid: `u${seq}`, parentUuid: seq ? `a${seq - 1}` : null, sessionId: nativeId,
        timestamp: new Date(seq * 1000).toISOString(), message: { role: 'user', content: `prompt ${seq}` } },
      { type: 'assistant', uuid: `a${seq}`, parentUuid: `u${seq}`, sessionId: nativeId,
        timestamp: new Date(seq * 1000 + 1).toISOString(),
        message: { id: `a${seq}`, role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end_turn' } },
    ].map(line => JSON.stringify(line) + '\n').join('');
  }).join('');
}

function codexRounds(first: number, count: number, text = 'answer'): string {
  return Array.from({ length: count }, (_, offset) => {
    const seq = first + offset;
    const timestamp = new Date((seq + 1) * 1000).toISOString();
    const turn_id = `native-turn-${seq}`;
    const line = (type: string, payload: object) => JSON.stringify({ type, timestamp, payload }) + '\n';
    return line('event_msg', { type: 'task_started', turn_id })
      + line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: `prompt ${seq}` }] })
      + line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] })
      + line('event_msg', { type: 'task_complete', turn_id });
  }).join('');
}

async function stageCodexCrossFile() {
  const parentId = 'f1b2c3d4-0000-4000-8000-000000000002';
  const prefix = codexRounds(0, 3, 'inherited answer');
  const cutoff = Buffer.byteLength(prefix);
  const ownRows = [JSON.stringify({ type: 'session_meta', payload: {
    history_base: { thread_id: parentId, end_byte_offset: cutoff, end_ordinal_exclusive: 12 },
  } }), codexRounds(3, 2, 'own answer')].join('\n');
  const staged = await stage(ownRows, 'codex');
  const parent = staged.record.replace(nativeId, parentId);
  await writeFile(parent, prefix + codexRounds(3, 1, 'outside the fork'));
  return { ...staged, parent, cutoff };
}

/** Rounds where background commands and subagents finish 1 to 70 turns after they start, each answered by the agent. */
type Launch = 'none' | 'command' | 'subagent';
const launchByRound = (round: number): Launch => (['none', 'command', 'subagent'] as const)[round % 3]!;

function backgroundRounds(count: number, text: string, distances = [1, 2, 19, 20, 21, 30, 70], launch = launchByRound,
): { body: string; agents: string[]; finished: string[] } {
  const lines: string[] = [], agents: string[] = [], finished: string[] = [];
  let parent: string | null = null;
  const push = (line: Record<string, unknown>) => {
    const uuid = `line-${lines.length}`;
    lines.push(JSON.stringify({ ...line, uuid, parentUuid: parent, sessionId: nativeId, timestamp: new Date(lines.length * 1000).toISOString() }) + '\n');
    parent = uuid;
  };
  const assistant = (content: unknown[], stop: string) =>
    push({ type: 'assistant', message: { id: `message-${lines.length}`, role: 'assistant', content, stop_reason: stop } });
  const user = (content: unknown, extra: Record<string, unknown> = {}) => push({ type: 'user', message: { role: 'user', content }, ...extra });
  const due = new Map<number, Array<{ task: string; call: string; kind: Launch }>>();
  for (let round = 0; round < count; round++) {
    for (const { task, call, kind } of due.get(round) ?? []) {
      finished.push(kind === 'command' ? `command-done:${call}` : `task-notification:${task}`);
      user(`<task-notification><task-id>${task}</task-id><tool-use-id>${call}</tool-use-id><status>completed</status><result>done ${task}</result></task-notification>`);
      assistant([{ type: 'text', text: `noted ${task}` }], 'end_turn');
    }
    user(`prompt ${round}`);
    const call = `call-${round}`, task = `task-${round}`, kind = launch(round);
    if (kind === 'command') {
      assistant([{ type: 'tool_use', id: call, name: 'Bash', input: { command: 'sleep 60', run_in_background: true } }], 'tool_use');
      user([{ type: 'tool_result', tool_use_id: call, content: 'started' }], { toolUseResult: { backgroundTaskId: task } });
    } else if (kind === 'subagent') {
      assistant([{ type: 'tool_use', id: call, name: 'Agent', input: { description: 'look', prompt: 'look', run_in_background: true } }], 'tool_use');
      user([{ type: 'tool_result', tool_use_id: call, content: 'launched' }], { toolUseResult: { agentId: task, isAsync: true, status: 'async_launched' } });
      agents.push(task);
    }
    if (kind !== 'none') {
      const at = round + distances[Math.floor(round / 3) % distances.length]!;
      due.set(at, [...due.get(at) ?? [], { task, call, kind }]);
    }
    assistant([{ type: 'text', text }], 'end_turn');
  }
  return { body: lines.join(''), agents, finished };
}

async function stageBackgroundRounds(...args: Parameters<typeof backgroundRounds>) {
  const { body, agents, finished } = backgroundRounds(...args);
  const staged = await stage(body);
  const folder = join(staged.root, 'native', nativeId, 'subagents');
  await mkdir(folder, { recursive: true });
  for (const agent of agents) {
    const line = (uuid: string, parentUuid: string | null, message: object) => JSON.stringify({ type: uuid.endsWith('a') ? 'assistant' : 'user',
      uuid, parentUuid, isSidechain: true, agentId: agent, sessionId: nativeId, timestamp: new Date(0).toISOString(), message }) + '\n';
    await writeFile(join(folder, `agent-${agent}.jsonl`), line(`${agent}-u`, null, { role: 'user', content: 'look' })
      + line(`${agent}-a`, `${agent}-u`, { id: `${agent}-m`, role: 'assistant', content: [{ type: 'text', text: 'looked' }], stop_reason: 'end_turn' }));
  }
  return { ...staged, finished };
}

/**
 * Run a fold in a worker that stops for good after its first committed cursor short of the record's end, as a kill would.
 * `afterSeal` stops at the commit that seals the first segment instead. Blocks stay whole: the reader has moved its
 * cursor past every line of a block before handing it over, so a commit inside a split block would skip its rest.
 */
async function interruptedFold(request: FoldRequest, afterSeal = false): Promise<number> {
  const binding = createRequire(import.meta.url).resolve(resolve('apps/desktop/session-tooling/node-deps/node_modules/better-sqlite3'));
  const built = await build({
    stdin: { resolveDir: resolve('.'), loader: 'js', contents: `
      const { parentPort, workerData } = require('node:worker_threads');
      const { TailReader } = require('./packages/session-core/src/session-record/sources/tail-reader.ts');
      const { openDisplayStore } = require('./apps/desktop/electron/session/main/core/session-timeline/display-store.ts');
      const { prepareSessionDisplay } = require('./apps/desktop/electron/session/main/core/session-timeline/fold.ts');
      const prefix = TailReader.prototype.readPrefix;
      TailReader.prototype.readPrefix = function(end, sink, options) {
        return prefix.call(this, end, async (...args) => {
          await sink(...args);
          const store = await openDisplayStore(workerData.request.userData, workerData.request.sessionId);
          const head = await store.head();
          await store.close();
          if (head && head.resume && head.sourceBytes > 0 && head.sourceBytes < end && (!workerData.afterSeal || head.currentSegment > 0)) {
            parentPort.postMessage(head.sourceBytes);
            await new Promise(() => {});
          }
        }, options);
      };
      prepareSessionDisplay(workerData.request).catch(error => { setImmediate(() => { throw error; }); });
    ` }, bundle: true, platform: 'node', format: 'cjs', write: false, metafile: true,
    external: ['@parcel/watcher'],
    plugins: [{ name: 'native-sqlite-test-binding', setup(builder) {
      builder.onResolve({ filter: /^better-sqlite3$/ }, () => ({ path: binding, external: true }));
    } }],
  });
  expect(Object.values(built.metafile!.outputs).flatMap(output => output.imports.map(entry => entry.path)))
    .not.toContain('@parcel/watcher');
  const worker = new Worker(built.outputFiles[0].text, { eval: true, execArgv: [], workerData: { request, afterSeal } });
  try { return ((await once(worker, 'message')) as [number])[0]; }
  finally { await worker.terminate(); }
}

async function storedTurns(root: string, sessionId: string) {
  const store = await openDisplayStore(root, sessionId);
  try {
    const turns: Array<{ turn: DisplayTurn['turn']; agents: unknown }> = [];
    for await (const rows of store.scan()) turns.push(...rows.map(row => ({ turn: row.turn, agents: (row.control as { agents: unknown }).agents })));
    return turns;
  } finally { await store.close(); }
}

/** Each finished row a fold shows: `command-done:<call>` for a background command, `task-notification:<agent>` for a subagent. */
function finishedRows(turns: Awaited<ReturnType<typeof storedTurns>>): string[] {
  return turns.flatMap(({ turn }) => turn.items.flatMap(item => /:tool:((?:command-done|task-notification):.+)$/.exec(item.id)?.[1] ?? []));
}

async function stageClaudeContinuation() {
  const old = '{"type":"file-history-snapshot"}\n' + rounds(0, 2, 'original file');
  const staged = await stage(old);
  const forkId = 'f1b2c3d4-0000-4000-8000-000000000003';
  const continuation = staged.record.replace(nativeId, forkId);
  const fork = (old + rounds(2, 2, 'continuation answer')).replaceAll(nativeId, forkId);
  await writeFile(continuation, fork);
  const later = new Date((await stat(staged.record)).mtimeMs + 60_000);
  await utimes(continuation, later, later);
  return { ...staged, continuation, forkId, old, fork };
}

describe('segmented session display processing', () => {
  it.each(['missing', 'empty', 'partial', 'metadata-partial', 'started-partial'] as const)(
    'keeps the old display while Codex waits for a %s rollout', async state => {
    const metadata = JSON.stringify({ type: 'session_meta', payload: { id: nativeId } }) + '\n';
    const prefix = state === 'metadata-partial' ? metadata : state === 'started-partial'
      ? metadata + JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', turn_id: 'native-turn-0' } }) + '\n' : '';
    const initial = prefix ? prefix + '{"type":"response_item"' : state === 'partial' ? '{"type":"session_meta"' : '';
    const { root, record, request } = await stage(initial, 'codex');
    if (state === 'missing') await rm(record);
    const legacyDir = join(root, 'session-timeline-archive');
    await mkdir(legacyDir);
    const legacy = join(legacyDir, `${request.sessionId}.json`);
    const body = JSON.stringify({ epoch: 'previous-copy', turns: ['preserved'] });
    await writeFile(legacy, body);
    await prepareSessionDisplay(request);
    expect(await readFile(legacy, 'utf8')).toBe(body);
    await writeFile(record, metadata + codexRounds(0, 1));
    await prepareSessionDisplay(request);
    await expect(readFile(legacy)).rejects.toMatchObject({ code: 'ENOENT' });
    const display = await openDisplayStore(root, request.sessionId);
    try { expect((await display.readPage()).turns).toHaveLength(1); }
    finally { await display.close(); }
  });

  it('hands back only a bounded head and restores the same visible turns as native decoding', async () => {
    const { record, request } = await stage();
    const sizes: Array<number | null> = [];
    const head = await prepareSessionDisplay(request, bytes => sizes.push(bytes));
    expect(sizes).toEqual([(await stat(record)).size]);
    expect(Buffer.byteLength(JSON.stringify(head))).toBeLessThanOrEqual(DISPLAY_HEAD_MAX_BYTES);
    expect(head).not.toHaveProperty('parser');
    const opened = await openDisplayTimeline(request);
    const baseline = await createSessionTimeline(createSessionRecordSource(request.locator), { sessionId: request.sessionId });
    try { expect(facts(opened.timeline)).toEqual(facts(baseline)); }
    finally { baseline.dispose(); await opened.close(); }
  });

  it('opens at its committed cursor without replay, then commits only appended turns', async () => {
    const { record, request } = await stage(rounds(0, 60));
    const first = await prepareSessionDisplay(request);
    const whole = vi.spyOn(TailReader.prototype, 'readInitial');
    const prefix = vi.spyOn(TailReader.prototype, 'readPrefix');
    const unchanged = await prepareSessionDisplay(request);
    expect(whole).not.toHaveBeenCalled();
    expect(prefix).not.toHaveBeenCalled();
    expect(unchanged.sourceBytes).toBe(first.sourceBytes);
    expect(unchanged.generation).toBe(first.generation);
    await appendFile(record, rounds(60, 2));
    const grown = await prepareSessionDisplay(request);
    expect(grown.turnCount).toBe(62);
    expect(grown.sourceBytes).toBe((await stat(record)).size);
    expect(whole).not.toHaveBeenCalled();
    const opened = await openDisplayTimeline(request);
    try { expect(opened.timeline.getSnapshot().turns.map(turn => turn.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 42)); }
    finally { await opened.close(); }
  });

  it('resumes a mixed-format display without reading a sealed legacy segment, then adopts its upgrade after a lost reply', async () => {
    const { root, record, request } = await stage(rounds(0, 110, 'x'.repeat(400_000)));
    await prepareSessionDisplay(request);
    const directory = sessionDisplayDirectory(root, request.sessionId);
    const prior = await openDisplayStore(root, request.sessionId);
    const old = (await prior.segments()).find(segment => segment.sealed)!;
    expect(old.lastSeq).toBeLessThan(90);
    await writeLegacyDisplayFixture(prior, directory, old);
    const [legacy] = await prior.segments({ before: old.number + 1, limit: 1 });
    await prior.close();
    const file = join(directory, legacy.file);
    await rename(file, file + '.held');
    const fullRead = vi.spyOn(TailReader.prototype, 'readInitial');
    await appendFile(record, rounds(110, 2));
    const warm = await prepareSessionDisplay(request);
    expect(warm.turnCount).toBe(112);
    expect(fullRead).not.toHaveBeenCalled();
    await rename(file + '.held', file);
    const calls: number[] = [];
    const opened = await openDisplayTimeline(request, { repair: async position => {
      calls.push(position.segment);
      expect(position.upgrade).toBe(true);
      await prepareDisplayRepair(request, position);
      throw new Error('worker reply lost after the upgrade commit');
    } });
    disposers.push(() => opened.close());
    const before = await opened.store.head();
    const beforeSegments = await opened.store.segments();
    expect(beforeSegments.find(segment => segment.number === old.number)).toEqual(legacy);
    expect(calls).toEqual([]);
    const row = await opened.store.locate({ kind: 'seq', value: legacy.firstSeq });
    expect(row).toMatchObject({ segment: legacy.number, generation: legacy.generation });
    expect((await opened.store.readTurn(row!))?.turn.seq).toBe(legacy.firstSeq);
    expect((await opened.store.readTurn(row!))?.turn.seq).toBe(legacy.firstSeq);
    expect(calls).toEqual([old.number]);
    expect(await opened.store.head()).toEqual({ ...before, generation: before!.generation + 1 });
    const after = await opened.store.segments();
    expect(after.filter(segment => segment.number !== old.number)).toEqual(beforeSegments.filter(segment => segment.number !== old.number));
    expect(after.find(segment => segment.number === old.number)).toMatchObject({ format: DISPLAY_SEGMENT_FORMAT, from: old.from, to: old.to });
  });

  it.each([1, 2] as const)('authenticates the original v%i bytes before upgrading a damaged segment', async format => {
    const { root, record, request } = await stage(rounds(0, 3, 'original'));
    const directory = sessionDisplayDirectory(root, request.sessionId);
    const original = await openDisplayTimeline(request);
    const [segment] = await original.store.segments();
    const rows = await original.store.readSegment(segment.number);
    await writeLegacyDisplayFixture(original.store, directory, segment, format);
    const [legacy] = await original.store.segments();
    const head = await original.store.head();
    await original.close();
    await writeFile(join(directory, legacy.file), '');
    await writeFile(record, rounds(0, 3, 'modified'));
    const failure = { segment: legacy.number, generation: legacy.generation, upgrade: true as const };
    await expect(prepareDisplayRepair(request, failure)).rejects.toMatchObject({
      cause: { message: 'A display repair did not reproduce the original segment' },
    });
    const prior = await openDisplayStore(root, request.sessionId);
    try {
      expect(await prior.head()).toEqual(head);
      expect(await prior.segments()).toEqual([legacy]);
    } finally { await prior.close(); }

    await writeFile(record, rounds(0, 3, 'original'));
    const fixed = await prepareDisplayRepair(request, failure);
    expect(fixed).toEqual({ ...head, generation: head!.generation + 1 });
    const opened = await openDisplayStore(root, request.sessionId, { readonly: true });
    try {
      expect(await opened.readSegment(legacy.number)).toEqual(rows);
      expect(await opened.head()).toEqual(fixed);
      expect(await opened.segments()).toEqual([{ ...segment, file: expect.any(String), generation: fixed.generation }]);
    } finally { await opened.close(); }
  });

  it('seals complete turns at 32 MB while keeping the head independent of history length', async () => {
    const { root, request } = await stage(rounds(0, 90, 'x'.repeat(400_000)));
    const head = await prepareSessionDisplay(request);
    expect(head.turnCount).toBe(90);
    expect(Buffer.byteLength(JSON.stringify(head))).toBeLessThanOrEqual(DISPLAY_HEAD_MAX_BYTES);
    const store = await openDisplayStore(root, request.sessionId);
    try {
      const segments = await store.segments();
      expect(segments.some(segment => segment.sealed)).toBe(true);
      expect(segments.every(segment => (segment.logicalBytes ?? segment.bytes) <= DISPLAY_SEGMENT_BYTES)).toBe(true);
      const seqs: number[] = [];
      for await (const rows of store.scan()) seqs.push(...rows.map(row => row.turn.seq));
      expect(seqs).toEqual(Array.from({ length: 90 }, (_, i) => i));
      for (const segment of segments) {
        const raw = await readFile(join(sessionDisplayDirectory(root, request.sessionId), segment.file), 'utf8');
        expect(raw.endsWith('\n')).toBe(true);
        for (const line of raw.trimEnd().split('\n')) expect(JSON.parse(line).turn.outcome.kind).toBe('done');
      }
    } finally { await store.close(); }
  });

  it('replaces a live native record without committing the old cursor or retaining its turns', async () => {
    const { record, request } = await stage(rounds(0, 60));
    await prepareSessionDisplay(request);
    const opened = await openDisplayTimeline(request);
    try {
      await writeFile(record + '.new', rounds(0, 3, 'replacement'));
      await rename(record + '.new', record);
      await opened.timeline.catchUp();
      const head = await opened.flush();
      expect(head.turnCount).toBe(3);
      expect(head.source.inode).toBe((await stat(record)).ino);
      expect(opened.timeline.getSnapshot().turns.map(turn => turn.seq)).toEqual([0, 1, 2]);
    } finally { await opened.close(); }
    const reopened = await openDisplayTimeline(request);
    try { expect(reopened.timeline.getSnapshot().turns.map(turn => turn.seq)).toEqual([0, 1, 2]); }
    finally { await reopened.close(); }
  });

  it('keeps a turn larger than 32 MB intact between ordinary segments', async () => {
    const { root, request } = await stage(rounds(0, 35, 'x'.repeat(900_000))
      + rounds(35, 1, 'y'.repeat(17_000_000)) + rounds(36, 2));
    const head = await prepareSessionDisplay(request);
    expect(head.turnCount).toBe(38);
    const store = await openDisplayStore(root, request.sessionId);
    try {
      const oversized = (await store.segments()).filter(segment => (segment.logicalBytes ?? segment.bytes) > DISPLAY_SEGMENT_BYTES);
      expect(oversized).toHaveLength(1);
      expect(oversized[0]).toMatchObject({ sealed: true, firstSeq: 35, lastSeq: 35 });
      expect(oversized[0].bytes).toBeLessThan(DISPLAY_SEGMENT_BYTES);
      expect((await store.readSegment(oversized[0].number))[0].turn.seq).toBe(35);
    } finally { await store.close(); }
  });

  it.each([{ harness: 'claude' as const, nativeRounds: rounds }, { harness: 'codex' as const, nativeRounds: codexRounds }])(
    'restores a corrupt middle $harness segment without replacing adjacent segments or publication IDs', async ({ harness, nativeRounds }) => {
    const { root, record, request } = await stage(nativeRounds(0, 2, 'a'.repeat(17_000_000))
      + nativeRounds(2, 1, 'b'.repeat(17_000_000)) + nativeRounds(3, 21), harness);
    const initial = await openDisplayTimeline(request);
    disposers.push(() => initial.close());
    const segments = await initial.store.segments();
    expect(segments.length).toBeGreaterThanOrEqual(3);
    const damaged = segments.at(-2)!;
    const original = (await initial.store.readSegment(damaged.number))[0];
    const head = await initial.store.head();
    await initial.close();

    await writeFile(join(sessionDisplayDirectory(root, request.sessionId), damaged.file), '');
    const resumed = await openDisplayTimeline(request);
    disposers.push(() => resumed.close());
    const whole = vi.spyOn(TailReader.prototype, 'readInitial');
    const ranged = vi.spyOn(TailReader.prototype, 'readPrefix');
    const location = await resumed.store.locate({ kind: 'turn', value: original.turn.id });
    expect(location?.segment).toBe(damaged.number);
    const repaired = await resumed.store.readTurn(location!);
    expect(repaired?.turn.id).toBe(original.turn.id);
    expect(repaired?.turn.seq).toBe(original.turn.seq);
    expect(repaired?.published).toEqual(original.published);
    expect(whole).not.toHaveBeenCalled();
    expect(ranged).toHaveBeenCalledExactlyOnceWith(expect.any(Number), expect.any(Function),
      { startByteOffset: original.start!.position, expectedInode: damaged.to.source.inode });
    const [end, , options] = ranged.mock.calls[0];
    expect(options!.startByteOffset).toBeGreaterThan(0);
    expect(end).toBeLessThan((await stat(record)).size);
    const repairedSegments = await resumed.store.segments();
    expect(repairedSegments.filter(segment => segment.number !== damaged.number))
      .toEqual(segments.filter(segment => segment.number !== damaged.number));
    const replacement = repairedSegments.find(segment => segment.number === damaged.number)!;
    expect(replacement).toMatchObject({ number: damaged.number, sha256: damaged.sha256 });
    expect(replacement.generation).toBeGreaterThan(damaged.generation);
    expect(await resumed.store.head()).toMatchObject({ epoch: head!.epoch, resume: head!.resume, state: head!.state });
    await appendFile(record, nativeRounds(24, 1));
    await resumed.timeline.catchUp();
    expect((await resumed.flush()).turnCount).toBe(25);
  }, 30_000);

  it('leaves a damaged display unchanged when native replay cannot reproduce the original bytes', async () => {
    const { root, record, request } = await stage(rounds(0, 3, 'original'));
    const opened = await openDisplayTimeline(request);
    const head = await opened.store.head();
    const [segment] = await opened.store.segments();
    await opened.close();
    const directory = sessionDisplayDirectory(root, request.sessionId);
    const segmentFiles = async () => (await readdir(directory)).filter(file => file.endsWith('.jsonl') || file.endsWith('.tmp'));
    const files = await segmentFiles();
    await writeFile(join(directory, segment.file), '');
    // Preserve the inode and line boundaries to exercise the content check, not just the source identity check.
    await writeFile(record, rounds(0, 3, 'modified'));
    const whole = vi.spyOn(TailReader.prototype, 'readInitial');
    await expect(openDisplayTimeline(request)).rejects.toMatchObject({
      name: 'DisplaySegmentReadError', segment: segment.number, cause: { message: 'A display repair did not reproduce the original segment' },
    });
    expect(whole).not.toHaveBeenCalled();
    const store = await openDisplayStore(root, request.sessionId);
    try {
      expect(await store.head()).toEqual(head);
      expect(await store.segments()).toEqual([segment]);
      expect(await segmentFiles()).toEqual(files);
    } finally { await store.close(); }
  });

  it('repairs a Codex segment spanning an inherited prefix and its own rollout', async () => {
    const { root, record, request, parent, cutoff } = await stageCodexCrossFile();
    const opened = await openDisplayTimeline(request);
    disposers.push(() => opened.close());
    const [damaged] = await opened.store.segments();
    const original = await opened.store.readSegment(damaged.number);
    expect(original.map(row => row.turn.seq)).toEqual([0, 1, 2, 3, 4]);
    await opened.close();
    await writeFile(join(sessionDisplayDirectory(root, request.sessionId), damaged.file), '');

    const full = vi.spyOn(TailReader.prototype, 'readInitial');
    const range = vi.spyOn(TailReader.prototype, 'readPrefix');
    const repaired = await openDisplayTimeline(request);
    disposers.push(() => repaired.close());
    expect(await repaired.store.readSegment(damaged.number)).toEqual(original);
    expect((await repaired.store.segments())[0]).toMatchObject({ sha256: damaged.sha256, generation: damaged.generation + 1 });
    expect(full).not.toHaveBeenCalled();
    expect(range.mock.contexts.map(reader => reader instanceof TailReader ? reader.currentPath : undefined)).toEqual([parent, record]);
    expect(range.mock.calls.map(([end]) => end)).toEqual([cutoff, (await stat(record)).size]);
    expect(range.mock.calls[0][2]?.startByteOffset).toBeGreaterThan(0);
  });

  it.each([
    {
      harness: 'Codex',
      async prepare() {
        const { root, record, request, parent, cutoff } = await stageCodexCrossFile();
        return { root, request, firstFile: parent, lastFile: record, cutoff, oldTurns: 5,
          append: codexRounds(5, 1, 'staged by the live writer') };
      },
    },
    {
      harness: 'Claude',
      async prepare() {
        const { root, record, request, continuation, old, forkId } = await stageClaudeContinuation();
        return { root, request, firstFile: record, lastFile: continuation, cutoff: Buffer.byteLength(old), oldTurns: 4,
          append: rounds(4, 1, 'staged by the live writer').replaceAll(nativeId, forkId) };
      },
    },
  ])('discards an interrupted cross-file $harness repair while keeping the live writer’s pending turn', async ({ prepare }) => {
    const { root, request, firstFile, lastFile, cutoff, oldTurns, append } = await prepare();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    let loseReply = false;
    const opened = await openDisplayTimeline({ ...request, worker: true }, {
      async repair(position) {
        const result = await prepareDisplayRepair(request, position);
        if (loseReply) throw new Error('repair worker exited after publishing');
        return result;
      },
    });
    disposers.push(() => opened.close());
    const head = (await opened.store.head())!;
    const [damaged] = await opened.store.segments();
    const position = { segment: damaged.number, generation: damaged.generation };
    const original = await opened.store.readSegment(damaged.number);
    const oldEnd = (await stat(lastFile)).size;
    await appendFile(lastFile, append);
    await opened.timeline.catchUp();

    const observer = await openDisplayStore(root, request.sessionId, { readonly: true });
    disposers.push(() => observer.close());
    const pending = opened.store.index.scan('seenEntries').filter(([key]) => observer.index.get('seenEntries', key) === undefined);
    expect(pending.length).toBeGreaterThan(0);
    expect(facts(opened.timeline).at(-1)?.seq).toBe(oldTurns);
    expect(await observer.head()).toEqual(head);

    const directory = sessionDisplayDirectory(root, request.sessionId);
    await writeFile(join(directory, damaged.file), '');
    const directoryFiles = (await readdir(directory)).sort();
    const workDirs = (await readdir(join(directory, '.work'))).sort();
    const decoderFiles = directoryFiles.filter(name => /^decoder\..*\.sqlite$/.test(name));
    expect(decoderFiles.length).toBeGreaterThan(0);
    const readGenerations = () => Promise.all(decoderFiles.map(name => readFile(join(directory, name))));
    const committedGenerations = await readGenerations();
    const prefix = TailReader.prototype.readPrefix;
    const full = vi.spyOn(TailReader.prototype, 'readInitial');
    const bounds: Array<[string, number | undefined, number]> = [];
    const cut = vi.spyOn(TailReader.prototype, 'readPrefix').mockImplementation(async function (this: TailReader, end, sink, options) {
      bounds.push([this.currentPath, options?.startByteOffset, end]);
      if (this.currentPath === lastFile) throw new Error('interrupt after applying the first file range');
      await prefix.call(this, end, sink, options);
    });
    await expect(opened.repair(position)).rejects.toMatchObject({
      name: 'DisplaySegmentReadError', cause: { message: 'interrupt after applying the first file range' },
    });
    expect(bounds).toEqual([[firstFile, original[0].start?.position, cutoff], [lastFile, 0, oldEnd]]);
    expect(bounds[0][1]).toBeGreaterThan(0);
    expect(full).not.toHaveBeenCalled();
    expect(await observer.head()).toEqual(head);
    expect(await observer.segments()).toEqual([damaged]);
    expect(observer.repairedFile(position)).toBeUndefined();
    expect((await readdir(directory)).sort()).toEqual(directoryFiles);
    expect((await readdir(join(directory, '.work'))).sort()).toEqual(workDirs);
    expect(await readGenerations()).toEqual(committedGenerations);
    expect(opened.store.index.scan('seenEntries')).toEqual(expect.arrayContaining(pending));
    cut.mockRestore();

    const retry = vi.spyOn(TailReader.prototype, 'readPrefix');
    loseReply = true;
    expect(await opened.repair(position)).toMatchObject({ resume: head.resume, state: head.state, turnCount: oldTurns });
    expect(retry.mock.calls.map(([end, , options]) => [options?.startByteOffset, end])).toEqual(bounds.map(([, start, end]) => [start, end]));
    expect(await observer.readSegment(damaged.number)).toEqual(original);
    expect(observer.repairedFile(position)).toEqual(expect.any(String));
    expect((await observer.segments())[0].sha256).toBe(damaged.sha256);
    expect(await readGenerations()).toEqual(committedGenerations);
    expect(opened.store.index.scan('seenEntries')).toEqual(expect.arrayContaining(pending));
    for (const [key] of pending) expect(observer.index.get('seenEntries', key)).toBeUndefined();
    expect((await opened.flush()).turnCount).toBe(oldTurns + 1);
    for (const [key, value] of pending) expect(observer.index.get('seenEntries', key)).toBe(value);
    expect((await observer.readPage()).turns.map(row => row.turn.seq)).toEqual(Array.from({ length: oldTurns + 1 }, (_, seq) => seq));
    expect(full).not.toHaveBeenCalled();
  });

  it('repairs a sealed segment wholly inside a Codex prefix without reading the child rollout', async () => {
    const parentId = 'f1b2c3d4-0000-4000-8000-000000000004';
    const large = 'answer '.repeat(2_430_000);
    const inherited = codexRounds(0, 3, large) + codexRounds(3, 1);
    const cutoff = Buffer.byteLength(inherited);
    const ownRows = JSON.stringify({ type: 'session_meta', payload: {
      history_base: { thread_id: parentId, end_byte_offset: cutoff, end_ordinal_exclusive: 16 },
    } }) + '\n' + codexRounds(4, 21);
    const { root, record, request } = await stage(ownRows, 'codex');
    const parent = record.replace(nativeId, parentId);
    await writeFile(parent, inherited + codexRounds(4, 1, 'outside the fork'));
    const opened = await openDisplayTimeline(request);
    disposers.push(() => opened.close());
    const segments = await opened.store.segments();
    const damaged = segments.find(segment => segment.sealed && segment.firstSeq === 0)!;
    expect(damaged).toBeDefined();
    const original = await opened.store.readSegment(damaged.number);
    expect(original.map(row => row.turn.seq).every(seq => seq < 3)).toBe(true);
    await opened.close();
    await writeFile(join(sessionDisplayDirectory(root, request.sessionId), damaged.file), '');

    const repaired = await openDisplayTimeline(request);
    disposers.push(() => repaired.close());
    const full = vi.spyOn(TailReader.prototype, 'readInitial');
    const range = vi.spyOn(TailReader.prototype, 'readPrefix');
    const head = await repaired.store.head();
    const decoder = (data: unknown) => {
      const saved = data as { generation?: string; root?: { data: { generation?: string } } };
      return saved.root?.data.generation ?? saved.generation;
    };
    const oldGeneration = decoder(damaged.to.resume?.data);
    const liveGeneration = decoder(head?.resume?.data);
    expect(oldGeneration).toEqual(expect.any(String));
    expect(liveGeneration).toEqual(expect.any(String));
    expect(oldGeneration).not.toBe(liveGeneration);
    const decoderFile = join(sessionDisplayDirectory(root, request.sessionId), `decoder.${oldGeneration}.sqlite`);
    await rename(decoderFile, decoderFile + '.held');
    try {
      await expect(repaired.store.readSegment(damaged.number)).rejects.toMatchObject({
        name: 'DisplaySegmentReadError', segment: damaged.number, generation: damaged.generation,
      });
      expect(range).not.toHaveBeenCalled();
      expect(full).not.toHaveBeenCalled();
      expect(await repaired.store.head()).toEqual(head);
      expect(await repaired.store.segments()).toEqual(segments);
    } finally { await rename(decoderFile + '.held', decoderFile); }
    expect(await repaired.store.readSegment(damaged.number)).toEqual(original);
    const after = await repaired.store.segments();
    const replacement = after.find(segment => segment.number === damaged.number)!;
    expect(replacement.sha256).toBe(damaged.sha256);
    expect(replacement.generation).toBeGreaterThan(damaged.generation);
    expect(after.filter(segment => segment.number !== damaged.number)).toEqual(segments.filter(segment => segment.number !== damaged.number));
    expect(full).not.toHaveBeenCalled();
    expect(range.mock.contexts.map(reader => reader instanceof TailReader ? reader.currentPath : undefined)).toEqual([parent]);
    expect(range.mock.calls[0][0]).toBeLessThan(cutoff);
    expect(range.mock.calls[0][2]?.startByteOffset).toBe(original[0].start?.position);
  }, 30_000);

  it('repairs a Claude segment spanning a cold continuation without publishing copied turns twice', async () => {
    const { root, record, request, old, fork, continuation } = await stageClaudeContinuation();
    const opened = await openDisplayTimeline(request);
    disposers.push(() => opened.close());
    const [damaged] = await opened.store.segments();
    const original = await opened.store.readSegment(damaged.number);
    expect(original.map(row => row.turn.seq)).toEqual([0, 1, 2, 3]);
    await opened.close();
    await writeFile(join(sessionDisplayDirectory(root, request.sessionId), damaged.file), '');

    const full = vi.spyOn(TailReader.prototype, 'readInitial');
    const range = vi.spyOn(TailReader.prototype, 'readPrefix');
    const repaired = await openDisplayTimeline(request);
    disposers.push(() => repaired.close());
    expect(await repaired.store.readSegment(damaged.number)).toEqual(original);
    expect((await repaired.store.segments())[0]).toMatchObject({ sha256: damaged.sha256, generation: damaged.generation + 1 });
    expect(full).not.toHaveBeenCalled();
    expect(range.mock.contexts.map(reader => reader instanceof TailReader ? reader.currentPath : undefined)).toEqual([record, continuation]);
    expect(range.mock.calls.map(([end]) => end)).toEqual([Buffer.byteLength(old), Buffer.byteLength(fork)]);
    expect(range.mock.calls[0][2]?.startByteOffset).toBeGreaterThan(0);
  });

  it('folds the same turns whether read whole, resumed after a kill, or one line at a time', async () => {
    // Whole: 1 MB read blocks from the start.
    const whole = await stageBackgroundRounds(240, 'x'.repeat(16_000));
    await prepareSessionDisplay(whole.request);
    // Resumed: stopped for good at its first committed cursor, then continued from there.
    const resumed = await stageBackgroundRounds(240, 'x'.repeat(16_000));
    const committed = await interruptedFold(resumed.request);
    expect(committed).toBeGreaterThan(0);
    expect(committed).toBeLessThan((await stat(resumed.record)).size);
    const resume = vi.spyOn(TailReader.prototype, 'resumeFrom');
    await prepareSessionDisplay(resumed.request);
    expect(resume.mock.calls.some(([cursor]) => cursor.lineOffset === committed)).toBe(true);
    // Line by line: every record line its own block, as a live tail reads it.
    const tailed = await stageBackgroundRounds(240, 'x'.repeat(16_000));
    const prefix = TailReader.prototype.readPrefix;
    vi.spyOn(TailReader.prototype, 'readPrefix').mockImplementation(function (this: TailReader, end, sink, options) {
      return prefix.call(this, end, async (lines, offsets) => {
        for (let at = 0; at < lines.length; at++) await sink([lines[at]!], offsets && [offsets[at]!]);
      }, options);
    });
    await prepareSessionDisplay(tailed.request);

    const expected = await storedTurns(whole.root, whole.request.sessionId);
    expect(expected.length).toBeGreaterThan(240);
    // Every finish shows its row in each fold, whichever block its card was read in. Before, a finish whose card was in
    // an earlier block lost its row: the resumed fold dropped rows the whole read kept (a background command's
    // `turn:<seq>`, a subagent's `#agent-done` turn), and the whole read dropped rows the resumed fold kept.
    expect(finishedRows(expected).sort()).toEqual([...whole.finished].sort());
    expect(await storedTurns(resumed.root, resumed.request.sessionId)).toEqual(expected);
    expect(await storedTurns(tailed.root, tailed.request.sessionId)).toEqual(expected);
  }, 120_000);

  it('resumes right after a sealed segment into a finish of a turn outside the page it starts from', async () => {
    // Every round launches a background command and, from round 30, opens with the finish of the one 30 rounds back.
    const text = 'x'.repeat(400_000);
    const count = Math.ceil(DISPLAY_SEGMENT_BYTES / text.length) + 40;
    const whole = await stageBackgroundRounds(count, text, [30], () => 'command');
    await prepareSessionDisplay(whole.request);
    const resumed = await stageBackgroundRounds(count, text, [30], () => 'command');
    const committed = await interruptedFold(resumed.request, true);

    // The kill leaves the commit that sealed segment 0. Before any new prompt, the resumed fold meets the finish of a
    // command whose turn is stored but not on the 20-turn page it starts from. That page spans segments, so a seal
    // never empties it (and a seal always leaves the last turn in the open segment).
    const unread = (await readFile(resumed.record)).subarray(committed).toString('utf8').split('\n', 8)
      .map(line => (JSON.parse(line) as { message: { content: unknown } }).message.content);
    const finish = unread.findIndex(content => String(content).startsWith('<task-notification>'));
    expect(finish).toBeGreaterThanOrEqual(0);
    expect(unread.slice(0, finish).filter(content => String(content).startsWith('prompt '))).toEqual([]);
    const call = /<tool-use-id>(call-\d+)<\/tool-use-id>/.exec(String(unread[finish]))?.[1];
    const store = await openDisplayStore(resumed.root, resumed.request.sessionId);
    try {
      expect(await store.head()).toMatchObject({ sourceBytes: committed, currentSegment: 1 });
      const page = await store.readPage({ limit: 20 });
      expect(page.turns).toHaveLength(20);
      const owner = store.index.get('owners', `tool:${call}`);
      expect(owner).toBeDefined();
      expect(page.turns.map(row => row.turn.id)).not.toContain(owner);
    } finally { await store.close(); }

    await prepareSessionDisplay(resumed.request);
    const expected = await storedTurns(whole.root, whole.request.sessionId);
    expect(finishedRows(expected).sort()).toEqual([...whole.finished].sort());
    expect(await storedTurns(resumed.root, resumed.request.sessionId)).toEqual(expected);
  }, 180_000);

  it('continues after an interrupted native read from the last committed block, without replaying its prefix', async () => {
    const { root, record, request } = await stage(rounds(0, 90, 'x'.repeat(400_000)));
    const binding = createRequire(import.meta.url).resolve(resolve('apps/desktop/session-tooling/node-deps/node_modules/better-sqlite3'));
    const built = await build({
      stdin: { resolveDir: resolve('.'), loader: 'js', contents: `
        const { parentPort, workerData } = require('node:worker_threads');
        const { TailReader } = require('./packages/session-core/src/session-record/sources/tail-reader.ts');
        const { openDisplayStore } = require('./apps/desktop/electron/session/main/core/session-timeline/display-store.ts');
        const { prepareSessionDisplay } = require('./apps/desktop/electron/session/main/core/session-timeline/fold.ts');
        const prefix = TailReader.prototype.readPrefix;
        TailReader.prototype.readPrefix = function(end, sink, options) {
          return prefix.call(this, end, async (...args) => {
            await sink(...args);
            const store = await openDisplayStore(workerData.request.userData, workerData.request.sessionId);
            const head = await store.head();
            await store.close();
            if (head && head.resume && head.sourceBytes > 0 && head.sourceBytes < end) {
              parentPort.postMessage(head.sourceBytes);
              await new Promise(() => {});
            }
          }, options);
        };
        prepareSessionDisplay(workerData.request).catch(error => { setImmediate(() => { throw error; }); });
      ` }, bundle: true, platform: 'node', format: 'cjs', write: false, metafile: true,
      external: ['@parcel/watcher'],
      plugins: [{ name: 'native-sqlite-test-binding', setup(builder) {
        builder.onResolve({ filter: /^better-sqlite3$/ }, () => ({ path: binding, external: true }));
      } }],
    });
    expect(Object.values(built.metafile!.outputs).flatMap(output => output.imports.map(entry => entry.path)))
      .not.toContain('@parcel/watcher');
    const worker = new Worker(built.outputFiles[0].text, { eval: true, execArgv: [], workerData: { request } });
    let committed: number;
    try { [committed] = await once(worker, 'message') as [number]; }
    finally { await worker.terminate(); }
    expect(committed!).toBeGreaterThan(0);
    expect(committed!).toBeLessThan((await stat(record)).size);
    const prefix = vi.spyOn(TailReader.prototype, 'readPrefix');
    const whole = vi.spyOn(TailReader.prototype, 'readInitial');
    const resume = vi.spyOn(TailReader.prototype, 'resumeFrom');
    const head = await prepareSessionDisplay(request);
    expect(head.turnCount).toBe(90);
    expect(whole).not.toHaveBeenCalled();
    expect(resume.mock.calls.some(([cursor]) => cursor.lineOffset === committed!)).toBe(true);
    expect(prefix.mock.calls.every(([, , options]) => (options?.startByteOffset ?? 0) >= committed!)).toBe(true);
    const store = await openDisplayStore(root, request.sessionId);
    try {
      const seqs: number[] = [];
      for await (const rows of store.scan()) seqs.push(...rows.map(row => row.turn.seq));
      expect(seqs).toEqual(Array.from({ length: 90 }, (_, i) => i));
    } finally { await store.close(); }
  });
});
