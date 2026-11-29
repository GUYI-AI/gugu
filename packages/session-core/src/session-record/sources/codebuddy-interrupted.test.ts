import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { awaitFact } from '../../../../../tests/support/awaitFact';
import type { TranscriptTurn } from '../../acp/models/turns/turn';
import { createCodebuddyJsonlSource } from './codebuddy-jsonl';
import { createSessionTimeline } from '../timeline';
import { deliveredSend } from '../reply-process';
import { HOST_PROMPT_HASH, nativePromptMeta } from '../../acp/native-prompt';

const SESSION = '01a22575-1cc1-7722-aed6-6d21ffcc4f1a';
const T0 = Date.parse('2026-11-28T17:00:00.000Z');

/** CodeBuddy 2.187.0's own lines, in the shape its record had in a real run (prompt, cancel, next prompt). */
const user = (id: string, parent: string | null, at: number, text: string) => JSON.stringify({
  id, parentId: parent, timestamp: at, type: 'message', role: 'user',
  content: [{ type: 'input_text', text }], providerData: { startsNewUserRequest: true, agent: 'cli' },
}) + '\n';
const assistant = (id: string, parent: string, at: number, text: string, extra: Record<string, unknown> = {}) => JSON.stringify({
  id, parentId: parent, timestamp: at, type: 'message', role: 'assistant',
  content: [{ type: 'output_text', text }], providerData: { messageId: `step-${id}`, agent: 'cli', ...extra.providerData as object },
  ...(extra.usage ? { message: { usage: { inputTokens: 1, outputTokens: 1 } } } : {}),
}) + '\n';
const interrupted = (id: string, parent: string, at: number) => JSON.stringify({
  id, parentId: parent, timestamp: at, type: 'message', role: 'assistant',
  content: [{ type: 'output_text', text: 'Interrupted by user' }],
  providerData: { skipRun: true, error: { message: 'Interrupted by user' }, agent: 'cli' },
}) + '\n';

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'codebuddy-interrupted-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'tmp-project');
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${SESSION}.jsonl`);
  return { file, locator: { harness: 'codebuddy' as const, providerSessionId: SESSION, roots: [root] } };
}

/** The runtime's turn, as the host syncs it: the person's message carries CodeBuddy's id for it once the prompt answered. */
const live = (id: string, prompt: string, startedAt: number, nativeId: string | null, ...replies: string[]): TranscriptTurn => ({
  id, seq: 0, initiator: 'user', startedAt,
  items: [
    { kind: 'message', id: `${id}:message:u`, seq: 0, role: 'user', text: prompt, ...(nativeId ? { _meta: { guguNativeMessageId: nativeId } } : {}) },
    ...replies.map((text, index) => ({ kind: 'message' as const, id: `${id}:message:a${index}`, seq: index + 1, role: 'assistant' as const, text })),
  ],
} as TranscriptTurn);
const texts = (turns: readonly TranscriptTurn[]) => turns.map(turn => turn.items.flatMap(item => item.kind === 'message' ? [item.text] : []));

type Variant = { name: string; parent?: string; recordLagsEnd?: boolean; runtimeId?: string; priorRuntime?: boolean; nativeId?: boolean };
const VARIANTS: Variant[] = [
  { name: 'plain' },
  { name: 'prompt hangs off the partial (fork past the marker)', parent: 'a-a' },
  { name: 'prompt hangs off the earlier prompt', parent: 'u-a' },
  { name: 'record written after the runtime turn ended', recordLagsEnd: true },
  { name: 'no native id on the runtime prompt', nativeId: false },
  { name: 'earlier turn ran in this runtime with the same id', priorRuntime: true, runtimeId: 'S:turn:4' },
];

describe('a CodeBuddy turn after an interrupted one the host saw no end of', () => {
  it.each(VARIANTS)('$name: keeps the next prompt and its reply once that turn settles', async (v) => {
    const s = await setup();
    // The runtime's turn starts before the agent writes how it ended.
    await writeFile(s.file,
      user('u-a', null, T0, '接着刚才停下的地方继续。')
      + assistant('a-a', 'u-a', T0 + 2_000, 'partial')
      + (v.priorRuntime ? '' : interrupted('i-a', 'a-a', T0 + 3_000)));
    const timeline = await createSessionTimeline(createCodebuddyJsonlSource(s.locator), { sessionId: 'cb-interrupted' });
    cleanups.push(() => timeline.dispose());
    if (v.priorRuntime) {
      timeline.syncActiveTurn(live('S:turn:4', '接着刚才停下的地方继续。', T0, 'u-a', 'partial'));
      await appendFile(s.file, interrupted('i-a', 'a-a', T0 + 3_000));
    }
    await awaitFact('the interrupted turn from the record', () => texts(timeline.getSnapshot().turns).length === 1 ? true : undefined);
    if (v.priorRuntime) timeline.syncActiveTurn(null);

    const id = v.runtimeId ?? 'S:turn:5';
    const nativeId = v.nativeId === false ? null : 'u-b';
    const sentAt = T0 + 60_000;
    timeline.syncActiveTurn(live(id, '?', sentAt, null));
    const writeRecord = async () => {
      await appendFile(s.file, user('u-b', v.parent ?? 'i-a', sentAt + 200, '?'));
      await appendFile(s.file, assistant('a-b', 'u-b', sentAt + 8_000, 'the reply', { usage: true }));
    };
    if (!v.recordLagsEnd) await writeRecord();
    timeline.syncActiveTurn(live(id, '?', sentAt, null, 'the reply'));
    timeline.syncActiveTurn(live(id, '?', sentAt, nativeId, 'the reply'));
    timeline.syncActiveTurn(null);
    if (v.recordLagsEnd) { await new Promise<void>(resolve => setTimeout(resolve, 50)); await writeRecord(); }
    for (let i = 0; i < 3; i += 1) { await timeline.catchUp(); await new Promise<void>(resolve => setTimeout(resolve, 30)); }
    const shown = texts(timeline.getSnapshot().turns);
    expect(shown.at(-1)).toEqual(['?', 'the reply']);
  });
});

describe('a CodeBuddy record read as what was sent', () => {
  const prompt = (id: string, at: number, ...parts: string[]) => JSON.stringify({
    id, parentId: null, timestamp: at, type: 'message', role: 'user',
    content: parts.map((text) => ({ type: 'input_text', text })), providerData: { startsNewUserRequest: true, agent: 'cli' },
  }) + '\n';
  const reminder = '<system-reminder data-role="tool-hint">\nCalled the Bash tool\n</system-reminder>';
  const context = '<gugu_platform>\n- An @-mention or a reply is a request.\n</gugu_platform>';
  const read = async (lines: string, hostPrompts?: (digest: string) => { text: string } | null | undefined) => {
    const s = await setup();
    await writeFile(s.file, lines);
    const timeline = await createSessionTimeline(createCodebuddyJsonlSource(s.locator), { sessionId: 'cb-read', ...(hostPrompts ? { hostPrompts } : {}) });
    cleanups.push(() => timeline.dispose());
    await awaitFact('the record read', () => timeline.getSnapshot().turns.length > 0 ? true : undefined);
    return timeline.getSnapshot().turns;
  };

  it('shows a stopped turn as stopped, not CodeBuddy\'s "Interrupted by user" as the agent\'s words', async () => {
    const turns = await read(user('u-a', null, T0, 'write') + assistant('a-a', 'u-a', T0 + 1_000, 'partial') + interrupted('i-a', 'a-a', T0 + 2_000));
    expect(texts(turns)).toEqual([['write', 'partial']]);
    expect(turns[0]!.outcome?.kind).toBe('cancelled');
  });

  it('shows an error CodeBuddy hit as a failed turn with its message, not as a stop', async () => {
    const failed = JSON.stringify({
      id: 'e-a', parentId: 'u-a', timestamp: T0 + 1_000, type: 'message', role: 'assistant',
      content: [{ type: 'output_text', text: '401 Unauthorized' }],
      providerData: { skipRun: true, error: { code: 0, status: 401, message: '401 Invalid token (request id: r1)' }, agent: 'cli' },
    }) + '\n';
    const turns = await read(user('u-a', null, T0, 'hello') + failed);
    expect(texts(turns)).toEqual([['hello']]);
    expect(turns[0]!.outcome).toMatchObject({ kind: 'error', detail: '401 Invalid token (request id: r1)' });
  });

  // CodeBuddy 2.187.0's message_send lines: a reply in a chat, and one in the owner's private chat (the host puts it in
  // the session itself). Both went out; a refused call did not.
  it('reads a message_send that went out as delivered, wherever it went', async () => {
    const call = (id: string, parent: string, at: number, callId: string) => JSON.stringify({
      id, parentId: parent, timestamp: at, type: 'function_call', name: 'mcp__gugu__message_send', callId,
      arguments: JSON.stringify({ chat_id: '231583', text: 'ACK' }), providerData: { agent: 'cli' },
    }) + '\n';
    const result = (id: string, parent: string, at: number, callId: string, status: string, text: string) => JSON.stringify({
      id, parentId: parent, timestamp: at, type: 'function_call_result', name: 'mcp__gugu__message_send', callId, status,
      output: { type: 'text', text: JSON.stringify([{ type: 'text', text }]) }, providerData: { agent: 'cli' },
    }) + '\n';
    const ownerNative = JSON.stringify({ status: 'sent', message_id: 'msg:89241bb6-ee6e-4a6e-aff1-e5d70109d7d5', session_id: 's1', delivery: 'owner-native' });
    const turns = await read(user('u-a', null, T0, 'ping')
      + call('c-1', 'u-a', T0 + 1_000, 'call-1') + result('r-1', 'c-1', T0 + 1_100, 'call-1', 'incomplete', 'error: A proactive owner notification has no IM reply_to_message_id; omit that field')
      + call('c-2', 'r-1', T0 + 2_000, 'call-2') + result('r-2', 'c-2', T0 + 2_100, 'call-2', 'completed', ownerNative)
      + call('c-3', 'r-2', T0 + 3_000, 'call-3') + result('r-3', 'c-3', T0 + 3_100, 'call-3', 'completed', 'replied (id=msg:8cd46df2-c573-43bc-a48a-e45f59d71ecb)'));
    const sends = turns[0]!.items.filter((item) => 'toolCallId' in item);
    expect(sends.map(deliveredSend)).toEqual([false, true, true]);
  });

  it('marks an empty model response as such, by the category CodeBuddy records', async () => {
    const empty = JSON.stringify({
      id: 'e-a', parentId: 'u-a', timestamp: T0 + 1_000, type: 'message', role: 'assistant',
      content: [{ type: 'output_text', text: 'Model returned no valid response.' }],
      providerData: { skipRun: true, error: { message: 'Empty stream: upstream gateway sent only placeholder chunks', category: 'empty_model_response' }, agent: 'cli' },
    }) + '\n';
    const turns = await read(user('u-a', null, T0, 'hello') + empty);
    expect(turns[0]!.outcome).toMatchObject({ kind: 'error', emptyResponse: true });
  });

  it('reads a prompt sent with the session context back by its receipt, with the person\'s @ as written', async () => {
    const said = 'ask @alice about @notes.md';
    // The receipt of the prompt as sent: its text blocks joined by line (`nativePromptText`).
    const sent = nativePromptMeta([{ type: 'text', text: context }, { type: 'text', text: said }])[HOST_PROMPT_HASH];
    const turns = await read(prompt('u-a', T0, reminder, context, said), (digest) => digest === sent ? { text: said } : undefined);
    expect(texts(turns)).toEqual([[said]]);
  });

  it('takes the context out by its tags where no receipt was kept (an older turn)', async () => {
    const turns = await read(prompt('u-a', T0, reminder, context, 'hi'));
    expect(texts(turns)).toEqual([['hi']]);
  });
});
