import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { awaitFact } from '../../../../../tests/support/awaitFact';
import type { TranscriptTurn } from '../../acp/models/turns/turn';
import { nativePromptMeta, type PromptTurn } from '../../acp/native-prompt';
import type { RecordEntry } from '../contract';
import type { TurnHandover } from '../host-prompts';
import { createSessionTimeline } from '../timeline';
import { createQwenJsonlSource } from './qwen-jsonl';

const SESSION = '5f0c1d2e-3a4b-4c5d-8e6f-708192a3b4c5';
const T0 = Date.parse('2026-11-30T10:00:00.000Z');

/** Qwen Code 0.27.4's own lines (`chatRecordingService`): a prompt, the reply, the checkpoint of a turn that ended. */
const user = (uuid: string, parent: string | null, text: string, promptId?: string) => JSON.stringify({
  uuid, parentUuid: parent, sessionId: SESSION, timestamp: new Date(T0).toISOString(), type: 'user', provenance: 'real_user',
  message: { role: 'user', parts: [{ text }] }, ...(promptId ? { promptId } : {}),
}) + '\n';
const assistant = (uuid: string, parent: string, text: string) => JSON.stringify({
  uuid, parentUuid: parent, sessionId: SESSION, timestamp: new Date(T0 + 1_000).toISOString(), type: 'assistant', provenance: 'assistant_output',
  message: { role: 'model', parts: [{ text }] },
}) + '\n';
const checkpoint = (uuid: string, parent: string) => JSON.stringify({
  uuid, parentUuid: parent, sessionId: SESSION, timestamp: new Date(T0 + 2_000).toISOString(), type: 'system', subtype: 'branch_checkpoint',
}) + '\n';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

async function stage(lines: string) {
  const root = await mkdtemp(join(tmpdir(), 'qwen-jsonl-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'tmp-project', 'chats');
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${SESSION}.jsonl`);
  await writeFile(file, lines);
  return { file, source: createQwenJsonlSource({ harness: 'qwen', providerSessionId: SESSION, roots: [root] }) };
}

async function open(lines: string, byNative: Record<string, PromptTurn> = {}, handovers: TurnHandover[] = []) {
  const { file, source } = await stage(lines);
  const timeline = await createSessionTimeline(source,
    { sessionId: 'qwen-read', promptTurns: { byReceipt: () => [], byNativeId: (id) => byNative[id] }, onTurnHandedOver: outcome => handovers.push(outcome) });
  cleanups.push(async () => timeline.dispose());
  return { file, timeline };
}

async function read(lines: string, byNative: Record<string, PromptTurn> = {}) {
  const { timeline } = await open(lines, byNative);
  await awaitFact('the record read', () => timeline.getSnapshot().turns.length > 0 ? true : undefined);
  return timeline.getSnapshot().turns;
}

describe('a Qwen record names the person\'s message by its promptId', () => {
  const promptId = `${SESSION}########3`;

  it('the record\'s copy of a turn takes the runtime\'s name by the promptId the runtime got at the turn\'s end', async () => {
    const turns = await read(user('u-1', null, 'hello', promptId) + assistant('a-1', 'u-1', 'hi') + checkpoint('c-1', 'a-1'),
      { [promptId]: { turn: 'S:turn:7', referenceId: 'turn:7', opened: true } });
    expect(turns.map(turn => turn.id)).toEqual(['S:turn:7']);
    expect(turns[0]!.items[0]).toMatchObject({ kind: 'message', role: 'user', id: `S:turn:7:message:${promptId}`, revertAnchor: promptId });
  });

  it('a line without a promptId (0.24.4 writes none) keeps its own id and its own turn name', async () => {
    const turns = await read(user('u-1', null, 'hello') + assistant('a-1', 'u-1', 'hi') + checkpoint('c-1', 'a-1'),
      { [promptId]: { turn: 'S:turn:7', referenceId: 'turn:7', opened: true } });
    expect(turns.map(turn => turn.id)).not.toEqual(['S:turn:7']);
    expect(turns[0]!.items[0]!.id).toMatch(/:message:qwen:u-1#0$/);
  });

  it('the record\'s copy of a running turn takes its name once the turn ends, so the turn is not drawn anew after', async () => {
    // The runtime's turn: the person's message as the host sent it, and Qwen's id for it once the turn has ended.
    const live = (n: number, nativeId?: string, ...replies: string[]): TranscriptTurn => ({ id: `S:turn:${n}`, referenceId: `turn:${n}`, seq: 0, initiator: 'user',
      items: [
        { kind: 'message', id: `S:turn:${n}:message:client-${n}`, seq: 0, role: 'user', text: 'again',
          _meta: { ...nativePromptMeta([{ type: 'text', text: 'again' }]), ...(nativeId ? { guguNativeMessageId: nativeId } : {}) } },
        ...replies.map((text, index) => ({ kind: 'message' as const, id: `S:turn:${n}:message:a${index}`, seq: index + 1, role: 'assistant' as const, text })),
      ] } as TranscriptTurn);
    // The same words were sent before: their receipt alone cannot tell the two turns apart, only Qwen's id can.
    const earlier = `${SESSION}########2`;
    const handovers: TurnHandover[] = [];
    const { file, timeline } = await open(user('u-0', null, 'again', earlier) + assistant('a-0', 'u-0', 'ok') + checkpoint('c-0', 'a-0'), {}, handovers);
    timeline.syncActiveTurn(live(6, earlier, 'ok'));
    timeline.syncActiveTurn(null);
    await awaitFact('the earlier turn', () => timeline.getSnapshot().turns.map(turn => turn.id).join() === 'S:turn:6' ? true : undefined);
    timeline.syncActiveTurn(live(7));
    // The record has the prompt and the reply while the turn runs; its end checkpoint comes with the turn's end.
    await appendFile(file, user('u-1', 'c-0', 'again', promptId) + assistant('a-1', 'u-1', 'hi'));
    timeline.syncActiveTurn(live(7, undefined, 'hi'));
    await timeline.catchUp();
    timeline.syncActiveTurn(live(7, promptId, 'hi'));
    await appendFile(file, checkpoint('c-1', 'a-1'));
    timeline.syncActiveTurn(null);
    for (let i = 0; i < 3; i += 1) { await timeline.catchUp(); await new Promise<void>(resolve => setTimeout(resolve, 30)); }
    const turns = timeline.getSnapshot().turns;
    expect(turns.map(turn => turn.id)).toEqual(['S:turn:6', 'S:turn:7']);
    expect(turns[1]!.items.map(item => item.kind === 'message' ? item.text : null)).toEqual(['again', 'hi']);
    // Each handover is reported once, under the runtime's name: what the host counts.
    expect(handovers).toEqual(['kept', 'kept']);
  });
});

it.each([
  {
    toolCallResult: { status: 'success', resultDisplay: 'Read the preview' },
    functionResponse: { id: 'native-call', response: { output: 'raw preview' } },
    event: { toolCallId: 'native-call', status: 'completed', outputText: 'Read the preview' },
  },
  {
    toolCallResult: { status: 'error', resultDisplay: '' },
    functionResponse: { response: { error: 'Preview unavailable' } },
    event: { toolCallId: 'result-1', status: 'failed', rawOutput: JSON.stringify({ error: 'Preview unavailable' }, null, 2) },
  },
])('preserves the result display and identity fallbacks for $event.status tool updates', async ({ toolCallResult, functionResponse, event }) => {
  const resultLine = JSON.stringify({
    uuid: 'result-1', parentUuid: 'u-1', type: 'tool_result',
    timestamp: new Date(T0 + 1_000).toISOString(),
    message: { parts: [{ functionResponse }] }, toolCallResult,
  });
  const { source } = await stage(user('u-1', null, 'Read the preview') + resultLine + '\n' + checkpoint('c-1', 'result-1'));
  cleanups.push(async () => source.stop());
  const entries: RecordEntry[] = [];
  await source.start({ onEntries: batch => { entries.push(...batch); }, onReset: () => {} });
  expect(entries).toContainEqual(expect.objectContaining({
    key: 'qwen:result-1#0', at: T0 + 1_000,
    event: { kind: 'tool_update', recordedAnswers: false, ...event },
  }));
});
