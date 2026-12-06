import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { awaitFact } from '../../../../../tests/support/awaitFact';
import type { TranscriptTurn } from '../../acp/models/turns/turn';
import { createCodebuddyJsonlSource } from './codebuddy-jsonl';
import { createSessionTimeline } from '../timeline';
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

  // A real CodeBuddy record (juma3, 12-06): sent an image block, it saves the picture and puts its own
  // `<image_local_path>` part right after the `image_blob_ref` — not the person's words.
  it('reads a prompt that carried a picture as the person\'s words only', async () => {
    const said = 'what colour is this?\n\n[pic.png](gugu-file://file-1)';
    const line = JSON.stringify({
      id: 'u-a', parentId: null, timestamp: T0, type: 'message', role: 'user',
      content: [
        { type: 'image_blob_ref', blobRef: 'blob-1' },
        { type: 'input_text', text: '<image_local_path>/tmp/workbuddy-clipboard-images/clipboard-1.png</image_local_path>' },
        { type: 'input_text', text: said },
      ],
      providerData: { startsNewUserRequest: true, agent: 'cli' },
    }) + '\n';
    const turns = await read(line);
    expect(texts(turns)).toEqual([[said]]);
  });

  it('reads a prompt sent with the session context back by its receipt, with the person\'s @ as written', async () => {
    const said = 'ask @alice about @notes.md';
    // The receipt of the prompt as sent: its text blocks joined by line (`nativePromptText`).
    const sent = nativePromptMeta([{ type: 'text', text: context }, { type: 'text', text: said }])[HOST_PROMPT_HASH];
    const turns = await read(prompt('u-a', T0, reminder, context, said), (digest) => digest === sent ? { text: said } : undefined);
    expect(texts(turns)).toEqual([[said]]);
  });

  // A real CodeBuddy 2.188.0 record (juma3, 11-30): the person's /compact is a user line it keeps but does not run, and
  // the compaction is a user item with no parent, its summary as text and the context size after it.
  const compactLine = (id: string, parent: string, at: number) => JSON.stringify({
    id, parentId: parent, timestamp: at, type: 'message', role: 'user', content: [{ type: 'input_text', text: '/compact' }],
    providerData: { skipRun: true, agent: 'cli' },
  }) + '\n';
  const compaction = (id: string, at: number, kind: 'manual' | 'auto', text: string) => JSON.stringify({
    id, parentId: '', timestamp: at, type: 'message', role: 'user', content: [{ type: 'input_text', text }],
    providerData: { skipRun: false, compactType: kind === 'manual' ? 'user-command' : 'maxtoken', compactionId: id, isCompacted: true, isCompactInternal: true,
      isSummary: false, agent: 'cli', compactionSeq: 1, compactionKind: kind, compactionTrigger: kind, contextTokens: 6_810 },
  }) + '\n';

  it('reads the person\'s /compact as its own turn: the command, the compaction with its summary, and its end', async () => {
    const turns = await read(user('u-a', null, T0, 'compact probe: reply ok')
      + assistant('a-a', 'u-a', T0 + 1_000, 'ok', { usage: true })
      + compactLine('c-u', 'a-a', T0 + 2_000)
      + compaction('cmp_1', T0 + 9_000, 'manual', '<cb_summary>\nSummary of the conversation so far: the user asked for ok.\n</cb_summary>'));
    expect(texts(turns)).toEqual([['compact probe: reply ok', 'ok'], ['/compact']]);
    expect(turns[1]!.items.filter(item => item.kind === 'compaction')).toEqual([expect.objectContaining({
      compactionId: 'cmp_1', status: 'completed', trigger: 'manual', postTokens: 6_810,
      summary: 'Summary of the conversation so far: the user asked for ok.' })]);
    expect(turns[1]!.outcome?.kind).toBe('done');
  });

  it('reads an automatic compaction inside the turn it happened in, and the turn goes on after it', async () => {
    const turns = await read(user('u-a', null, T0, 'refactor the parser')
      + assistant('a-a', 'u-a', T0 + 1_000, 'reading the files')
      + compaction('cmp_2', T0 + 2_000, 'auto', 'The parser keeps two call sites.')
      + assistant('a-b', 'cmp_2', T0 + 3_000, 'Continuing with the remaining two call sites', { usage: true })
      + user('u-b', 'a-b', T0 + 4_000, 'next'));
    expect(texts(turns)).toEqual([['refactor the parser', 'reading the files', 'Continuing with the remaining two call sites'], ['next']]);
    expect(turns[0]!.items.filter(item => item.kind === 'compaction')).toEqual([expect.objectContaining({
      compactionId: 'cmp_2', status: 'completed', trigger: 'automatic', summary: 'The parser keeps two call sites.' })]);
  });

  it('takes the context out by its tags where no receipt was kept (an older turn)', async () => {
    const turns = await read(prompt('u-a', T0, reminder, context, 'hi'));
    expect(texts(turns)).toEqual([['hi']]);
  });
});
