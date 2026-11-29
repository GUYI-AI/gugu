import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { awaitFact } from '../../../../../tests/support/awaitFact';
import type { TranscriptTurn } from '../../acp/models/turns/turn';
import { createCodebuddyJsonlSource } from './codebuddy-jsonl';
import { createSessionTimeline } from '../timeline';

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
    await writeFile(s.file,
      user('u-a', null, T0, '接着刚才停下的地方继续。')
      + assistant('a-a', 'u-a', T0 + 2_000, 'partial')
      + interrupted('i-a', 'a-a', T0 + 3_000));
    const timeline = await createSessionTimeline(createCodebuddyJsonlSource(s.locator), { sessionId: 'cb-interrupted' });
    cleanups.push(() => timeline.dispose());
    if (v.priorRuntime) {
      timeline.syncActiveTurn(live('S:turn:4', '接着刚才停下的地方继续。', T0, 'u-a', 'partial'));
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
    console.log(`[${v.name}]`, JSON.stringify(shown));
    expect(shown.at(-1)).toEqual(['?', 'the reply']);
  });
});
