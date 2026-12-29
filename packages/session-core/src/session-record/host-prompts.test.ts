import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TranscriptTurn } from '../acp/models/turns/turn';
import { HOST_PROMPT_HASH, indexPromptTurns, nativePromptMeta, type HostPrompt } from '../acp/native-prompt';
import { HostPrompts } from './host-prompts';
import { createSessionRecordSource, createSessionTimeline } from './index';

// What the host sends for a task turn with a picture (`cell.ts`): the picture, the person's words if any, and host
// context the person did not write (`hiddenContext`, such as a mentioned issue).
const HINT = '[Issue #12 — read it with issue_view {number: 12}]';
const PNG = 'iVBORw0KGgo=';
const sent = (words: string) => [{ type: 'image', data: PNG, mimeType: 'image/png' }, ...(words ? [{ type: 'text', text: words }] : []), { type: 'text', text: HINT }];
const receipt = (words: string): [string, HostPrompt] => [nativePromptMeta(sent(words))[HOST_PROMPT_HASH]!, { text: words }];

const THREAD = '019ed98a-a0ce-7f63-a9aa-04e0760a80c2';
const SESSION = '11111111-2222-4333-8444-555555555555';
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

/** A record as each agent writes these prompts: Codex joins a run of text into one input, Claude keeps each block. `running`: Codex has not ended the last turn yet. */
async function record(harness: 'codex' | 'claude', prompts: string[], running = false): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), `host-prompts-${harness}-`));
  roots.push(root);
  const at = (s: number) => `2026-11-23T00:00:${String(s).padStart(2, '0')}.000Z`;
  if (harness === 'codex') {
    const line = (type: string, payload: object, s: number) => JSON.stringify({ timestamp: at(s), type, payload });
    const lines = [line('session_meta', { id: THREAD, cwd: '/w' }, 0), ...prompts.flatMap((words, i) => [
      line('event_msg', { type: 'task_started', turn_id: `t${i}` }, 2 * i + 1),
      line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: `data:image/png;base64,${PNG}` },
        { type: 'input_text', text: [words, HINT].filter(Boolean).join('\n') }] }, 2 * i + 1),
      line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `reply ${i}` }] }, 2 * i + 2),
      ...(running && i === prompts.length - 1 ? [] : [line('event_msg', { type: 'task_complete', turn_id: `t${i}` }, 2 * i + 2)]),
    ])];
    const day = join(root, '2026', '11', '23');
    await mkdir(day, { recursive: true });
    await writeFile(join(day, `rollout-2026-11-23T00-00-00-${THREAD}.jsonl`), lines.join('\n') + '\n');
  } else {
    const lines = prompts.flatMap((words, i) => [
      JSON.stringify({ type: 'user', uuid: `u${i}`, parentUuid: i ? `a${i - 1}` : null, sessionId: SESSION, timestamp: at(2 * i + 1),
        message: { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } },
          ...(words ? [{ type: 'text', text: words }] : []), { type: 'text', text: HINT }] } }),
      JSON.stringify({ type: 'assistant', uuid: `a${i}`, parentUuid: `u${i}`, sessionId: SESSION, timestamp: at(2 * i + 2),
        message: { id: `m${i}`, role: 'assistant', content: [{ type: 'text', text: `reply ${i}` }], stop_reason: 'end_turn' } }),
    ]);
    await mkdir(join(root, 'project'), { recursive: true });
    await writeFile(join(root, 'project', `${SESSION}.jsonl`), lines.join('\n') + '\n');
  }
  return root;
}

const users = (turns: readonly TranscriptTurn[]) => turns.flatMap((turn) => turn.items.flatMap((item) =>
  item.kind === 'message' && item.role === 'user' ? [{ text: item.text }] : []));

it('shows one creation message when a remote reader sees the Codex record and host insert together', async () => {
  const text = 'Organize the project';
  const id = 'S:creation:0';
  const root = await mkdtemp(join(tmpdir(), 'codex-creation-'));
  roots.push(root);
  const day = join(root, '2026', '11', '23');
  await mkdir(day, { recursive: true });
  const line = (type: string, payload: object) => JSON.stringify({ timestamp: '2026-11-23T00:00:01.000Z', type, payload });
  await writeFile(join(day, `rollout-2026-11-23T00-00-00-${THREAD}.jsonl`), [
    line('session_meta', { id: THREAD, cwd: '/w' }),
    line('event_msg', { type: 'task_started', turn_id: 't' }),
    line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] }),
    line('event_msg', { type: 'item_completed', turn_id: 't', item: { type: 'UserMessage', id: 'native-first' } }),
  ].join('\n') + '\n');
  const links = indexPromptTurns({
    id: 'S:source:first', referenceId: 'source:first',
    items: [{ kind: 'message', role: 'user', _meta: { guguClientMessageId: id, guguNativeMessageId: 'native-first' } }],
  });
  const timeline = await createSessionTimeline(createSessionRecordSource({ harness: 'codex', providerSessionId: THREAD, roots: [root] }), {
    sessionId: 'S',
    promptTurns: { byReceipt: () => [], byNativeId: native => links.find(row => row.native === native)?.link },
  });
  try {
    timeline.syncInserts([{ insert: { id, text, sentAt: Date.parse('2026-11-23T00:00:00Z'), delivery: { state: 'receiving' as const } }, place: null }]);
    const { turns } = await timeline.getSnapshot();
    expect(users(turns)).toEqual([{ text }]);
    expect(turns.map(turn => turn.id)).toEqual(['S:source:first']);
  } finally { timeline.dispose(); }
});

describe.each(['codex', 'claude'] as const)('a %s record shows what the person sent with a picture', (harness) => {
  const providerSessionId = harness === 'codex' ? THREAD : SESSION;

  it('their words alone, with the picture alone or beside words; never the host lines sent to the agent', async () => {
    const root = await record(harness, ['', 'look at this']);
    const kept = new Map([receipt(''), receipt('look at this')]);
    const timeline = await createSessionTimeline(createSessionRecordSource({ harness, providerSessionId, roots: [root] }),
      { sessionId: 'S', hostPrompts: (digest) => kept.get(digest) });
    try {
      const turns = (await timeline.getSnapshot({ limit: 100 })).turns;
      expect(users(turns)).toEqual([{ text: '' }, { text: 'look at this' }]);
      expect(JSON.stringify(turns)).not.toContain('issue_view');
    } finally { timeline.dispose(); }
  });

  it('a receipt kept before files were linked in the words reads with them linked after the words', async () => {
    const root = await record(harness, ['look at this']);
    const [digest, prompt] = receipt('look at this');
    const file = { itemId: '83f78a54-dd2e-464e-a3f2-63830653f64c', name: 'shot.png', mimeType: 'image/png', sizeBytes: 4, imageDimensions: { width: 300, height: 1200 } };
    const timeline = await createSessionTimeline(createSessionRecordSource({ harness, providerSessionId, roots: [root] }),
      { sessionId: 'S', hostPrompts: (asked) => asked === digest ? { ...prompt, files: [file] } as HostPrompt : undefined });
    try {
      const picture = (await timeline.getSnapshot({ limit: 100 })).turns.flatMap(turn => turn.items).find(item => item.kind === 'message' && item.role === 'user');
      expect(picture).toMatchObject({ _meta: { guguFilePictureSizes: { [file.itemId]: file.imageDimensions } } });
      expect(users((await timeline.getSnapshot({ limit: 100 })).turns)).toEqual([{ text: `look at this\n\n[shot.png](gugu-file://${file.itemId})` }]);
    } finally { timeline.dispose(); }
  });

  it('the picture sizes the live message carried come back with the words, for every reader of the record', async () => {
    const itemId = '83f78a54-dd2e-464e-a3f2-63830653f64c';
    const words = `look at this\n\n[shot.png](gugu-file://${itemId})`;
    const root = await record(harness, [words]);
    const [digest, prompt] = receipt(words);
    const pictureSizes = { [itemId]: { width: 1600, height: 1000 } };
    const timeline = await createSessionTimeline(createSessionRecordSource({ harness, providerSessionId, roots: [root] }),
      { sessionId: 'S', hostPrompts: (asked) => asked === digest ? { ...prompt, pictureSizes } : undefined });
    try {
      const picture = (await timeline.getSnapshot({ limit: 100 })).turns.flatMap(turn => turn.items).find(item => item.kind === 'message' && item.role === 'user');
      expect(picture).toMatchObject({ text: words, _meta: { guguFilePictureSizes: pictureSizes } });
    } finally { timeline.dispose(); }
  });

  it('the comments the person sent beside their words, as cards, never the text the agent got for them', async () => {
    const root = await record(harness, ['apply each comment']);
    const annotations = [{ number: 1, target: 'docs/index.html', comment: 'Make it red', promptText: '# All comments\n\nComment:\nMake it red' }];
    const [digest, prompt] = receipt('apply each comment');
    const timeline = await createSessionTimeline(createSessionRecordSource({ harness, providerSessionId, roots: [root] }),
      { sessionId: 'S', hostPrompts: (asked) => asked === digest ? { ...prompt, annotations } : undefined });
    try {
      const [turn] = (await timeline.getSnapshot({ limit: 100 })).turns;
      expect(turn.items.find((item) => item.kind === 'message' && item.role === 'user')).toMatchObject({ text: 'apply each comment', annotations });
    } finally { timeline.dispose(); }
  });

  it('the record as it is where the host kept no receipt', async () => {
    const root = await record(harness, ['']);
    const timeline = await createSessionTimeline(createSessionRecordSource({ harness, providerSessionId, roots: [root] }), { sessionId: 'S' });
    try {
      expect(users((await timeline.getSnapshot({ limit: 100 })).turns).map((one) => one.text)).toEqual([HINT]);
    } finally { timeline.dispose(); }
  });
});

describe('a running turn that sent only a picture', () => {
  // The runtime's copy: the person's (empty) words, with the receipt of what was sent (`cell.ts`).
  const runtime = { id: 'S:turn:live', seq: 0, initiator: 'user', startedAt: Date.parse('2026-11-23T00:00:00.500Z'), items: [{ kind: 'message', id: 'S:turn:live:message:client-1', seq: 0,
    role: 'user', text: '', _meta: { guguClientMessageId: 'client-1', ...nativePromptMeta(sent('')) } }] } as TranscriptTurn;

  it('is shown once, as the runtime holds it, and its record copy reads as sent once it ends', async () => {
    const root = await record('codex', [''], true);
    const timeline = await createSessionTimeline(createSessionRecordSource({ harness: 'codex', providerSessionId: THREAD, roots: [root] }), { sessionId: 'S' });
    try {
      timeline.syncActiveTurn(runtime);
      expect((await timeline.getSnapshot({ limit: 100 })).turns.map((turn) => turn.id)).toEqual(['S:turn:live']);
      timeline.syncActiveTurn(null);
      expect(users((await timeline.getSnapshot({ limit: 100 })).turns)).toEqual([{ text: '' }]);
    } finally { timeline.dispose(); }
  });

  it('keeps one live copy behind a later closed record turn, including on unchanged pushes', async () => {
    const root = await record('codex', ['', 'another prompt']);
    const timeline = await createSessionTimeline(createSessionRecordSource({ harness: 'codex', providerSessionId: THREAD, roots: [root] }), { sessionId: 'S' });
    try {
      const before = (await timeline.getSnapshot()).turns;
      expect(before).toHaveLength(2);
      const running = { ...runtime, referenceId: 'turn:live' };
      timeline.syncActiveTurn(running);
      const snapshot = await timeline.getSnapshot();
      expect(snapshot.turns.map(turn => turn.id)).toEqual([before[1]!.id, running.id]);
      expect(snapshot.turns[1]!.items).toEqual(running.items);

      const updates: string[][] = [];
      const stop = timeline.subscribe(snapshot.cursor, result => {
        if (!result.ok) throw new Error('Unexpected reset');
        updates.push(result.batch.turns.map(turn => turn.id));
      });
      for (let i = 0; i < 4; i++) timeline.syncPendingRequests([]);
      expect(timeline.getCursor()).toEqual(snapshot.cursor);
      expect(updates).toEqual([]);
      timeline.syncActiveTurn({ ...running, items: [...running.items,
        { kind: 'message', id: 'reply', seq: 1, role: 'assistant', text: 'new' }] });
      timeline.syncPendingRequests([]);
      expect(updates).toEqual([[running.id]]);
      stop();
    } finally { await timeline.dispose(); }
  });

  it('a prompt the host had not seen restores the record once; the next update compares none of its turns again', async () => {
    const root = await record('claude', Array.from({ length: 20 }, (_, i) => `prompt ${i}`));
    const timeline = await createSessionTimeline(createSessionRecordSource({ harness: 'claude', providerSessionId: SESSION, roots: [root] }), { sessionId: 'S' });
    const stringify = vi.spyOn(JSON, 'stringify');
    try {
      timeline.syncActiveTurn(runtime);
      stringify.mockClear();
      timeline.syncActiveTurn({ ...runtime });
      expect(stringify.mock.calls.length).toBeLessThan(20);
    } finally { stringify.mockRestore(); timeline.dispose(); }
  });

  it('sent again, leaves the turn the same picture opened before in place', async () => {
    const root = await record('codex', ['']);
    const timeline = await createSessionTimeline(createSessionRecordSource({ harness: 'codex', providerSessionId: THREAD, roots: [root] }), { sessionId: 'S' });
    try {
      const before = (await timeline.getSnapshot({ limit: 100 })).turns.map((turn) => turn.id);
      expect(before).toHaveLength(1);
      timeline.syncActiveTurn(runtime);
      expect((await timeline.getSnapshot({ limit: 100 })).turns.map((turn) => turn.id)).toEqual([...before, 'S:turn:live']);
    } finally { timeline.dispose(); }
  });
});

describe('a long record on each live update', () => {
  // Turns the host kept no receipt for stay unnamed: their names can still come, but only from what names them.
  const TURNS = 200;
  const live = (...more: string[]) => ({ id: 'S:turn:live', seq: 0, initiator: 'user', referenceId: 'ref-live', items: [
    { kind: 'message', id: 'S:turn:live:message:client-1', seq: 0, role: 'user', text: 'now', _meta: { guguNativeMessageId: 'native-live' } },
    ...more.map((id, seq) => ({ kind: 'message', id: `S:turn:live:message:${id}`, seq: seq + 1, role: 'assistant', text: id })),
  ] }) as TranscriptTurn;

  async function longTimeline() {
    const root = await record('claude', Array.from({ length: TURNS }, (_, i) => `prompt ${i}`));
    const promptTurns = { byReceipt: vi.fn(() => []), byNativeId: vi.fn(() => undefined) };
    const timeline = await createSessionTimeline(createSessionRecordSource({ harness: 'claude', providerSessionId: SESSION, roots: [root] }),
      { sessionId: 'S', promptTurns });
    timeline.syncActiveTurn(live());
    expect((await timeline.getSnapshot({ limit: TURNS + 10 })).turns).toHaveLength(TURNS + 1);
    return { timeline, promptTurns };
  }

  it('a message the agent adds to its running turn looks up none of the unnamed record turns again', async () => {
    const { timeline, promptTurns } = await longTimeline();
    try {
      promptTurns.byReceipt.mockClear();
      timeline.syncActiveTurn(live('reply-1'));
      timeline.syncActiveTurn(live('reply-1', 'reply-2'));
      expect(promptTurns.byReceipt).not.toHaveBeenCalled();
    } finally { timeline.dispose(); }
  });

  it('a queue or live reply change does not fold the record again', async () => {
    const { timeline } = await longTimeline();
    const restore = vi.spyOn(HostPrompts.prototype, 'restore');
    try {
      timeline.syncQueuedPrompts([{ id: 'q1', text: 'next' }]);
      timeline.syncQueuedPrompts([]);
      timeline.syncLiveReply({ sourceMessageId: 'incoming', activity: { phase: 'replying' } });
      expect(restore).not.toHaveBeenCalled();
    } finally { restore.mockRestore(); timeline.dispose(); }
  });
});
