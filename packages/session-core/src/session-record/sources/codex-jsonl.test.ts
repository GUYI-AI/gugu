import { recordProjection } from '../test-support';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zstdCompressSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { awaitPending } from '../../../../../tests/support/awaitFact';

import type { RecordEntry, SessionRecordSource, TimelineAfterResult } from '../contract';
import { createSessionTimeline } from '../timeline';
import type { FoldCheckpoint } from '../turn-fold';
import {
  boundaryEntries,
  collectItems,
  contentEntries,
  type ContentEntry,
  type ToolItemView
} from '../test-support';
import { toolDisplayName, type ToolCallItem } from '../../acp/models/turns/tool-calls';
import type { TranscriptTurn } from '../../acp/models/turns/turn';
import { createCodexJsonlSource } from './codex-jsonl';
import { readRecordImage } from './record-images';
import { sentChatMessagesOf } from '../sent-message';
import { SessionRecordNotFoundError } from './shared';
import { questionAnswerDelivery } from '@gugu/core/shared/questionAnswer';
import { humanToolResultText } from '@gugu/core/shared/humanToolResult';
import { CODEX_QUESTION_REPLY_TAG, questionReplyText } from '../question-answer';

const FIXTURE = fileURLToPath(new URL('../__fixtures__/codex-rollout.jsonl', import.meta.url));
const THREAD_ID = '019ed98a-a0ce-7f63-a9aa-04e0760a80c2';
/** One turn of a Codex 0.174.0 rollout whose `exec` code made a picture (juma3, Beta 0.3.19, 2026-12-06); ids kept, base64 cut. */
const EXTENSION_IMAGE_FIXTURE = fileURLToPath(new URL('../__fixtures__/codex-0174-image-extension.jsonl', import.meta.url));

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
    const tool = collectItems((await timeline.getSnapshot()).turns).find((item): item is ToolCallItem => item.kind.endsWith('-tool-call'));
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
    const open = async (epoch: string, checkpoint?: FoldCheckpoint | null) => {
      const source = createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] });
      const timeline = await createSessionTimeline(source, { sessionId: 'cursor-owner', newEpoch: () => epoch, checkpoint });
      disposers.push(() => timeline.dispose());
      return timeline;
    };
    const before = await open('publisher-before');
    const savedCursor = (await before.getSnapshot()).cursor;
    const checkpoint = JSON.parse(JSON.stringify(await before.archive!())) as FoldCheckpoint;
    // These host updates were visible to a client, but never reached the last disk archive.
    const hostUpdate = (timeline: typeof before, revision: number) => timeline.syncPendingRequests([
      { itemId: 'host-card', kind: 'permission', title: `Revision ${revision}`, options: [] },
    ]);
    for (let revision = 0; revision < 12; revision++) hostUpdate(before, revision);
    expect((await before.getAfter(savedCursor)).ok).toBe(true);
    const clientCursor = (await before.getSnapshot()).cursor;
    expect(clientCursor.seq).toBeGreaterThan(savedCursor.seq);
    before.dispose();

    const resumed = await open('publisher-after', checkpoint);
    const line = (type: string, payload: object) => JSON.stringify({ type, timestamp: '2026-06-18T08:00:00Z', payload });
    await appendFile(file, [
      line('event_msg', { type: 'task_started' }),
      line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'AFTER_REOPEN' }] }),
      line('event_msg', { type: 'task_complete' }),
    ].join('\n') + '\n');
    await resumed.catchUp();
    // A numeric cursor-ahead check no longer detects the rollback once seq catches up.
    for (let revision = 0; revision <= clientCursor.seq; revision++) hostUpdate(resumed, revision);
    expect((await resumed.getSnapshot()).cursor.seq).toBeGreaterThan(clientCursor.seq);

    const result = (await resumed.getAfter(clientCursor));
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('stale client was given an incomplete incremental batch');
    expect(result.reset).toBe('epoch_changed');
    expect(result.snapshot.cursor.epoch).toBe('publisher-after');
    expect(result.snapshot.turns.flatMap(turn => turn.items).filter(item => item.kind === 'message' && item.text === 'AFTER_REOPEN')).toHaveLength(1);
    const delivered: TimelineAfterResult[] = [];
    const unsubscribe = resumed.subscribe(clientCursor, update => delivered.push(update));
    // A reset's snapshot is read from the store: it is delivered once read.
    await vi.waitFor(() => expect(delivered).toEqual([result]));
    unsubscribe();
  });

  it('preserves the native fixture event and transcript projection', async () => {
    const { root } = await stage();
    const entries = await startAll(createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] }));
    expect(recordProjection(entries)).toMatchSnapshot();
  });

  it('native subagent activity loads its own record, preserving nested ownership and history', async () => {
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
    const source = createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] });
    const timeline = await createSessionTimeline(source, { sessionId: 'native-parent' });
    disposers.push(() => timeline.dispose());
    const snapshot = (await timeline.getSnapshot());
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
    const reopened = await createSessionTimeline(createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] }), {
      sessionId: 'native-parent', checkpoint: archive!,
    });
    disposers.push(() => reopened.dispose());
    expect((await reopened.getSnapshot()).turns).toEqual(snapshot.turns);

    // Only the child advances while the parent file stays unchanged. The composite resume
    // must restore its watcher and recognize follow-up turns with no new user-message item.
    await appendFile(file.replace(THREAD_ID, childId), [
      line('event_msg', { type: 'task_started' }),
      line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'FOLLOW_UP_RESULT' }] }),
      line('event_msg', { type: 'task_complete' }),
    ].join('\n') + '\n');
    await reopened.catchUp();
    const afterFollowup = (await reopened.getSnapshot()).turns.flatMap((turn) => turn.items);
    expect(afterFollowup.filter((item) => item.kind === 'spawn-subagent-tool-call')).toEqual([
      expect.objectContaining({ agentStatus: 'completed', outputText: 'FOLLOW_UP_RESULT' }),
    ]);
    // The child's record alone does not add a row to the parent's timeline.
    expect((await reopened.getSnapshot()).turns).toHaveLength(1);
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
    const turns = (await timeline.getSnapshot()).turns;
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
    const [turn] = (await timeline.getSnapshot()).turns;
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

  it('keeps an App install result typed into the terminal', async () => {
    const installed = humanToolResultText({ tool: 'app_install', request_id: 'r1', result: { installed: true, name: 'Lunch board' } });
    const { root } = await stage([JSON.stringify({ timestamp: '2026-09-07T10:00:00.000Z',
      type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: installed }] } })]);
    const entries = await start(createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] }));
    expect(entries.map((entry) => (entry.event as { text?: string }).text)).toEqual([installed]);
  });

  it('keeps the answer to a question typed into the terminal, in either envelope', async () => {
    const answers = [questionAnswerDelivery({ state: 'answered', answers: [{ selected: ['Noodles'] }] }, 'The owner answered.'),
      questionReplyText({ tag: CODEX_QUESTION_REPLY_TAG, questionIds: ['a'] }, ['Lunch?'], [{ selected: ['Noodles'] }])];
    const { root } = await stage(answers.map((text, index) => JSON.stringify({ timestamp: `2026-09-07T10:00:0${index}.000Z`,
      type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } })));
    const entries = await start(createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] }));
    expect(entries.map((entry) => (entry.event as { text?: string }).text)).toEqual(answers);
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
      const tools = collectItems((await timeline.getSnapshot()).turns).filter((item): item is ToolCallItem => item.kind.endsWith('-tool-call'));
      expect(tools).toMatchObject([
        { toolCallId: 'successful', title: 'image_gen.imagegen', status: 'done', images: [{ mimeType: 'image/png', data: pixel }] },
        { toolCallId: 'failed', title: 'image_gen.imagegen', status: 'error', outputText: 'The image service returned an error' },
      ]);
    });

    it('Codex 0.174 records an exec-made picture as an Extension item: drawn while the turn runs and after reopening from the checkpoint', async () => {
      const lines = (await readFile(EXTENSION_IMAGE_FIXTURE, 'utf8')).split('\n').filter((line) => line.trim());
      const generation = JSON.parse(lines.find((line) => line.includes('"Extension"'))!).payload.item as { id: string; result: string };
      const picture = { mimeType: 'image/jpeg', data: generation.result };
      const running = lines.findIndex((line) => line.includes('"custom_tool_call_output"')) + 1;
      const { root, file } = await stage(lines.slice(0, running));
      const open = async (checkpoint?: FoldCheckpoint) => {
        const source = createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD_ID, roots: [root] }, { pollIntervalMs: 50 });
        const timeline = await createSessionTimeline(source, { sessionId: 'conv-codex', checkpoint, readRecordImage });
        disposers.push(() => timeline.dispose());
        return timeline;
      };
      const generated = async (timeline: Awaited<ReturnType<typeof open>>) => collectItems((await timeline.getSnapshot()).turns)
        .filter((item): item is ToolCallItem => item.kind.endsWith('-tool-call'))
        .filter((item) => item.title === 'image_gen.imagegen');

      const live = await open();
      expect((await live.getSnapshot()).turns.at(-1)?.outcome).toBeUndefined();
      expect((await generated(live))).toMatchObject([{ toolCallId: generation.id, status: 'done', images: [picture] }]);
      await expect(live.readToolImage!((await generated(live))[0]!.id, 0)).resolves.toEqual(picture);

      await appendFile(file, lines.slice(running).join('\n') + '\n');
      await vi.waitFor(async () => expect((await live.getSnapshot()).turns.at(-1)?.outcome).toMatchObject({ kind: 'done' }), { timeout: 5000 });
      const checkpoint = JSON.parse(JSON.stringify(await live.archive!())) as FoldCheckpoint;
      live.dispose();

      const reopened = await open(checkpoint);
      expect((await generated(reopened))).toMatchObject([{ toolCallId: generation.id, status: 'done' }]);
      await expect(reopened.readToolImage!((await generated(reopened))[0]!.id, 0)).resolves.toEqual(picture);
    });

    describe('a picture in the runtime turn in progress is read from the record copy of its tool call', () => {
      // As the runtime publishes its turn: the item under its own id, its pictures cut down to refs (trimItemsForTransport).
      const runtimeTurn = (recorded: ToolCallItem): TranscriptTurn => {
        const { images, ...rest } = recorded;
        return {
          id: 'runtime:turn:1', seq: 0, initiator: 'user',
          items: [
            { kind: 'message', id: 'runtime:message:1', seq: 0, role: 'user', text: 'draw it' },
            { ...rest, id: 'runtime:tool:1', seq: 1, imageRefs: (images ?? []).map(({ mimeType, data }) => ({ mimeType, chars: data.length })) },
          ],
        } as TranscriptTurn;
      };
      const shownItem = async (timeline: Awaited<ReturnType<typeof build>>['timeline']) =>
        (await timeline.getSnapshot()).turns.find((turn) => turn.id === 'runtime:turn:1')?.items.find((item) => item.id === 'runtime:tool:1') as ToolCallItem | undefined;
      const recordedItem = async (lines: string[], match: (item: ToolCallItem) => boolean) => {
        const { timeline } = await build(lines);
        const item = collectItems((await timeline.getSnapshot()).turns).find((one): one is ToolCallItem => 'toolCallId' in one && match(one as ToolCallItem))!;
        timeline.dispose();
        return item;
      };
      const extension = async () => {
        const lines = (await readFile(EXTENSION_IMAGE_FIXTURE, 'utf8')).split('\n').filter((line) => line.trim());
        const generation = JSON.parse(lines.find((line) => line.includes('"Extension"'))!).payload.item as { result: string };
        const running = lines.findIndex((line) => line.includes('"custom_tool_call_output"')) + 1;
        return { lines, running, written: lines.findIndex((line) => line.includes('"Extension"')), picture: { mimeType: 'image/jpeg', data: generation.result } };
      };

      it('the record already holds it: the item is shown with its ref and reads the picture', async () => {
        const { lines, running, picture } = await extension();
        const runtime = runtimeTurn(await recordedItem(lines, (item) => item.title === 'image_gen.imagegen'));
        const { timeline } = await build(lines.slice(0, running));
        timeline.syncActiveTurn(runtime);
        expect((await shownItem(timeline))?.imageRefs).toEqual([{ mimeType: 'image/jpeg', chars: picture.data.length }]);
        await expect(timeline.readToolImage!('runtime:tool:1', 0)).resolves.toEqual(picture);
      });

      it('the record writes it later: the item is shown without a ref, then published again with it, and reads the picture', async () => {
        const { lines, written, running, picture } = await extension();
        const runtime = runtimeTurn(await recordedItem(lines, (item) => item.title === 'image_gen.imagegen'));
        const { timeline, file } = await build(lines.slice(0, written));
        timeline.syncActiveTurn(runtime);
        expect((await shownItem(timeline))).toMatchObject({ status: 'done' });
        expect((await shownItem(timeline))?.imageRefs).toBeUndefined();
        await expect(timeline.readToolImage!('runtime:tool:1', 0)).resolves.toBeNull();
        const cursor = (await timeline.getSnapshot()).cursor;

        await appendFile(file, lines.slice(written, running).join('\n') + '\n');
        await vi.waitFor(async () => {
          const after = (await timeline.getAfter(cursor));
          const update = after.ok ? after.batch.turns.find((turn) => turn.id === 'runtime:turn:1') : undefined;
          expect(update?.items.find((item) => item.id === 'runtime:tool:1')).toMatchObject({ imageRefs: [{ mimeType: 'image/jpeg', chars: picture.data.length }] });
        }, { timeout: 5000 });
        await expect(timeline.readToolImage!('runtime:tool:1', 0)).resolves.toEqual(picture);
      });

      it('a picture recorded by the older image_generation_begin/_end events takes the same path', async () => {
        const line = (type: string, payload: unknown) => JSON.stringify({ timestamp: '2026-12-04T02:40:00Z', type, payload });
        const event = (type: string, more = {}) => line('event_msg', { type, call_id: 'call_draw', ...more });
        const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';
        const started = [
          line('response_item', { type: 'function_call', namespace: 'image_gen', name: 'imagegen', arguments: '{}', call_id: 'call_draw' }),
          event('image_generation_begin'),
        ];
        const ended = event('image_generation_end', { status: 'completed', result: pixel });
        const runtime = runtimeTurn(await recordedItem([...started, ended], (item) => item.title === 'image_gen.imagegen'));
        const { timeline, file } = await build(started);
        timeline.syncActiveTurn(runtime);
        expect((await shownItem(timeline))?.imageRefs).toBeUndefined();
        await appendFile(file, ended + '\n');
        await vi.waitFor(async () => expect((await shownItem(timeline))?.imageRefs).toEqual([{ mimeType: 'image/png', chars: pixel.length }]), { timeout: 5000 });
        await expect(timeline.readToolImage!('runtime:tool:1', 0)).resolves.toEqual({ mimeType: 'image/png', data: pixel });
      });

      it('a browser screenshot takes the same path', async () => {
        const line = (payload: unknown) => JSON.stringify({ timestamp: '2026-12-06T09:19:00.000Z', type: 'response_item', payload });
        const call = line({ type: 'function_call', name: 'browser_take_screenshot', namespace: 'mcp__browser_use', arguments: '{}', call_id: 'call_shot' });
        const output = line({ type: 'function_call_output', call_id: 'call_shot', output: [{ type: 'input_image', image_url: 'data:image/png;base64,iVBORBBBB', detail: 'auto' }] });
        const runtime = runtimeTurn(await recordedItem([call, output], (item) => item.kind === 'mcp-tool-call' && item.tool === 'browser_take_screenshot'));
        expect(runtime.items[1]).toMatchObject({ kind: 'mcp-tool-call', server: 'browser_use' });
        const { timeline, file } = await build([call]);
        timeline.syncActiveTurn(runtime);
        expect((await shownItem(timeline))?.imageRefs).toBeUndefined();
        await appendFile(file, output + '\n');
        await vi.waitFor(async () => expect((await shownItem(timeline))?.imageRefs).toEqual([{ mimeType: 'image/png', chars: 9 }]), { timeout: 5000 });
        await expect(timeline.readToolImage!('runtime:tool:1', 0)).resolves.toEqual({ mimeType: 'image/png', data: 'iVBORBBBB' });
      });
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
      const tools = collectItems((await timeline.getSnapshot()).turns).filter((item): item is ToolCallItem => item.kind.endsWith('-tool-call'));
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
      const tools = collectItems((await timeline.getSnapshot()).turns).filter((item): item is ToolCallItem => item.kind.endsWith('-tool-call'));
      const [pictures, words] = tools;
      expect(pictures.images).toEqual([
        { mimeType: 'image/jpeg', data: '/9j/AAAA' },
        { mimeType: 'image/png', data: 'iVBORBBBB' },
      ]);
      expect(pictures.outputText).toBe('Picture: 952 wide, light');
      expect(words.outputText).toBe('only words');
      expect(words).not.toHaveProperty('images');
    });

    // #4854 (a real record, 12-07): file_put's answer is read back as the tool gave it, so its link is known; Codex's
    // "Wall time" item before it is its framing, not the answer.
    it('a file_put read back: its answer is the tool JSON, without Codex\'s Wall time item', async () => {
      const line = (payload: unknown) => JSON.stringify({ timestamp: '2026-12-07T14:34:12.000Z', type: 'response_item', payload });
      const answer = '{"status":"put","file":"gugu-file://1325e9d6-c8f0-4f23-bc36-daba40129266","path":"d.md","type":"document"}';
      const { timeline } = await build([
        line({ type: 'function_call', name: 'file_put', namespace: 'mcp__gugu', arguments: JSON.stringify({ chat_id: 'gugu:1', file_path: '/home/me/d.md' }), call_id: 'call_put' }),
        line({ type: 'function_call_output', call_id: 'call_put', output: [
          { type: 'input_text', text: 'Wall time: 1.6564 seconds\nOutput:' },
          { type: 'input_text', text: answer },
        ] }),
      ]);
      const [put] = collectItems((await timeline.getSnapshot()).turns).filter((item): item is ToolCallItem => item.kind.endsWith('-tool-call'));
      expect(put).toMatchObject({ kind: 'mcp-tool-call', server: 'gugu', tool: 'file_put', outputText: answer });
    });

    // Code mode (11-23, a real record): the model's call is `exec` and its script output; the MCP call the script made,
    // with its server, tool, arguments and result, is only in the `McpToolCall` item. A widget_send there is drawn on the
    // task page from that receipt, so it must come out of the record as the same MCP call the live stream shows.
    it('a code-mode MCP call is read from its McpToolCall item: a widget_send there is a sent widget message', async () => {
      const lines = (await readFile(new URL('../__fixtures__/codex-code-mode-widget-send.jsonl', import.meta.url), 'utf8')).split('\n').filter(Boolean);
      const { timeline } = await build(lines);
      const tools = collectItems((await timeline.getSnapshot()).turns).filter((item): item is ToolCallItem => item.kind.endsWith('-tool-call'));
      // The `exec` call around it is no row, as live (`@@@codex-exec-wrapper`).
      expect(tools.map((tool) => tool.kind)).toEqual(['mcp-tool-call']);
      expect(tools[0]).toMatchObject({ server: 'gugu', tool: 'catalog_call', status: 'done' });
      expect(sentChatMessagesOf(tools[0]!)[0]).toMatchObject({ id: '00000000-0000-4000-8000-0000000000b1', chat_id: '00000000-0000-4000-8000-0000000000d1', content_type: 'widget' });
    });

    // Code mode (R10, two measured sessions): every tool the `exec` code ran is an item Codex completes, keyed by the id
    // the app-server streams it under live; the `exec` call and its output are no row.
    it('code mode: commands and viewed pictures are rows under their own ids, the exec call none', async () => {
      const dir = await mkdtemp(join(tmpdir(), 'codex-view-'));
      const picture = join(dir, 'shot.png');
      const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';
      await writeFile(picture, Buffer.from(pixel, 'base64'));
      const line = (type: string, payload: unknown) => JSON.stringify({ timestamp: '2026-12-17T08:00:00.000Z', type, payload });
      const completed = (item: unknown) => line('event_msg', { type: 'item_completed', thread_id: THREAD_ID, turn_id: 't1', item });
      const command = (id: string, script: string, status: string, exit: number, output: string) => completed({
        type: 'CommandExecution', id, process_id: '1', command: ['/bin/zsh', '-lc', script], cwd: '/w', parsed_cmd: [], source: 'unified_exec_startup',
        status, stdout: '', stderr: '', aggregated_output: output, exit_code: exit, duration: { secs: 0, nanos: 1 }, formatted_output: '' });
      const { timeline } = await build([
        line('event_msg', { type: 'task_started', turn_id: 't1' }),
        line('response_item', { type: 'custom_tool_call', call_id: 'call_exec', name: 'exec', input: 'await tools.exec_command({cmd: "ls"})' }),
        command('exec-1', 'ls', 'completed', 0, 'a\nb\n'),
        command('exec-2', "echo 'x y'", 'failed', -1, ''),
        completed({ type: 'ImageView', id: 'view-1', path: picture }),
        line('response_item', { type: 'custom_tool_call_output', call_id: 'call_exec', output: [{ type: 'input_text', text: 'Script completed' }] }),
        line('event_msg', { type: 'task_complete', turn_id: 't1' }),
      ]);
      disposers.push(() => rm(dir, { recursive: true, force: true }));
      const tools = collectItems((await timeline.getSnapshot()).turns).filter((item): item is ToolCallItem => item.kind.endsWith('-tool-call'));
      expect(tools).toMatchObject([
        { toolCallId: 'exec-1', title: '/bin/zsh -lc ls', status: 'done', outputText: 'a\nb\n' },
        { toolCallId: 'exec-2', title: `/bin/zsh -lc 'echo '"'"'x y'"'"''`, status: 'error' },
        { toolCallId: 'view-1', title: 'View image', status: 'done', images: [{ mimeType: 'image/png', data: pixel }] },
      ]);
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
      const tools = collectItems((await timeline.getSnapshot()).turns).filter((item): item is ToolCallItem => item.kind.endsWith('-tool-call'));
      const [carried, partly] = tools;
      expect(carried.images).toEqual([{ mimeType: 'image/jpeg', data: '/9j/AAAA' }]);
      expect(carried).not.toHaveProperty('rawOutput');
      expect(String(partly.rawOutput)).toContain('https://example.invalid/a.png');
    });

    it('function_call_output 到了才算完成', async () => {
      const { timeline } = await build();
      const tools = collectItems((await timeline.getSnapshot()).turns).filter(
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
      const tools = collectItems((await timeline.getSnapshot()).turns).filter(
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
        timeline.subscribe((await timeline.getSnapshot()).cursor, (result) => {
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
      const turns = (await timeline.getSnapshot()).turns;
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
        const [first, compact] = (await timeline.getSnapshot()).turns;
        expect(kinds(first!)).toEqual(['message', 'thinking', 'message']);
        expect(kinds(compact!)).toEqual(['compaction']);
        expect(compact!.items[0]).toMatchObject({ kind: 'compaction', compactionId: 'cmp_1', status: 'completed', summary: '## Handoff summary' });
        expect(compact!.outcome?.kind).toBe('done');
      });

      it('control: an output Codex completed no item for, in a turn with no compaction, is still read at its end', async () => {
        const { timeline } = await build([...answered, ...compactTurn('none')]);
        const texts = (await timeline.getSnapshot()).turns[1]!.items.flatMap((item) => item.kind === 'message' ? [item.text] : []);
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
      const userTexts = async (timeline: Awaited<ReturnType<typeof build>>['timeline']) =>
        (await timeline.getSnapshot()).turns.map((one) => one.items.flatMap((item) => item.kind === 'message' && item.role === 'user' ? [item.text] : []));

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
        expect((await userTexts(timeline))).toEqual([['一'], ['三'], ['七']]);
      });

      it('a rollback written while tailing takes the turn back out', async () => {
        const { file, timeline } = await build([...turn('t1', '一', 'task_complete')]);
        const after = async (lines: string[], expected: string[][]) => {
          const shown = timeline.getSnapshot().then(({ cursor }) => new Promise<void>((resolve) => {
            const check = async () => { if (JSON.stringify((await userTexts(timeline))) === JSON.stringify(expected)) resolve(); };
            disposers.push(timeline.subscribe(cursor, () => void check()));
          }));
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
    expect((await timeline.getSnapshot()).turns.at(-1)?.outcome).toEqual({ kind: 'error', reason: 'prompt_failed', detail: GATEWAY_REFUSAL,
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
      const settlement = async () => (await timeline.getSnapshot()).settlements.find((s) => s.itemId === CALL);
      return { ...staged, timeline, settlement };
    }

    it('问出来:题目原样带上,选择器开着', async () => {
      const { timeline, settlement } = await open([asked], true);
      expect((await settlement())).toMatchObject({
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
      expect((await settlement())).toMatchObject({ resultRecorded: true });
    });

    it('阴性对照:宿主答不了 ⇒ 不带题目', async () => {
      const { settlement } = await open([asked], false);
      expect((await settlement())).toMatchObject({ kind: 'question', state: 'pending' });
      expect((await settlement())?.questions).toBeUndefined();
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
      expect((await settlement())).toMatchObject({ state, resolvedBy: null, resultRecorded: true });
    });
  });
});
