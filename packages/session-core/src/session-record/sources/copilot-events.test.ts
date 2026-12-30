import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { awaitFact } from '../../../../../tests/support/awaitFact';
import type { TranscriptTurn } from '../../acp/models/turns/turn';
import { createCopilotEventsSource } from './copilot-events';
import { createSessionTimeline } from '../timeline';
import type { SessionRecordLocator } from '../contract';

const SESSION = '5f0c2b1e-7d3a-4c1e-9b2a-0c6d8e4f1a20';
const T0 = Date.parse('2026-11-30T10:00:00.000Z');

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

/** An events.jsonl line in the shape `schemas/session-events.schema.json` gives it (copilot 1.0.117). */
let seq = 0;
const event = (type: string, at: number, data: Record<string, unknown>) =>
  JSON.stringify({ id: `e-${++seq}`, parentId: null, timestamp: new Date(at).toISOString(), type, data }) + '\n';

async function read(lines: string, toolNames?: SessionRecordLocator['toolNames']): Promise<TranscriptTurn[]> {
  const root = await mkdtemp(join(tmpdir(), 'copilot-events-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, SESSION), { recursive: true });
  await writeFile(join(root, SESSION, 'events.jsonl'), lines);
  const timeline = await createSessionTimeline(createCopilotEventsSource({ harness: 'copilot', providerSessionId: SESSION, roots: [root], ...(toolNames ? { toolNames } : {}) }),
    { sessionId: 'copilot-compaction' });
  cleanups.push(() => timeline.dispose());
  await awaitFact('the record read', async () => (await timeline.getSnapshot()).turns.length > 0 ? true : undefined);
  return [...(await timeline.getSnapshot()).turns];
}

const compactions = (turns: readonly TranscriptTurn[]) => turns.flatMap(turn => turn.items.filter(item => item.kind === 'compaction'));

describe('a Copilot record with a compaction', () => {
  it('reads the start / complete pair as one completed compaction with its readings and summary, inside its turn', async () => {
    const turns = await read(
      event('user.message', T0, { content: 'refactor the parser' })
      + event('assistant.message', T0 + 1_000, { content: '', toolRequests: [{ toolCallId: 'c1', name: 'view', arguments: { path: 'a.ts' } }] })
      + event('session.compaction_start', T0 + 2_000, { compactionAttemptId: 'att-1', trigger: 'threshold', execution: 'background', currentTokens: 180_000 })
      + event('session.compaction_complete', T0 + 9_000, { compactionAttemptId: 'att-1', success: true, outcome: 'applied', trigger: 'threshold',
        preCompactionTokens: 180_000, postCompactionTokens: 12_000, summaryContent: 'The parser keeps two call sites.', attemptMetrics: { durationMs: 7_000 } })
      + event('tool.execution_complete', T0 + 9_500, { toolCallId: 'c1', success: true, result: { content: 'a.ts' } })
      + event('assistant.message', T0 + 10_000, { content: 'Continuing with the remaining two call sites' }));
    expect(turns).toHaveLength(1);
    expect(compactions(turns)).toEqual([expect.objectContaining({ compactionId: 'att-1', status: 'completed', trigger: 'automatic',
      preTokens: 180_000, postTokens: 12_000, durationMs: 7_000, summary: 'The parser keeps two call sites.' })]);
  });

  it('never uses the previous record timestamp as an undated completion', async () => {
    const complete = { type: 'session.compaction_complete', data: {
      compactionAttemptId: 'a', success: true, attemptMetrics: { durationMs: 120_000 },
    } };
    const turns = await read(
      event('user.message', T0 - 1000, { content: 'initial' })
      + event('session.compaction_start', T0, { compactionAttemptId: 'a' })
      + event('user.message', T0 + 60_000, { content: 'queued' })
      + JSON.stringify({ ...complete, id: 'no-time' }) + '\n');
    const rows = compactions(turns);
    expect(rows).toMatchObject([{ startedAt: T0, status: 'completed', durationMs: 120_000 }]);
    expect(rows[0]!.completedAt).toBeUndefined();
  });

  it('reads a failed compaction as failed with its error, and an open one as still running', async () => {
    const failed = await read(
      event('user.message', T0, { content: '/compact' })
      + event('session.compaction_start', T0 + 1_000, { compactionAttemptId: 'att-2', trigger: 'manual' })
      + event('session.compaction_complete', T0 + 3_000, { compactionAttemptId: 'att-2', success: false, outcome: 'failed', trigger: 'manual', error: 'model returned 500' }));
    expect(compactions(failed)).toEqual([expect.objectContaining({ compactionId: 'att-2', status: 'failed', trigger: 'manual', error: 'model returned 500' })]);
    const open = await read(
      event('user.message', T0, { content: 'go on' })
      + event('session.compaction_start', T0 + 1_000, { compactionAttemptId: 'att-3', trigger: 'threshold' }));
    expect(compactions(open)).toEqual([expect.objectContaining({ compactionId: 'att-3', status: 'in_progress' })]);
  });
});

describe('a Copilot turn that ended on an error', () => {
  it('says what the provider said, with the status it answered', async () => {
    // `session.error` as copilot records it when retries run out (the fixture's shape, copilot 1.0.117).
    const turns = await read(
      event('user.message', T0, { content: 'summarize the log' })
      + event('session.error', T0 + 5_000, { errorType: 'rate_limit', statusCode: 429,
        message: 'Failed to get response from the AI model; retried 5 times. Last error: All accounts are rate-limited.' }));
    expect(turns[0]?.outcome).toMatchObject({ kind: 'error', reason: 'prompt_failed',
      said: 'Failed to get response from the AI model; retried 5 times. Last error: All accounts are rate-limited. (HTTP 429)' });
  });

  it('says a reply was cut off, as the live turn does with the same words', async () => {
    const turns = await read(event('user.message', T0, { content: 'summarize the log' })
      + event('session.error', T0 + 5_000, { errorType: 'query', message: 'terminated' }));
    expect(turns[0]?.outcome).toMatchObject({ kind: 'error', detail: 'terminated', replyCut: true });
  });
});

it.each([
  [true, 'result', { success: true, error: { message: 'ignored' }, result: { content: 'result' } }],
  [false, 'failure', { success: false, error: { message: 'failure' }, result: { content: 'ignored' } }],
  [false, 'result', { success: false, error: { message: null }, result: { content: 'result' } }],
] as const)('keeps tool output for success=%s as %s', async (success, outputText, result) => {
  const [turn] = await read(
    event('user.message', T0, { content: 'run a tool' })
    + event('assistant.message', T0 + 1_000, { toolRequests: [{ toolCallId: 'c1', name: 'view' }] })
    + event('tool.execution_complete', T0 + 2_000, { toolCallId: 'c1', ...result })
    + event('assistant.message', T0 + 3_000, { content: 'done' }));
  expect(turn?.items).toContainEqual(expect.objectContaining({ toolCallId: 'c1', status: success ? 'done' : 'error', outputText }));
});

describe('a Copilot record of a Gugu tool call', () => {
  it('keeps the tool\'s own name beside its display title, so the session\'s declared spelling reads it as Gugu\'s', async () => {
    // As copilot 1.0.117 records an MCP call (mac1, 2026-12-06): name `gugu-message_send`, toolTitle `message_send`.
    const turns = await read(
      event('user.message', T0, { content: 'send it' })
      + event('assistant.message', T0 + 1_000, { content: '', toolRequests: [{ toolCallId: 'c1', name: 'gugu-message_send', toolTitle: 'message_send',
        arguments: { chat_id: 'c', text: 'hi' } }] })
      + event('tool.execution_complete', T0 + 2_000, { toolCallId: 'c1', success: true,
        result: { content: 'sent (id=msg:a6a843f7-a011-4cff-af49-b88216546767, link=gugu-chat://c/a6a843f7-a011-4cff-af49-b88216546767)' } })
      + event('assistant.message', T0 + 3_000, { content: 'done' }),
      { kind: 'listed', prefix: 'gugu-', evidence: 'copilot 1.0.117 events.jsonl' });
    expect(turns.flatMap(turn => turn.items).filter(item => item.kind === 'mcp-tool-call')).toMatchObject([{ server: 'gugu', tool: 'message_send' }]);
  });
});
