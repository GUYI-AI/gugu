import { recordProjection } from '../test-support';
import { appendFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zstdCompressSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { awaitPending } from '../../../../../tests/support/awaitFact';

import type { RecordEntry, SessionRecordResume, SessionRecordSource, TimelineAfterResult } from '../contract';
import { createSessionTimeline, type TimelineArchive } from '../timeline';
import {
  boundaryEntries,
  collectItems,
  contentEntries,
  type ContentEntry,
  type ToolItemView
} from '../test-support';
import { toolDisplayName, type ToolCallItem } from '../../acp/models/turns/tool-calls';
import { codexToolOutputs, createCodexJsonlSource } from './codex-jsonl';
import { readToolOutput } from './tool-outputs';
import { sentMessageOf } from '../sent-message';
import { SessionRecordNotFoundError } from './shared';
import { TailReader } from './tail-reader';

const FIXTURE = fileURLToPath(new URL('../__fixtures__/codex-rollout.jsonl', import.meta.url));
const THREAD_ID = '019ed98a-a0ce-7f63-a9aa-04e0760a80c2';

const disposers: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  while (disposers.length > 0) await disposers.pop()?.();
});

async function fixtureLines(): Promise<string[]> {
  return (await readFile(FIXTURE, 'utf8')).split('\n').filter((line) => line.trim());
}

async function stage(lines?: string[]): Promise<{ root: string; file: string }> {
  const root = await mkdtemp(join(tmpdir(), 'codex-record-'));
  disposers.push(() => rm(root, { recursive: true, force: true }));
  // 真实布局是 年/月/日 三层，源必须自己下钻找到它。
  const dayDir = join(root, '2026', '06', '18');
  await mkdir(dayDir, { recursive: true });
  const file = join(dayDir, `rollout-2026-06-18T07-03-21-${THREAD_ID}.jsonl`);
  await writeFile(file, (lines ?? (await fixtureLines())).join('\n') + '\n');
  return { root, file };
}

function startAll(source: SessionRecordSource): Promise<RecordEntry[]> {
  const entries: RecordEntry[] = [];
  disposers.push(() => source.stop());
  return source
    .start({ onEntries: (batch) => entries.push(...batch), onReset: () => {} })
    .then(() => entries);
}

/** 只要内容条 —— 解码类断言不关心边界条，让它们混进来只会到处判 update 在不在。 */
function start(source: SessionRecordSource): Promise<ContentEntry[]> {
  return startAll(source).then(contentEntries);
}

/** A gateway's 400 body as Codex records it on a failed turn's `task_complete` (gpu2, Codex + DeepSeek V4.1 Flash, 2026-12-01). */
const GATEWAY_REFUSAL = '{"error":{"message":"Chat Completions search uses web_search_options or enable_search, not a hosted tool declaration","type":"invalid_request_error","param":"","code":"bad_response_status_code"}}';

describe('codex rollout 记录源', () => {
  it('rejects an oversized rollout before structured-cloning its resume state', async () => {
    const staged = await stage();
    const source = createCodexJsonlSource(
      { harness: 'codex', providerSessionId: THREAD_ID, roots: [staged.root] },
      { pollIntervalMs: 100_000 },
    );
    await startAll(source);
    const metadata = vi.spyOn(TailReader.prototype, 'consumedBytes', 'get').mockReturnValue(600 * 1024 * 1024);
    const clone = vi.spyOn(globalThis, 'structuredClone');
    try {
      expect(await source.resumePoint!({ remainingBytes: 8 * 1024 * 1024 })).toBeNull();
      expect(clone).not.toHaveBeenCalled();
    } finally { source.stop(); clone.mockRestore(); metadata.mockRestore(); }
  });

  it('charges consumed offsets rather than a larger file size not yet read', async () => {
    const staged = await stage();
    const source = createCodexJsonlSource(
      { harness: 'codex', providerSessionId: THREAD_ID, roots: [staged.root] },
      { pollIntervalMs: 100_000 },
    );
    await startAll(source);
    const point = TailReader.prototype.resumePoint;
    const metadata = vi.spyOn(TailReader.prototype, 'resumePoint').mockImplementation(async function (this: TailReader) {
      const tail = await point.call(this);
      return tail ? { ...tail, size: 600 * 1024 * 1024 } : null;
    });
    try {
      const budget = { remainingBytes: 7 * 1024 * 1024 };
      expect(await source.resumePoint!(budget)).not.toBeNull();
      expect(budget.remainingBytes).toBe(7 * 1024 * 1024 - Buffer.byteLength(await readFile(staged.file)));
    } finally { source.stop(); metadata.mockRestore(); }
  });

  it('reads archived zstd through the same decoder only in snapshot mode', async () => {
    const { root, file } = await stage();
    const expected = await startAll(createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] }));
    await writeFile(`${file}.zst`, zstdCompressSync(await readFile(file)));
    await rm(file);
    const locator = { harness: 'codex' as const, providerSessionId: THREAD_ID, roots: [root] };
    await expect(startAll(createCodexJsonlSource(locator))).rejects.toBeInstanceOf(SessionRecordNotFoundError);
    const source = createCodexJsonlSource(locator, { readMode: 'snapshot' });
    const entries = await startAll(source);
    expect(recordProjection(entries)).toEqual(recordProjection(expected));
    await source.catchUp?.();
    expect(recordProjection(entries)).toEqual(recordProjection(expected));
    expect(await source.resumePoint?.()).toBeNull();
    expect(entries.every(entry => !entry.imageOrigins)).toBe(true);
  });

  it('keeps compressed tool images inline instead of assigning unreadable compressed-file offsets', async () => {
    const line = (payload: unknown) => JSON.stringify({ type: 'response_item', payload });
    const { root, file } = await stage([
      line({ type: 'function_call', name: 'catalog_call', namespace: 'mcp__gugu', arguments: '{}', call_id: 'picture' }),
      line({ type: 'function_call_output', call_id: 'picture', output: [{ type: 'input_image', image_url: 'data:image/png;base64,aGVsbG8=' }] }),
    ]);
    await writeFile(`${file}.zst`, zstdCompressSync(await readFile(file)));
    await rm(file);
    const timeline = await createSessionTimeline(createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID,
      roots: [root] }, { readMode: 'snapshot' }), { sessionId: 'compressed' });
    disposers.push(() => timeline.dispose());
    const tool = collectItems(timeline.getSnapshot().turns).find((item): item is ToolCallItem => item.kind.endsWith('-tool-call'));
    expect(tool?.images).toEqual([{ mimeType: 'image/png', data: 'aGVsbG8=' }]);
    expect(tool).not.toHaveProperty('imageRefs');
  });

  it('prefers an available JSONL in another root over a compressed archive', async () => {
    const archived = await stage([]), live = await stage();
    await writeFile(`${archived.file}.zst`, zstdCompressSync(await readFile(archived.file)));
    await rm(archived.file);
    const entries = await startAll(createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID,
      roots: [archived.root, live.root] }, { readMode: 'snapshot' }));
    expect(entries.length).toBeGreaterThan(0);
  });

  it.each(['damaged', 'truncated'])('fails a %s zstd snapshot rather than returning empty history', async damage => {
    const { root, file } = await stage();
    const compressed = zstdCompressSync(await readFile(file));
    await writeFile(`${file}.zst`, damage === 'damaged' ? Buffer.from('not zstd') : compressed.subarray(0, compressed.length - 4));
    await rm(file);
    await expect(startAll(createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] },
      { readMode: 'snapshot' }))).rejects.toThrow();
  });

  it('rejects a zero-byte zstd archive as damaged history', async () => {
    const { root, file } = await stage();
    await writeFile(`${file}.zst`, Buffer.alloc(0)); await rm(file);
    await expect(startAll(createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] },
      { readMode: 'snapshot' }))).rejects.toThrow('Empty zstd snapshot');
  });

  it.each(['half-line', 'unterminated-object'])('reads only newline-terminated JSONL records before a %s', async kind => {
    const { root, file } = await stage();
    const expected = recordProjection(await startAll(createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] })));
    const fragment = kind === 'half-line' ? '{"type":' : JSON.stringify({ type: 'event_msg',
      payload: { type: 'user_message', message: 'not a newline-terminated record' } });
    await appendFile(file, fragment);
    const warn = vi.fn();
    const source = createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] }, { readMode: 'snapshot', warn });
    expect(recordProjection(await startAll(source))).toEqual(expected);
    expect(warn).toHaveBeenCalledExactlyOnceWith('Ignored unterminated JSONL snapshot fragment', { bytes: Buffer.byteLength(fragment) });
    await source.catchUp?.();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it.each(['empty', 'no-newline', 'half-line', 'wrong-size'])('rejects a %s compressed snapshot instead of claiming complete history', async kind => {
    const { root, file } = await stage();
    const complete = await readFile(file);
    const content = kind === 'empty' ? Buffer.alloc(0) : kind === 'no-newline' ? complete.subarray(0, complete.length - 1)
      : kind === 'half-line' ? Buffer.concat([complete, Buffer.from('{"type":')]) : complete;
    const compressed = zstdCompressSync(content);
    if (kind === 'wrong-size') {
      const descriptor = compressed[4];
      const offset = 5 + (descriptor & 32 ? 0 : 1) + [0, 1, 2, 4][descriptor & 3];
      compressed[offset] ^= 1;
    }
    await writeFile(`${file}.zst`, compressed); await rm(file);
    await expect(startAll(createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] },
      { readMode: 'snapshot' }))).rejects.toThrow();
  });

  it('reads concatenated complete frames, including a skipped metadata frame, through the same UTF-8 decoder', async () => {
    const { root, file } = await stage();
    const content = await readFile(file);
    const expected = await startAll(createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] }));
    const metadata = Buffer.alloc(11);
    metadata.writeUInt32LE(0x184d2a50, 0); metadata.writeUInt32LE(3, 4); metadata.fill(1, 8);
    const split = Math.floor(content.length / 2);
    await writeFile(`${file}.zst`, Buffer.concat([zstdCompressSync(content.subarray(0, split)), metadata, zstdCompressSync(content.subarray(split))]));
    await rm(file);
    const entries = await startAll(createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] }, { readMode: 'snapshot' }));
    expect(recordProjection(entries)).toEqual(recordProjection(expected));
  });

  it('resets an old client after restoring a stale archive, even after the publisher passes its old seq', async () => {
    const { root, file } = await stage();
    const open = async (epoch: string, archive?: TimelineArchive | null) => {
      const source = createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] });
      const timeline = await createSessionTimeline(source, { sessionId: 'cursor-owner', newEpoch: () => epoch, archive });
      disposers.push(() => timeline.dispose());
      return timeline;
    };
    const before = await open('publisher-before');
    const savedCursor = before.getSnapshot().cursor;
    const archive = JSON.parse(JSON.stringify(await before.archive!())) as TimelineArchive;
    // These host updates were visible to a client, but never reached the last disk archive.
    const hostUpdate = (timeline: typeof before, revision: number) => timeline.syncPendingRequests([
      { itemId: 'host-card', kind: 'permission', title: `Revision ${revision}`, options: [] },
    ]);
    for (let revision = 0; revision < 12; revision++) hostUpdate(before, revision);
    expect(before.getAfter(savedCursor).ok).toBe(true);
    const clientCursor = before.getSnapshot().cursor;
    expect(clientCursor.seq).toBeGreaterThan(archive.seq);
    before.dispose();

    const resumed = await open('publisher-after', archive);
    const line = (type: string, payload: object) => JSON.stringify({ type, timestamp: '2026-06-18T08:00:00Z', payload });
    await appendFile(file, [
      line('event_msg', { type: 'task_started' }),
      line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'AFTER_REOPEN' }] }),
      line('event_msg', { type: 'task_complete' }),
    ].join('\n') + '\n');
    await resumed.catchUp();
    // A numeric cursor-ahead check no longer detects the rollback once seq catches up.
    for (let revision = 0; revision <= clientCursor.seq; revision++) hostUpdate(resumed, revision);
    expect(resumed.getSnapshot().cursor.seq).toBeGreaterThan(clientCursor.seq);

    const result = resumed.getAfter(clientCursor);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('stale client was given an incomplete incremental batch');
    expect(result.reset).toBe('epoch_changed');
    expect(result.snapshot.cursor.epoch).toBe('publisher-after');
    expect(result.snapshot.turns.flatMap(turn => turn.items).filter(item => item.kind === 'message' && item.text === 'AFTER_REOPEN')).toHaveLength(1);
    const delivered: TimelineAfterResult[] = [];
    const unsubscribe = resumed.subscribe(clientCursor, update => delivered.push(update));
    expect(delivered).toEqual([result]);
    unsubscribe();
  });

  it('preserves the native fixture event and transcript projection', async () => {
    const { root } = await stage();
    const entries = await startAll(createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] }));
    expect(recordProjection(entries)).toMatchSnapshot();
  });

  it.each(['legacy', 'indexed'])('native subagent activity preserves nested ownership and history (%s)', async (mode) => {
    const childId = 'native-child-thread';
    const nestedId = 'native-nested-thread';
    const line = (type: string, payload: object) => JSON.stringify({ type, timestamp: '2026-06-18T07:03:21Z', payload });
    const { root, file } = await stage([
      line('event_msg', { type: 'task_started' }),
      line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Audit permissions' }] }),
      line('response_item', { type: 'function_call', namespace: 'collaboration', name: 'spawn_agent', call_id: 'spawn', arguments: JSON.stringify({ task_name: 'audit', message: 'Inspect permissions' }) }),
      line('event_msg', { type: 'item_completed', item: { type: 'SubAgentActivity', id: 'spawn', kind: 'started', agent_thread_id: childId, agent_path: '/root/audit' } }),
      line('response_item', { type: 'function_call_output', call_id: 'spawn', output: '{"task_name":"/root/audit"}' }),
      line('event_msg', { type: 'item_completed', item: { type: 'SubAgentActivity', id: 'done', kind: 'completed', agent_thread_id: childId, agent_path: '/root/audit' } }),
      line('response_item', { type: 'agent_message', author: '/root/audit', recipient: '/root',
        content: [{ type: 'input_text', text: 'Message Type: FINAL_ANSWER\nTask name: /root\nSender: /root/audit\nPayload:\nCHILD_RESULT' }] }),
      line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'PARENT_RESULT' }] }),
      line('event_msg', { type: 'task_complete' }),
    ]);
    await writeFile(file.replace(THREAD_ID, childId), [
      line('event_msg', { type: 'task_started' }),
      line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Inspect permissions' }] }),
      line('response_item', { type: 'reasoning', summary: [{ type: 'summary_text', text: 'CHILD_THOUGHT' }] }),
      line('response_item', { type: 'function_call', name: 'exec_command', call_id: 'child-step', arguments: '{"cmd":"inspect"}' }),
      line('response_item', { type: 'function_call_output', call_id: 'child-step', output: 'CHILD_TOOL_RESULT' }),
      line('response_item', { type: 'function_call', namespace: 'collaboration', name: 'spawn_agent', call_id: 'nested-spawn', arguments: JSON.stringify({ message: 'Nested audit' }) }),
      line('event_msg', { type: 'item_completed', item: { type: 'SubAgentActivity', id: 'nested-spawn', kind: 'started', agent_thread_id: nestedId, agent_path: '/root/audit/nested' } }),
      line('event_msg', { type: 'item_completed', item: { type: 'SubAgentActivity', id: 'nested-done', kind: 'completed', agent_thread_id: nestedId, agent_path: '/root/audit/nested' } }),
      line('response_item', { type: 'agent_message', author: '/root/audit/nested', recipient: '/root/audit',
        content: [{ type: 'input_text', text: 'Message Type: FINAL_ANSWER\nTask name: /root/audit\nSender: /root/audit/nested\nPayload:\nNESTED_RESULT' }] }),
      line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'CHILD_RESULT' }] }),
      line('event_msg', { type: 'task_complete' }),
    ].join('\n') + '\n');
    await writeFile(file.replace(THREAD_ID, nestedId), [
      line('event_msg', { type: 'task_started' }),
      line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'NESTED_RESULT' }] }),
      line('event_msg', { type: 'task_complete' }),
    ].join('\n') + '\n');
    const locator = { harness: 'codex' as const, providerSessionId: THREAD_ID, roots: [root] };
    const options = mode === 'indexed' ? { indexFile: join(root, 'decoder'), indexWorkDir: root, repairIndex: true } : undefined;
    const source = createCodexJsonlSource(locator, options);
    const timeline = await createSessionTimeline(source, { sessionId: 'native-parent' });
    disposers.push(() => timeline.dispose());
    const snapshot = timeline.getSnapshot();
    const all = snapshot.turns.flatMap((turn) => turn.items);
    expect(all.filter((item) => item.kind === 'message' && item.role === 'assistant').map((item) => item.kind === 'message' ? item.text : ''))
      .toEqual(['PARENT_RESULT']);
    const launch = all.find((item) => item.kind === 'spawn-subagent-tool-call');
    expect(launch).toMatchObject({ agentStatus: 'completed', outputText: 'CHILD_RESULT', reasoningText: 'CHILD_THOUGHT' });
    // The child's own calls, its nested launch among them, are not copied into the turn that launched it (#2500).
    expect(launch && 'children' in launch ? launch.children ?? [] : []).toEqual([]);
    // Every child here has finished, so the timeline reports no running subagent.
    expect(snapshot.subagents).toEqual([]);
    // The parent's own record says the child finished, in the parent's turn. The nested child's finish is a line in
    // the child's record: it completes the nested card (above) and adds no row. Neither makes a turn of its own.
    expect(snapshot.turns).toHaveLength(1);
    // `completed` and the FINAL_ANSWER after it are two events for one child: one row, with the reply.
    expect(all.filter((item) => item.kind === 'subagent-done-tool-call')).toEqual([
      expect.objectContaining({ launchToolCallId: childId, outcome: 'completed', outputText: 'CHILD_RESULT' }),
    ]);
    expect(JSON.stringify(launch)).not.toContain('subagent-done-tool-call');
    const pendingArchive = timeline.archive!();
    timeline.dispose();
    const archive = await pendingArchive;
    expect(archive).not.toBeNull();
    const reopened = await createSessionTimeline(createCodexJsonlSource(locator, options), {
      sessionId: 'native-parent', archive: archive!,
    });
    disposers.push(() => reopened.dispose());
    expect(reopened.getSnapshot().turns).toEqual(snapshot.turns);

    // Only the child advances while the parent file stays unchanged. The composite resume
    // must restore its watcher and recognize follow-up turns with no new user-message item.
    await appendFile(file.replace(THREAD_ID, childId), [
      line('event_msg', { type: 'task_started' }),
      line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'FOLLOW_UP_RESULT' }] }),
      line('event_msg', { type: 'task_complete' }),
    ].join('\n') + '\n');
    await reopened.catchUp();
    const afterFollowup = reopened.getSnapshot().turns.flatMap((turn) => turn.items);
    expect(afterFollowup.filter((item) => item.kind === 'spawn-subagent-tool-call')).toEqual([
      expect.objectContaining({ agentStatus: 'completed', outputText: 'FOLLOW_UP_RESULT' }),
    ]);
    // The child's record alone does not add a row to the parent's timeline.
    expect(reopened.getSnapshot().turns).toHaveLength(1);
    expect(afterFollowup.filter((item) => item.kind === 'subagent-done-tool-call')).toEqual([
      expect.objectContaining({ launchToolCallId: childId, outputText: 'CHILD_RESULT' }),
    ]);
    expect(afterFollowup.filter((item) => item.kind === 'message' && item.role === 'assistant')).toEqual([
      expect.objectContaining({ text: 'PARENT_RESULT' }),
    ]);
  });

  it('a child ended in the parent\'s record: completed with its reply, interrupted as stopped; a reused path is the latest child', async () => {
    const line = (type: string, payload: object) => JSON.stringify({ type, timestamp: '2026-06-18T07:03:21Z', payload });
    const spawn = (id: string, thread: string, path: string) => [
      line('response_item', { type: 'function_call', namespace: 'collaboration', name: 'spawn_agent', call_id: id, arguments: JSON.stringify({ message: `task ${thread}` }) }),
      line('event_msg', { type: 'item_completed', item: { type: 'SubAgentActivity', id, kind: 'started', agent_thread_id: thread, agent_path: path } }),
      line('response_item', { type: 'function_call_output', call_id: id, output: '{}' }),
    ];
    const ended = (thread: string, path: string, kind: string) =>
      line('event_msg', { type: 'item_completed', item: { type: 'SubAgentActivity', id: `end-${thread}`, kind, agent_thread_id: thread, agent_path: path } });
    const answer = (path: string, text: string) => line('response_item', { type: 'agent_message', author: path, recipient: '/root',
      content: [{ type: 'input_text', text: `Message Type: FINAL_ANSWER\nTask name: /root\nSender: ${path}\nPayload:\n${text}` }] });
    const { root, file } = await stage([
      line('event_msg', { type: 'task_started' }),
      line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Run three' }] }),
      ...spawn('s1', 'first', '/root/worker'), ended('first', '/root/worker', 'completed'), answer('/root/worker', 'FIRST_RESULT'),
      ...spawn('s2', 'second', '/root/worker'), ended('second', '/root/worker', 'completed'), answer('/root/worker', 'SECOND_RESULT'),
      ...spawn('s3', 'third', '/root/other'), ended('third', '/root/other', 'interrupted'),
      line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'DONE' }] }),
      line('event_msg', { type: 'task_complete' }),
    ]);
    for (const [thread, end] of [['first', {}], ['second', {}], ['third', null]] as const) await writeFile(file.replace(THREAD_ID, thread), [
      line('event_msg', { type: 'task_started' }),
      line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: `task ${thread}` }] }),
      end ? line('event_msg', { type: 'task_complete' }) : line('event_msg', { type: 'turn_aborted' }),
    ].join('\n') + '\n');
    const timeline = await createSessionTimeline(createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] }), { sessionId: 'ended' });
    disposers.push(() => timeline.dispose());
    const turns = timeline.getSnapshot().turns;
    expect(turns).toHaveLength(1);
    expect(turns[0].items.filter((item) => item.kind === 'subagent-done-tool-call')).toEqual([
      expect.objectContaining({ launchToolCallId: 'first', outcome: 'completed', outputText: 'FIRST_RESULT' }),
      expect.objectContaining({ launchToolCallId: 'second', outcome: 'completed', outputText: 'SECOND_RESULT' }),
      expect.objectContaining({ launchToolCallId: 'third', outcome: 'stopped' }),
    ]);
  });

  it('a rollout that is nowhere is not written yet for a live read, and a failure for a snapshot', async () => {
    const root = await mkdtemp(join(tmpdir(), 'codex-empty-'));
    disposers.push(() => rm(root, { recursive: true, force: true }));
    const locator = { harness: 'codex' as const, providerSessionId: THREAD_ID, roots: [root] };
    const live = createCodexJsonlSource(locator);
    disposers.push(() => live.stop());
    await expect(startAll(live)).resolves.toEqual([]);
    expect(live.awaiting?.()).toBe(true);
    await expect(start(createCodexJsonlSource(locator, { readMode: 'snapshot' }))).rejects.toBeInstanceOf(SessionRecordNotFoundError);
  });

  it('在 年/月/日 目录下钻找到 rollout 并解码', async () => {
    const { root } = await stage();
    const entries = await start(
      createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] })
    );
    const kinds = entries.map((entry) => entry.event.kind);
    expect(kinds).toContain('message');
    expect(kinds).toContain('thinking');
    expect(kinds).toContain('tool_call');
    expect(kinds).toContain('tool_update');
    for (const entry of entries) {
      expect(entry.key).toMatch(new RegExp(`^codex:${THREAD_ID}:\\d+:\\d+$`));
      expect(typeof entry.at).toBe('number');
    }
  });

  it('key 用序号而不是 codex 自己的 id，且回合序号随 task_started 前进', async () => {
    const { root } = await stage();
    const entries = await start(
      createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] })
    );
    const turns = entries.map((entry) => Number(entry.key.split(':')[2]));
    expect(new Set(turns).size).toBeGreaterThan(1);
    expect([...turns].sort((a, b) => a - b)).toEqual(turns);
    expect(new Set(entries.map((entry) => entry.key)).size).toBe(entries.length);

    // 阳性对照：fixture 里确实有 task_started，回合分档不是"因为只有一个回合"才对。
    const lines = await fixtureLines();
    expect(lines.filter((line) => line.includes('"task_started"')).length).toBeGreaterThan(0);
  });

  it('同一句话不因为 codex 记两遍就说两遍', async () => {
    const lines = await fixtureLines();
    const assistantResponseItems = lines.filter(
      (line) => line.includes('"response_item"') && line.includes('"role":"assistant"')
    ).length;
    const agentMessageEvents = lines.filter((line) => line.includes('"agent_message"')).length;
    // 阳性对照：两条通道在 fixture 里都在。少了任何一条，这个判据就只是空转。
    expect(assistantResponseItems).toBeGreaterThan(0);
    expect(agentMessageEvents).toBeGreaterThan(0);

    const { root } = await stage(lines);
    const entries = await start(
      createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] })
    );
    const assistantChunks = entries.filter(
      (entry) => (entry.event.kind === 'message' && entry.event.role === 'assistant')
    );
    expect(assistantChunks).toHaveLength(assistantResponseItems);
  });

  it('注入的运行时上下文与密文推理都不算会话内容', async () => {
    const lines = await fixtureLines();
    expect(lines.some((line) => line.includes('<environment_context>'))).toBe(true);
    expect(lines.some((line) => line.includes('"summary":[]'))).toBe(true);

    const { root } = await stage(lines);
    const entries = await start(
      createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] })
    );
    const userTexts = entries
      .filter((entry) => (entry.event.kind === 'message' && entry.event.role === 'user'))
      .map((entry) => (entry.event as { text: string }).text);
    expect(userTexts.length).toBeGreaterThan(0);
    expect(userTexts.some((text) => text.startsWith('<'))).toBe(false);

    const thoughts = entries.filter(
      (entry) => (entry.event.kind === 'thinking')
    );
    expect(thoughts).toHaveLength(1); // 两条 reasoning，只有带明文摘要的那条算数
    expect(
      (thoughts[0].event as { text: string }).text
    ).not.toContain('REDACTED_BLOB');
  });

  it('#6830 只写原文、摘要为空的思考（GLM）照样读出来；摘要与原文都有时画摘要', async () => {
    const reasoning = (summary: string[], raw: string[]) => JSON.stringify({
      timestamp: '2026-09-29T15:20:20.000Z',
      type: 'response_item',
      payload: {
        type: 'reasoning',
        summary: summary.map((text) => ({ type: 'summary_text', text })),
        content: raw.map((text) => ({ type: 'reasoning_text', text })),
        encrypted_content: null
      }
    });
    const { root } = await stage([
      ...(await fixtureLines()),
      reasoning([], ['We need execute.']),
      reasoning(['**Timing the trip**', 'Moving time is 202.'], ['raw chain'])
    ]);
    const entries = await start(
      createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] })
    );
    const thoughts = entries
      .filter((entry) => (entry.event.kind === 'thinking'))
      .map((entry) => (entry.event as { text: string }).text);
    expect(thoughts.slice(-2)).toEqual(['We need execute.', '**Timing the trip**\n\nMoving time is 202.']);
  });

  it('AGENTS.md bootstrap is not rendered as the first user message', async () => {
    const lines = [
      JSON.stringify({
        timestamp: '2026-09-07T10:00:00.000Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: '# AGENTS.md instructions for /work\\n\\nrepo rules' }]
        }
      }),
      JSON.stringify({
        timestamp: '2026-09-07T10:00:01.000Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: '真实用户问题' }]
        }
      })
    ];
    const { root } = await stage(lines);
    const entries = await start(
      createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] })
    );
    const userTexts = entries
      .filter((entry) => (entry.event.kind === 'message' && entry.event.role === 'user'))
      .map((entry) => (entry.event as { text: string }).text);
    expect(userTexts).toEqual(['真实用户问题']);
  });

  it("carries Codex's own ids for the turn's messages, the ones the app-server gives them live", async () => {
    // Codex 0.172.0: the prompt, then its UserMessage item (the id the bridge's receipt and live message carry);
    // each output's item, then the output under the same id (the id `item/*/delta` streams it under).
    const at = (s: number) => `2026-11-30T03:44:${String(s).padStart(2, '0')}.000Z`;
    const { root } = await stage([
      JSON.stringify({ timestamp: at(0), type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn-1' } }),
      JSON.stringify({ timestamp: at(1), type: 'response_item', payload: { type: 'message', role: 'user', id: 'msg_prompt',
        content: [{ type: 'input_text', text: 'Say pong.' }] } }),
      JSON.stringify({ timestamp: at(1), type: 'event_msg', payload: { type: 'item_completed', turn_id: 'turn-1',
        item: { type: 'UserMessage', id: '01a22a8d-fada-70c2-93b0-ced9b91d58cd', client_id: 'bridge-client', content: [{ type: 'text', text: 'Say pong.' }] } } }),
      JSON.stringify({ timestamp: at(2), type: 'event_msg', payload: { type: 'item_completed', turn_id: 'turn-1', item: { type: 'Reasoning', id: 'rs_1' } } }),
      JSON.stringify({ timestamp: at(2), type: 'response_item', payload: { type: 'reasoning', id: 'rs_1', summary: [{ type: 'summary_text', text: 'Easy.' }] } }),
      JSON.stringify({ timestamp: at(3), type: 'event_msg', payload: { type: 'item_completed', turn_id: 'turn-1', item: { type: 'AgentMessage', id: 'msg_reply' } } }),
      JSON.stringify({ timestamp: at(3), type: 'response_item', payload: { type: 'message', role: 'assistant', id: 'msg_reply',
        content: [{ type: 'output_text', text: 'pong' }] } }),
      JSON.stringify({ timestamp: at(4), type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-1' } }),
    ]);
    const timeline = await createSessionTimeline(createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] }),
      { sessionId: 'codex-own-ids' });
    disposers.push(() => timeline.dispose());
    const [turn] = timeline.getSnapshot().turns;
    expect(turn!.items.map(item => [item.kind, item.id.replace(`${turn!.id}:`, ''), 'text' in item ? item.text : undefined,
      item.kind === 'message' ? item._meta?.guguNativeMessageId : undefined])).toEqual([
      ['message', expect.stringMatching(/^message:codex:/), 'Say pong.', '01a22a8d-fada-70c2-93b0-ced9b91d58cd'],
      ['thinking', 'thinking:rs_1', 'Easy.', undefined],
      ['message', 'message:msg_reply', 'pong', undefined],
    ]);
    // Only the id is added: the prompt is as recorded, so its receipt is too.
    expect(turn!.items[0]).toMatchObject({ content: [{ type: 'text', text: 'Say pong.' }] });
  });

  it('a rollout that writes no UserMessage item keeps the prompt as it is', async () => {
    const { root } = await stage([
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn-1' } }),
      JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Say pong.' }] } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-1' } }),
    ]);
    const entries = await start(createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] }));
    expect(entries.map(entry => entry.event).filter(event => event.kind === 'message'))
      .toEqual([expect.objectContaining({ kind: 'message', role: 'user', text: 'Say pong.' })]);
    expect(entries[0]!.event).not.toHaveProperty('_meta');
  });

  it('canonical gugu delivery input is retained as a user message', async () => {
    const delivery = '<gugu_delivery route="chat"><![CDATA[来自聊天页的消息]]></gugu_delivery>';
    const { root } = await stage([
      JSON.stringify({
        timestamp: '2026-09-07T10:00:00.000Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: delivery }],
        },
      }),
    ]);
    const entries = await start(
      createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] }),
    );
    expect(entries.map((entry) => (entry.event as { text?: string }).text)).toContain(delivery);
  });

  describe('接到 timeline 上', () => {
    async function build(lines?: string[]) {
      const staged = await stage(lines);
      const source = createCodexJsonlSource(
        { harness: 'codex', providerSessionId: THREAD_ID, roots: [staged.root] },
        { pollIntervalMs: 100 }
      );
      const timeline = await createSessionTimeline(source, { sessionId: 'conv-codex' });
      disposers.push(() => timeline.dispose());
      return { ...staged, timeline };
    }

    it('replays a native generation once and preserves failed status after the model-facing result', async () => {
      const line = (type: string, payload: unknown) => JSON.stringify({ timestamp: '2026-12-04T02:40:00Z', type, payload });
      const event = (type: string, call_id: string, more = {}) => line('event_msg', { type, call_id, ...more });
      const call = (call_id: string) => line('response_item', { type: 'function_call', namespace: 'image_gen', name: 'imagegen', arguments: '{}', call_id });
      const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';
      const { timeline } = await build([
        call('successful'), event('image_generation_begin', 'successful'),
        event('image_generation_end', 'successful', { status: 'completed', result: pixel }),
        line('response_item', { type: 'function_call_output', call_id: 'successful', output: 'Saved the image' }),
        call('failed'), event('image_generation_begin', 'failed'),
        event('image_generation_end', 'failed', { status: 'failed', result: '' }),
        line('response_item', { type: 'function_call_output', call_id: 'failed', output: 'The image service returned an error' }),
      ]);
      const tools = collectItems(timeline.getSnapshot().turns).filter((item): item is ToolCallItem => item.kind.endsWith('-tool-call'));
      expect(tools).toMatchObject([
        { toolCallId: 'successful', title: 'image_gen.imagegen', status: 'done', images: [{ mimeType: 'image/png', data: pixel }] },
        { toolCallId: 'failed', title: 'image_gen.imagegen', status: 'error', outputText: 'The image service returned an error' },
      ]);
    });

    it('MCP 工具记成 namespace + 名字:按 mcp__<server>__<tool> 认成 MCP 调用(#6900,手机看 Codex 会话)', async () => {
      const call = (name: string, namespace: string, args: unknown) => JSON.stringify({
        timestamp: '2026-10-05T08:25:43.440Z',
        type: 'response_item',
        payload: { type: 'function_call', name, namespace, arguments: JSON.stringify(args), call_id: `call_${name}` },
      });
      const { timeline } = await build([
        call('catalog_call', 'mcp__gugu', { tool: 'l3-dice__roll', args: {} }),
        call('spawn_agent', 'multi_agent_v1', {}),
      ]);
      const tools = collectItems(timeline.getSnapshot().turns).filter((item): item is ToolCallItem => item.kind.endsWith('-tool-call'));
      expect(tools.map((tool) => toolDisplayName(tool))).toEqual(['l3-dice__roll', 'spawn_agent']);
      expect(tools[0]).toMatchObject({ kind: 'mcp-tool-call', server: 'gugu', tool: 'catalog_call' });
    });

    // 148 10-14(旁观的活画面):手机看的是这份记录。MCP 工具的结果 codex 记成 input_text / input_image(mac1 实抓:
    // app_check 的 4 张图各一条 input_image,image_url 是 data: 地址);图要像实时 ACP 流那样成 content 里的 image 块。
    it('MCP 工具结果里的图成 image 块:按顺序留下,文字照旧是 outputText;只回文字的调用没有图(阴控)', async () => {
      const line = (payload: unknown) => JSON.stringify({ timestamp: '2026-10-14T09:19:00.000Z', type: 'response_item', payload });
      const call = (id: string) => line({ type: 'function_call', name: 'catalog_call', namespace: 'mcp__gugu', arguments: JSON.stringify({ tool: 'app_check', args: { tab_kind: 'op-probe.main' } }), call_id: id });
      const { timeline } = await build([
        call('call_pictures'),
        line({
          type: 'function_call_output',
          call_id: 'call_pictures',
          output: [
            { type: 'input_text', text: 'Wall time: 3.7 seconds\nOutput:' },
            { type: 'input_text', text: 'Picture: 952 wide, light' },
            { type: 'input_image', image_url: 'data:image/jpeg;base64,/9j/AAAA', detail: 'auto' },
            { type: 'input_image', image_url: 'data:image/png;base64,iVBORBBBB', detail: 'auto' },
          ],
        }),
        call('call_text'),
        line({ type: 'function_call_output', call_id: 'call_text', output: [{ type: 'input_text', text: 'only words' }] }),
      ]);
      const tools = collectItems(timeline.getSnapshot().turns).filter((item): item is ToolCallItem => item.kind.endsWith('-tool-call'));
      const [pictures, words] = tools;
      expect(pictures.images).toEqual([
        { mimeType: 'image/jpeg', data: '/9j/AAAA' },
        { mimeType: 'image/png', data: 'iVBORBBBB' },
      ]);
      expect(pictures.outputText).toBe('Wall time: 3.7 seconds\nOutput:\nPicture: 952 wide, light');
      expect(words.outputText).toBe('only words');
      expect(words).not.toHaveProperty('images');
    });

    // Code mode (11-23, a real record): the model's call is `exec` and its script output; the MCP call the script made,
    // with its server, tool, arguments and result, is only in the `McpToolCall` item. A widget_send there is drawn on the
    // task page from that receipt, so it must come out of the record as the same MCP call the live stream shows.
    it('a code-mode MCP call is read from its McpToolCall item: a widget_send there is a sent widget message', async () => {
      const lines = (await readFile(new URL('../__fixtures__/codex-code-mode-widget-send.jsonl', import.meta.url), 'utf8')).split('\n').filter(Boolean);
      const { timeline } = await build(lines);
      const tools = collectItems(timeline.getSnapshot().turns).filter((item): item is ToolCallItem => item.kind.endsWith('-tool-call'));
      expect(tools.map((tool) => tool.kind)).toEqual(['unknown-tool-call', 'mcp-tool-call']);
      expect(tools[1]).toMatchObject({ server: 'gugu', tool: 'catalog_call', status: 'done' });
      expect(sentMessageOf(tools[1]!)).toMatchObject({ id: '00000000-0000-4000-8000-0000000000b1', chat_id: '00000000-0000-4000-8000-0000000000d1', content_type: 'widget' });
    });

    // 复核 10f3ea946c:同一批图别存两份(rawOutput 一份、images 一份 —— 真记录里存档 6.7 → 13.4 MB)。
    // 每一项都成了块,就不再留 rawOutput;有一项没成块(这里是不是 data: 地址的图),整份照旧留着,一点不丢。
    it('结果只存一份:每一项都成了块就没有 rawOutput;有一项没成块,整份 rawOutput 照留(阳控)', async () => {
      const line = (payload: unknown) => JSON.stringify({ timestamp: '2026-10-15T08:20:00.000Z', type: 'response_item', payload });
      const call = (id: string) => line({ type: 'function_call', name: 'catalog_call', namespace: 'mcp__gugu', arguments: '{}', call_id: id });
      const linked = [
        { type: 'input_text', text: 'Picture: 952 wide, light' },
        { type: 'input_image', image_url: 'https://example.invalid/a.png', detail: 'auto' },
      ];
      const { timeline } = await build([
        call('call_carried'),
        line({
          type: 'function_call_output',
          call_id: 'call_carried',
          output: [
            { type: 'input_text', text: 'Picture: 952 wide, light' },
            { type: 'input_image', image_url: 'data:image/jpeg;base64,/9j/AAAA', detail: 'auto' },
          ],
        }),
        call('call_linked'),
        line({ type: 'function_call_output', call_id: 'call_linked', output: linked }),
      ]);
      const tools = collectItems(timeline.getSnapshot().turns).filter((item): item is ToolCallItem => item.kind.endsWith('-tool-call'));
      const [carried, partly] = tools;
      expect(carried.images).toEqual([{ mimeType: 'image/jpeg', data: '/9j/AAAA' }]);
      expect(carried).not.toHaveProperty('rawOutput');
      expect(String(partly.rawOutput)).toContain('https://example.invalid/a.png');
    });

    it('function_call_output 到了才算完成', async () => {
      const { timeline } = await build();
      const tools = collectItems(timeline.getSnapshot().turns).filter(
        (item): item is ToolItemView => item.kind.endsWith('-tool-call')
      );
      expect(tools.some((tool) => tool.status === 'done')).toBe(true);
    });

    it('阴控：没有 function_call_output 时工具状态不是 completed', async () => {
      const lines = await fixtureLines();
      // 连 task_complete 一起去掉：一轮收尾时 reducer 会把 running 的工具结成 done
      // （finalizeItems，既有行为）。留着它，这条阴控会为了一个与"有没有 output"无关的
      // 理由变红/变绿，判的就不是它要判的那件事。
      const trimmed = lines.filter(
        (line) => !line.includes('"function_call_output"') && !line.includes('"task_complete"')
      );
      expect(trimmed.length).toBeLessThan(lines.length);

      const { timeline } = await build(trimmed);
      const tools = collectItems(timeline.getSnapshot().turns).filter(
        (item): item is ToolItemView => item.kind.endsWith('-tool-call')
      );
      expect(tools.length).toBeGreaterThan(0);
      expect(tools.every((tool) => tool.status !== 'done')).toBe(true);
    });

    it('追加一行后，订阅者收到增量', async () => {
      const { file, timeline } = await build();
      const seen: TimelineAfterResult[] = [];
      // 等订阅者真的收到一批(fs.watch 或下一拍轮询,谁先到都算),❌ 押一个墙钟期限。
      let delivered!: () => void;
      const firstDelivery = new Promise<void>((resolve) => (delivered = resolve));
      disposers.push(
        timeline.subscribe(timeline.getSnapshot().cursor, (result) => {
          seen.push(result);
          delivered();
        })
      );

      await appendFile(
        file,
        JSON.stringify({
          timestamp: '2026-09-04T10:00:00.000Z',
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: '尾读到了' }]
          }
        }) + '\n'
      );

      await awaitPending('subscriber receives the appended line', firstDelivery);
      const texts = seen
        .flatMap((result) => (result.ok ? result.batch.turns : result.snapshot.turns))
        .flatMap((turn) => collectItems([turn]))
        .filter((item) => item.kind === 'message')
        .map((item) => (item as { text: string }).text);
      expect(texts.join('')).toContain('尾读到了');
    });

    // #980:咕咕驱动的 codex(app-server,0.16x)一轮里常插进几十条输入(实测一份 rollout 459 条输入、45 个 task_started),
    // turn_context 也比 task_started 多(113 个,却只有 45 个不同的 turn_id:压缩后同一轮再写一遍)。codex 自己的轮就是
    // task_started 那 45 个;活运行时同样按原生轮分(cell.ts 把轮里插进来的输入记成 steering,适配器重放时也打 guguSteering)。
    // ⇒ 只有 task_started 开轮;压缩后重写的 turn_context、`item_completed` 里的 UserMessage 都不开,轮里的输入全是 steering。
    it('app-server 记录:压缩后重写的 turn_context 不开新轮,轮里插进来的输入都留在这一轮里', async () => {
      const line = (type: string, payload: Record<string, unknown>) => JSON.stringify({ timestamp: '2026-10-30T01:00:00.000Z', type, payload });
      const user = (text: string, id: string) => [
        line('response_item', { type: 'message', role: 'user', id: `msg_${id}`, content: [{ type: 'input_text', text }] }),
        // app-server 另记一条同一句话的条目:❌ 再算一次。
        line('event_msg', { type: 'item_completed', item: { type: 'UserMessage', id, content: [{ type: 'text', text }] } }),
      ];
      const context = (turn: string) => line('turn_context', { turn_id: turn, root_turn_id: turn, cwd: '/w', model: 'm' });
      const { timeline } = await build([
        line('event_msg', { type: 'task_started', turn_id: 'turn-a', root_turn_id: 'turn-a' }),
        context('turn-a'),
        ...user('第一句', 'u1'),
        line('response_item', { type: 'function_call', name: 'app_check', namespace: 'mcp__gugu', arguments: '{}', call_id: 'call_a' }),
        ...user('插进来的第二句', 'u2'),
        line('response_item', { type: 'function_call_output', call_id: 'call_a', output: 'ok' }),
        line('compacted', { message: '', replacement_history: [] }),
        context('turn-a'),
        line('event_msg', { type: 'item_completed', item: { type: 'ContextCompaction', id: 'c1' } }),
        ...user('压缩后插进来的第三句', 'u3'),
        line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '三句都收到' }] }),
        line('event_msg', { type: 'task_complete', turn_id: 'turn-a', last_agent_message: null }),
        line('event_msg', { type: 'task_started', turn_id: 'turn-b', root_turn_id: 'turn-b' }),
        context('turn-b'),
        ...user('下一轮', 'u4'),
        line('event_msg', { type: 'task_complete', turn_id: 'turn-b', error: { message: 'boom' }, last_agent_message: null }),
      ]);
      const turns = timeline.getSnapshot().turns;
      const users = (turn: (typeof turns)[number]) => turn.items.flatMap((item) => item.kind === 'message' && item.role === 'user' ? [item.text] : []);
      expect(turns.map(users)).toEqual([['第一句', '插进来的第二句', '压缩后插进来的第三句'], ['下一轮']]);
      expect(turns.map((turn) => turn.outcome?.kind)).toEqual(['done', 'error']);
    });

    // The rollout of a `/compact` (gpu2 11-30, Codex via app-server): Codex completes an item for every reply and
    // reasoning it shows, just before writing that output; the compaction's own model output (the handoff summary) has
    // none, and its end is the `ContextCompaction` item. Read as replies, the summary was a reply above `/compact` and
    // the turn held no compaction, so the running turn never found its recorded twin and stayed "compacting".
    describe('a /compact turn', () => {
      const line = (type: string, payload: Record<string, unknown>) => JSON.stringify({ timestamp: '2026-11-30T02:04:18.000Z', type, payload });
      const answered = [
        line('event_msg', { type: 'task_started', turn_id: 'turn-a' }),
        line('response_item', { type: 'message', role: 'user', id: 'msg_u', content: [{ type: 'input_text', text: 'reply ok' }] }),
        line('event_msg', { type: 'item_completed', item: { type: 'UserMessage', id: 'u1' } }),
        line('event_msg', { type: 'item_completed', item: { type: 'Reasoning', id: 'rs_a' } }),
        line('response_item', { type: 'reasoning', id: 'rs_a', summary: [{ type: 'summary_text', text: 'thinking about ok' }] }),
        line('event_msg', { type: 'item_completed', item: { type: 'AgentMessage', id: 'msg_a' } }),
        line('response_item', { type: 'message', role: 'assistant', id: 'msg_a', phase: 'final_answer', content: [{ type: 'output_text', text: 'ok' }] }),
        line('event_msg', { type: 'task_complete', turn_id: 'turn-a', last_agent_message: 'ok' }),
      ];
      const compactTurn = (end: 'compacted' | 'none') => [
        line('event_msg', { type: 'task_started', turn_id: 'turn-c' }),
        line('response_item', { type: 'reasoning', id: 'rs_c', summary: [{ type: 'summary_text', text: 'Summarizing the task' }] }),
        line('response_item', { type: 'message', role: 'assistant', id: 'msg_c', phase: 'final_answer', content: [{ type: 'output_text', text: '## Handoff summary' }] }),
        ...(end === 'compacted' ? [
          line('compacted', { message: 'Another language model … ## Handoff summary', replacement_history: [] }),
          line('event_msg', { type: 'item_completed', item: { type: 'ContextCompaction', id: 'cmp_1' } }),
        ] : []),
        line('event_msg', { type: 'task_complete', turn_id: 'turn-c', last_agent_message: null }),
      ];
      const kinds = (turn: { items: readonly { kind: string }[] }) => turn.items.map((item) => item.kind);

      it('is a completed compaction holding the summary, with no reply and no thinking of its own', async () => {
        const { timeline } = await build([...answered, ...compactTurn('compacted')]);
        const [first, compact] = timeline.getSnapshot().turns;
        expect(kinds(first!)).toEqual(['message', 'thinking', 'message']);
        expect(kinds(compact!)).toEqual(['compaction']);
        expect(compact!.items[0]).toMatchObject({ kind: 'compaction', compactionId: 'cmp_1', status: 'completed', summary: '## Handoff summary' });
        expect(compact!.outcome?.kind).toBe('done');
      });

      it('control: an output Codex completed no item for, in a turn with no compaction, is still read at its end', async () => {
        const { timeline } = await build([...answered, ...compactTurn('none')]);
        const texts = timeline.getSnapshot().turns[1]!.items.flatMap((item) => item.kind === 'message' ? [item.text] : []);
        expect(texts).toEqual(['## Handoff summary']);
      });
    });

    describe('thread_rolled_back', () => {
      const line = (type: string, payload: Record<string, unknown>) => JSON.stringify({ timestamp: '2026-07-17T01:00:00.000Z', type, payload });
      const rollback = line('event_msg', { type: 'thread_rolled_back', num_turns: 1 });
      const turn = (id: string, text: string | null, end: 'task_complete' | 'turn_aborted') => [
        line('event_msg', { type: 'task_started', turn_id: id }),
        ...(text === null ? [] : [line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] })]),
        line('event_msg', { type: end, turn_id: id }),
      ];
      const userTexts = (timeline: Awaited<ReturnType<typeof build>>['timeline']) =>
        timeline.getSnapshot().turns.map((one) => one.items.flatMap((item) => item.kind === 'message' && item.role === 'user' ? [item.text] : []));

      // Codex's own history (app-server ThreadHistoryBuilder) drops the last N turns still in it; each task_started is one,
      // an empty one too. The rolled-back lines stay in the file.
      it('drops the last turns still in the thread, an empty turn being one, and never a turn already dropped', async () => {
        const { timeline } = await build([
          ...turn('t1', '一', 'task_complete'),
          ...turn('t2', '二', 'turn_aborted'), rollback,
          ...turn('t3', '三', 'task_complete'),
          ...turn('t4', null, 'turn_aborted'), rollback,
          ...turn('t5', '五', 'turn_aborted'), rollback,
          ...turn('t6', '六', 'turn_aborted'), rollback,
          ...turn('t7', '七', 'task_complete'),
        ]);
        expect(userTexts(timeline)).toEqual([['一'], ['三'], ['七']]);
      });

      it('a rollback written while tailing takes the turn back out', async () => {
        const { file, timeline } = await build([...turn('t1', '一', 'task_complete')]);
        const after = async (lines: string[], expected: string[][]) => {
          const shown = new Promise<void>((resolve) => {
            const check = () => { if (JSON.stringify(userTexts(timeline)) === JSON.stringify(expected)) resolve(); };
            disposers.push(timeline.subscribe(timeline.getSnapshot().cursor, check));
          });
          await appendFile(file, lines.join('\n') + '\n');
          await awaitPending('the timeline shows the appended turns', shown);
        };
        await after(turn('t2', '二', 'turn_aborted'), [['一'], ['二']]);
        await after([rollback], [['一']]);
        await after(turn('t3', '三', 'task_complete'), [['一'], ['三']]);
      });
    });
  });

  it('task_complete 出边界，task_started 不出', async () => {
    const { root } = await stage();
    const all = await startAll(
      createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] })
    );
    const bounds = boundaryEntries(all);
    expect(bounds).toHaveLength(1);
    expect(bounds[0].boundary).toEqual({ kind: 'turn_end', stopReason: 'end_turn' });

    // 阳性对照：这份记录里 task_started 有两条 —— 只出一条边界不是因为 event_msg 整路没读到。
    const lines = await fixtureLines();
    const starts = lines
      .map((line) => JSON.parse(line) as { payload?: { type?: string } })
      .filter((record) => record.payload?.type === 'task_started');
    expect(starts.length).toBeGreaterThan(1);
  });

  it('task_complete 带 error ⇒ 这一轮失败(codex 自己就按这一格判 Failed)', async () => {
    const lines = await fixtureLines();
    const failed = lines.map((line) => {
      const record = JSON.parse(line) as { type?: string; payload?: { type?: string } & Record<string, unknown> };
      if (record.type !== 'event_msg' || record.payload?.type !== 'task_complete') return line;
      return JSON.stringify({ ...record, payload: { ...record.payload, error: { message: GATEWAY_REFUSAL, codex_error_info: 'other' } } });
    });
    // 对照:改的确实是那条收尾行 —— 没有 task_complete 的话这条用例什么都没测。
    expect(failed.join('\n')).not.toBe(lines.join('\n'));
    const { root } = await stage(failed);
    const bounds = boundaryEntries(
      await startAll(createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] }))
    );
    expect(bounds.map((bound) => bound.boundary)).toEqual([{ kind: 'turn_failed', detail: GATEWAY_REFUSAL }]);
    // A turn rebuilt from the rollout says what the gateway said, as the live turn did (not just "could not be completed").
    const timeline = await createSessionTimeline(createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] }), { sessionId: 'codex-failed' });
    disposers.push(() => timeline.dispose());
    expect(timeline.getSnapshot().turns.at(-1)?.outcome).toEqual({ kind: 'error', reason: 'prompt_failed', detail: GATEWAY_REFUSAL,
      said: 'Chat Completions search uses web_search_options or enable_search, not a hosted tool declaration' });
  });


  it('#6357 带存档重开:关着时写进来的新一轮,键与整份重读一致(❌ 不许从 0 重编号撞上存档里的旧键)', async () => {
    const lines = await fixtureLines();
    // 夹具里有两轮(第 2 条 task_started 在第 11 行):存档停在第一轮之后,第二轮在「关着」时写入。
    const cut = lines.findIndex((line, i) => i > 3 && line.includes('"task_started"'));
    expect(cut).toBeGreaterThan(0);
    const { root, file } = await stage(lines.slice(0, cut));
    const locator = { harness: 'codex' as const, providerSessionId: THREAD_ID, roots: [root] };

    const first = createCodexJsonlSource(locator);
    await startAll(first);
    const resume = await first.resumePoint!();
    first.stop();
    expect(resume).not.toBeNull();

    await appendFile(file, lines.slice(cut).join('\n') + '\n');
    const again = createCodexJsonlSource(locator);
    const tail: RecordEntry[] = [];
    disposers.push(() => again.stop());
    await again.start({ onEntries: (batch) => tail.push(...batch), onReset: () => {} }, resume!);

    // 判据:续读出来的每一条,键都与「整份从头读」里同一条记录的键逐字相同。
    const full = await startAll(createCodexJsonlSource(locator));
    const fullKeys = full.map((entry) => entry.key);
    const tailKeys = tail.map((entry) => entry.key);
    expect(tailKeys.length).toBeGreaterThan(0);
    expect(fullKeys.slice(fullKeys.length - tailKeys.length)).toEqual(tailKeys);
    // 第二轮的 user 输入必须在续读结果里,且不与第一轮的任何键同名。
    const firstKeys = new Set(fullKeys.slice(0, fullKeys.length - tailKeys.length));
    expect(tailKeys.filter((key) => firstKeys.has(key))).toEqual([]);
  });

  // #7035 终端腿的 request_user_input:形状照 codex 0.153.4 的真实 rollout(在选择器上按 Esc 打断)。
  describe('request_user_input 进结算(#7035)', () => {
    const CALL = 'call_ef3d3eb54d054e18a883eb05a4fc1f25';
    const asked = JSON.stringify({
      timestamp: '2026-10-08T16:45:24.021Z',
      type: 'response_item',
      payload: {
        type: 'function_call',
        name: 'request_user_input',
        arguments: JSON.stringify({
          questions: [{
            header: 'Color',
            id: 'color',
            question: 'Which color do you prefer?',
            options: [{ label: 'Red', description: 'Choose red.' }, { label: 'Blue', description: 'Choose blue.' }],
          }],
        }),
        call_id: CALL,
      },
    });
    const aborted = JSON.stringify({
      timestamp: '2026-10-08T16:45:25.567Z',
      type: 'response_item',
      payload: { type: 'function_call_output', call_id: CALL, output: 'aborted by user after 1.5s' },
    });

    async function open(lines: string[], answerableQuestions: boolean) {
      const staged = await stage([...(await fixtureLines()), ...lines]);
      const source = createCodexJsonlSource(
        { harness: 'codex', providerSessionId: THREAD_ID, roots: [staged.root] },
        { pollIntervalMs: 60_000 }
      );
      const timeline = await createSessionTimeline(source, { sessionId: 'conv-codex', answerableQuestions });
      disposers.push(() => timeline.dispose());
      const settlement = () => timeline.getSnapshot().settlements.find((s) => s.itemId === CALL);
      return { ...staged, timeline, settlement };
    }

    it('问出来:题目原样带上,选择器开着', async () => {
      const { timeline, settlement } = await open([asked], true);
      expect(settlement()).toMatchObject({
        kind: 'question',
        origin: { source: 'harness-question' },
        state: 'pending',
        questions: [{
          question: 'Which color do you prefer?',
          header: 'Color',
          multiSelect: false,
          options: [{ optionId: 'Red', description: 'Choose red.' }, { optionId: 'Blue', description: 'Choose blue.' }],
        }],
      });
      expect(timeline.questionOpen(CALL)).toBe(true);
    });

    it('Esc 打断后记录里有了「aborted by user」⇒ 选择器关了', async () => {
      const { file, timeline, settlement } = await open([asked], true);
      await appendFile(file, aborted + '\n');
      await timeline.catchUp();
      expect(timeline.questionOpen(CALL)).toBe(false);
      expect(settlement()).toMatchObject({ resultRecorded: true });
    });

    it('阴性对照:宿主答不了 ⇒ 不带题目', async () => {
      const { settlement } = await open([asked], false);
      expect(settlement()).toMatchObject({ kind: 'question', state: 'pending' });
      expect(settlement()?.questions).toBeUndefined();
    });

    // 10-12 评审:没人在咕咕里认领、codex 自己做完的一问,答没答不能看「正常结束」—— codex 没答的几种结局都是正常输出。
    // 输出原文取自 mac1 ~/.codex/sessions 里出现过的全部 12 次 request_user_input(1 次真回答,11 次没答)。
    it.each([
      ['选择器上按 Esc', 'aborted by user after 1.5s', 'cancelled'],
      ['Default 模式下不能问(mac1 7 次)', 'request_user_input is unavailable in Default mode', 'cancelled'],
      ['咕咕适配器渲染不出来,如实回的空答案(2 次)', '{"answers":{}}', 'cancelled'],
      ['只有根线程能问', 'request_user_input can only be used by the root thread', 'cancelled'],
      ['fenced JSON is display text, not a recorded answer', '```json\n{"answers":{"color":{"answers":["Blue"]}}}\n```', 'cancelled'],
      ['真回答(1 次)', '{"answers":{"color":{"answers":["Blue"]}}}', 'resolved'],
    ] as const)('没人认领、codex 做完:%s ⇒ %s', async (_case, output, state) => {
      const { file, timeline, settlement } = await open([asked], true);
      await appendFile(file, JSON.stringify({
        timestamp: '2026-10-08T16:45:25.567Z',
        type: 'response_item',
        payload: { type: 'function_call_output', call_id: CALL, output },
      }) + '\n');
      await timeline.catchUp();
      expect(settlement()).toMatchObject({ state, resolvedBy: null, resultRecorded: true });
    });
  });
});
describe('disk-backed Codex resume', () => {
  const line = (type: string, payload: object) => JSON.stringify({ type, payload });
  const user = (text: string) => line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
  const turn = (id: string, text: string) => [
    line('event_msg', { type: 'task_started', turn_id: id }), user(text), line('event_msg', { type: 'task_complete' }),
  ];
  const meta = (threadId: string, bytes: number, count: number) => line('session_meta', {
    history_base: { thread_id: threadId, end_byte_offset: bytes, end_ordinal_exclusive: count },
  });

  async function collect(source: SessionRecordSource, resume?: Awaited<ReturnType<NonNullable<SessionRecordSource['resumePoint']>>>) {
    const entries: RecordEntry[] = [];
    let resets = 0;
    disposers.push(() => source.stop());
    await source.start({
      onEntries(batch) { entries.push(...batch); },
      onReset() { entries.length = 0; resets++; },
    }, resume ?? undefined);
    return { entries, get resets() { return resets; } };
  }

  it('keeps history and a long held output out of the resume point and restores them from disk', async () => {
    const { root, file } = await stage(turn('first', 'one'));
    const locator = { harness: 'codex' as const, providerSessionId: THREAD_ID, roots: [root] };
    const options = { indexFile: join(root, 'decoder') };
    const before = createCodexJsonlSource(locator, options);
    await collect(before);
    const small = await before.resumePoint!();
    before.stop();

    const oldHistory = Array.from({ length: 1200 }, (_, n) => [
      line('event_msg', { type: 'task_started', turn_id: `old-${n}` }),
      line('response_item', { type: 'function_call', namespace: 'collaboration', name: 'spawn_agent',
        call_id: `historical-call-${n}`, arguments: JSON.stringify({ message: 'A long call record '.repeat(10), model: 'model' }) }),
      line('event_msg', { type: 'task_complete' }),
    ]).flat();
    const heldText = 'Unsettled assistant text '.repeat(4000);
    const held = [
      line('event_msg', { type: 'task_started', turn_id: 'held' }),
      user('keep it until completion'),
      line('event_msg', { type: 'item_completed', item: { type: 'AgentMessage', id: 'first-output' } }),
      line('response_item', { type: 'message', role: 'assistant', id: 'deferred',
        content: [{ type: 'output_text', text: heldText }] }),
    ];
    await appendFile(file, [...oldHistory, ...held].join('\n') + '\n');

    const withHistory = createCodexJsonlSource(locator, options);
    await collect(withHistory, small);
    const saved = await withHistory.resumePoint!();
    expect(Buffer.byteLength(JSON.stringify(saved))).toBeLessThan(2048);
    expect(Buffer.byteLength(JSON.stringify(saved)) - Buffer.byteLength(JSON.stringify(small))).toBeLessThan(256);
    expect(saved?.data).toMatchObject({ root: { data: { generation: expect.any(String) } } });
    withHistory.stop();
    await appendFile(file, line('event_msg', { type: 'item_completed', item: { type: 'AgentMessage', id: 'deferred' } }) + '\n');

    const prefix = vi.spyOn(TailReader.prototype, 'readPrefix');
    const full = vi.spyOn(TailReader.prototype, 'readInitial');
    try {
      const reopened = createCodexJsonlSource(locator, options);
      const suffix = await collect(reopened, saved);
      expect(suffix.resets).toBe(0);
      expect(prefix).not.toHaveBeenCalled();
      expect(full).not.toHaveBeenCalled();
      expect(suffix.entries).toMatchObject([{ event: { kind: 'message', role: 'assistant', text: heldText } }]);
      const stable = await reopened.resumePoint!();
      expect(await reopened.resumePoint!()).toEqual(stable);
    } finally {
      prefix.mockRestore();
      full.mockRestore();
    }
  });

  it('reopens a failed Codex delivery from the last committed decoder generation', async () => {
    const { root, file } = await stage(turn('one', 'committed'));
    const locator = { harness: 'codex' as const, providerSessionId: THREAD_ID, roots: [root] };
    const options = { indexFile: join(root, 'decoder'), tailDriver: 'external' as const };
    const source = createCodexJsonlSource(locator, options);
    disposers.push(() => source.stop());
    const deliver = vi.fn();
    await source.start({ onEntries: deliver, onReset: () => {} });
    const committed = await source.resumePoint!();
    expect(committed).not.toBeNull();
    const failedTurn = turn('two', 'failed');
    await appendFile(file, failedTurn.join('\n') + '\n');
    deliver.mockRejectedValueOnce(new Error('Codex delivery failed'));
    await expect(source.catchUp!()).rejects.toThrow('Codex delivery failed');
    await expect(source.resumePoint!()).rejects.toThrow('Codex delivery failed');
    await appendFile(file, turn('three', 'later').join('\n') + '\n');
    await expect(source.catchUp!()).rejects.toThrow('Codex delivery failed');
    source.stop();

    const { entries, resets } = await collect(createCodexJsonlSource(locator, options), committed);
    expect(resets).toBe(0);
    expect(entries.flatMap(entry => entry.event?.kind === 'message' ? [entry.event.text] : []))
      .toEqual(['failed', 'later']);
  });

  it('resumes a completed rollback without re-reading its discarded branch', async () => {
    const rollback = line('event_msg', { type: 'thread_rolled_back', num_turns: 1 });
    const { root, file } = await stage([...turn('one', 'preserved'), ...turn('two', 'discarded'), rollback]);
    const locator = { harness: 'codex' as const, providerSessionId: THREAD_ID, roots: [root] };
    const options = { indexFile: join(root, 'decoder') };
    const source = createCodexJsonlSource(locator, options);
    const first = await collect(source);
    expect(first.resets).toBe(1);
    expect(JSON.stringify(first.entries)).toContain('preserved');
    expect(JSON.stringify(first.entries)).not.toContain('discarded');
    const saved = await source.resumePoint!();
    source.stop();
    await appendFile(file, turn('three', 'after rollback').join('\n') + '\n');
    const full = await collect(createCodexJsonlSource(locator, { readMode: 'snapshot' }));
    const reread = vi.spyOn(TailReader.prototype, 'readInitial');
    try {
      const suffix = await collect(createCodexJsonlSource(locator, options), saved);
      expect(suffix.resets).toBe(0);
      expect(reread).not.toHaveBeenCalled();
      expect(recordProjection([...first.entries, ...suffix.entries])).toEqual(recordProjection(full.entries));
    } finally {
      reread.mockRestore();
    }
  });

  it('continues through a new Codex segment, reusing only the declared parent prefix', async () => {
    const parent = turn('parent', 'before branch');
    const contents = parent.join('\n') + '\n';
    const { root, file } = await stage([...parent, ...turn('past-fork', 'past cutoff')]);
    const locator = { harness: 'codex' as const, providerSessionId: THREAD_ID, roots: [root] };
    const options = { indexFile: join(root, 'decoder') };
    const source = createCodexJsonlSource(locator, options);
    const initial = await collect(source);
    expect(JSON.stringify(initial.entries)).toContain('past cutoff');

    const tail = file.replace('07-03-21', '08-03-21').replace('.jsonl', '_continuation.jsonl');
    await writeFile(tail, [meta(THREAD_ID, Buffer.byteLength(contents), parent.length), ...turn('new-file', 'continued')].join('\n') + '\n');
    await source.catchUp?.();
    expect(initial.resets).toBe(1);
    expect(JSON.stringify(initial.entries)).not.toContain('past cutoff');
    expect(JSON.stringify(initial.entries)).toContain('before branch');
    expect(JSON.stringify(initial.entries)).toContain('continued');
    const saved = await source.resumePoint!();
    source.stop();

    await appendFile(tail, turn('next', 'direct suffix').join('\n') + '\n');
    const full = await collect(createCodexJsonlSource(locator, { readMode: 'snapshot' }));
    const replayPrefix = vi.spyOn(TailReader.prototype, 'readPrefix');
    try {
      const suffix = await collect(createCodexJsonlSource(locator, options), saved);
      expect(suffix.resets).toBe(0);
      expect(replayPrefix).not.toHaveBeenCalled();
      expect(recordProjection([...initial.entries, ...suffix.entries])).toEqual(recordProjection(full.entries));
    } finally {
      replayPrefix.mockRestore();
    }
  });

  it('continues from a committed byte inside a large parent prefix', async () => {
    const parentId = '019ed98a-bbbd-7f63-a9aa-04e0760a80c2';
    const parentRows = Array.from({ length: 260 }, (_, i) => turn(`parent-${i}`, `父轮 ${i} ${'正文'.repeat(1050)}`)).flat();
    const contents = parentRows.join('\n') + '\n';
    const prefixBytes = Buffer.byteLength(contents);
    const { root, file } = await stage([
      meta(parentId, prefixBytes, parentRows.length), ...turn('fork', 'newer record'),
    ]);
    await writeFile(file.replace(THREAD_ID, parentId), contents);
    const locator = { harness: 'codex' as const, providerSessionId: THREAD_ID, roots: [root] };
    const options = { indexFile: join(root, 'decoder') };
    const source = createCodexJsonlSource(locator, options);
    disposers.push(() => source.stop());
    const initial: RecordEntry[] = [];
    const interruption: { resume?: SessionRecordResume; bytes?: number } = {};
    await source.start({
      onEntries(batch) { initial.push(...batch); },
      onReset() { initial.length = 0; },
      async onCheckpoint() {
        const budget = { remainingBytes: prefixBytes * 3 };
        const resume = await source.resumePoint!(budget);
        if (!resume) return;
        interruption.resume = resume;
        interruption.bytes = prefixBytes * 3 - budget.remainingBytes;
        source.stop();
      },
    });
    expect(interruption.bytes).toBeGreaterThan(0);
    expect(interruption.bytes).toBeLessThan(prefixBytes);
    expect(interruption.resume).not.toBeNull();

    const complete = await collect(createCodexJsonlSource(locator, { readMode: 'snapshot' }));
    const ranges = vi.spyOn(TailReader.prototype, 'readPrefix');
    try {
      const continued = await collect(createCodexJsonlSource(locator, options), interruption.resume);
      expect(continued.resets).toBe(0);
      expect(ranges.mock.calls).toHaveLength(1);
      expect(ranges.mock.calls[0]).toEqual([prefixBytes, expect.any(Function), {
        startByteOffset: interruption.bytes,
      }]);
      expect(recordProjection([...initial, ...continued.entries])).toEqual(recordProjection(complete.entries));
    } finally {
      ranges.mockRestore();
    }
  });

  it('does not reuse a saved decoder when the parent of a fork has changed', async () => {
    const parentId = '019ed98a-aaad-7f63-a9aa-04e0760a80c2';
    const original = turn('parent', 'original parent').join('\n') + '\n';
    const replacement = turn('parent', 'replaced parent').join('\n') + '\n';
    const { root, file } = await stage([
      meta(parentId, Buffer.byteLength(original), 3), ...turn('fork', 'fork input'),
    ]);
    const parentFile = file.replace(THREAD_ID, parentId);
    await writeFile(parentFile, original);
    const locator = { harness: 'codex' as const, providerSessionId: THREAD_ID, roots: [root] };
    const options = { indexFile: join(root, 'decoder') };
    const source = createCodexJsonlSource(locator, options);
    const originalView = await collect(source);
    expect(JSON.stringify(originalView.entries)).toContain('original parent');
    const saved = await source.resumePoint!();
    source.stop();

    await rename(parentFile, parentFile + '.previous');
    await writeFile(parentFile, replacement);
    const rebuilt = await collect(createCodexJsonlSource(locator, options), saved);
    expect(rebuilt.resets).toBe(1);
    expect(JSON.stringify(rebuilt.entries)).toContain('replaced parent');
    expect(JSON.stringify(rebuilt.entries)).toContain('fork input');
  });
});

describe('large tool outputs', () => {
  it('leaves a settled large output in the rollout and reads it back from its line; a small one stays inline', async () => {
    const big = `BEGIN ${'第一行 rollout output\n'.repeat(300)} END`;
    const line = (type: string, payload: object) => JSON.stringify({ type, timestamp: '2026-06-18T07:03:21Z', payload });
    const { root, file } = await stage([
      line('event_msg', { type: 'task_started' }),
      line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'show the log' }] }),
      line('response_item', { type: 'function_call', name: 'exec_command', call_id: 'big', arguments: '{"cmd":"cat log"}' }),
      line('response_item', { type: 'function_call_output', call_id: 'big', output: big }),
      line('response_item', { type: 'function_call', name: 'exec_command', call_id: 'small', arguments: '{"cmd":"pwd"}' }),
      line('response_item', { type: 'function_call_output', call_id: 'small', output: 'ok' }),
      line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'done' }] }),
      line('event_msg', { type: 'task_complete' }),
      line('event_msg', { type: 'task_started' }),
      line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'next' }] }),
    ]);
    const locator = { harness: 'codex' as const, providerSessionId: THREAD_ID, roots: [root] };
    const timeline = await createSessionTimeline(createCodexJsonlSource(locator), { sessionId: 'codex-held-output' });
    disposers.push(() => timeline.dispose());
    const live = timeline.getSnapshot().turns.flatMap(turn => turn.items);
    expect(live.find(item => 'toolCallId' in item && item.toolCallId === 'big')).toHaveProperty('outputText', big);
    const settled = timeline.displaySlice!().turns.flatMap(row => row.turn.items);
    const held = settled.find(item => 'toolCallId' in item && item.toolCallId === 'big') as ToolCallItem;
    const inline = settled.find(item => 'toolCallId' in item && item.toolCallId === 'small') as ToolCallItem;
    expect(held.outputText).toBeUndefined();
    expect(inline.outputText).toBe('ok');
    expect(inline.outputRecord).toBeUndefined();
    const decode = (record: Record<string, unknown>) => codexToolOutputs(record, locator);
    await expect(readToolOutput(file, held.outputRecord!, 'big', decode)).resolves.toEqual({ outputText: big });
    await expect(readToolOutput(file, { ...held.outputRecord!, start: held.outputRecord!.start + 1 }, 'big', decode)).resolves.toBeNull();
    await expect(readToolOutput(file, held.outputRecord!, 'small', decode)).resolves.toBeNull();
    await writeFile(file, (await readFile(file, 'utf8')).replace('第一行', '另一行'));
    await expect(readToolOutput(file, held.outputRecord!, 'big', decode)).resolves.toBeNull();
  });
});
