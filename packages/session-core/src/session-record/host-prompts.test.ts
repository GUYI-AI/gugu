import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TranscriptTurn } from '../acp/models/turns/turn';
import { HOST_PROMPT_HASH, nativePromptDigest, nativePromptMeta, type HostPrompt, type PromptTurn } from '../acp/native-prompt';
import { createSessionRecordSource, createSessionTimeline } from './index';
import { HostPrompts } from './host-prompts';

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

describe.each(['codex', 'claude'] as const)('a %s record shows what the person sent with a picture', (harness) => {
  const providerSessionId = harness === 'codex' ? THREAD : SESSION;

  it('their words alone, with the picture alone or beside words; never the host lines sent to the agent', async () => {
    const root = await record(harness, ['', 'look at this']);
    const kept = new Map([receipt(''), receipt('look at this')]);
    const timeline = await createSessionTimeline(createSessionRecordSource({ harness, providerSessionId, roots: [root] }),
      { sessionId: 'S', hostPrompts: (digest) => kept.get(digest) });
    try {
      const turns = timeline.getSnapshot({ limit: 100 }).turns;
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
      const picture = timeline.getSnapshot({ limit: 100 }).turns.flatMap(turn => turn.items).find(item => item.kind === 'message' && item.role === 'user');
      expect(picture).toMatchObject({ _meta: { guguFilePictureSizes: { [file.itemId]: file.imageDimensions } } });
      expect(users(timeline.getSnapshot({ limit: 100 }).turns)).toEqual([{ text: `look at this\n\n[shot.png](gugu-file://${file.itemId})` }]);
    } finally { timeline.dispose(); }
  });

  it('the comments the person sent beside their words, as cards, never the text the agent got for them', async () => {
    const root = await record(harness, ['apply each comment']);
    const annotations = [{ number: 1, target: 'docs/index.html', comment: 'Make it red', promptText: '# All comments\n\nComment:\nMake it red' }];
    const [digest, prompt] = receipt('apply each comment');
    const timeline = await createSessionTimeline(createSessionRecordSource({ harness, providerSessionId, roots: [root] }),
      { sessionId: 'S', hostPrompts: (asked) => asked === digest ? { ...prompt, annotations } : undefined });
    try {
      const [turn] = timeline.getSnapshot({ limit: 100 }).turns;
      expect(turn.items.find((item) => item.kind === 'message' && item.role === 'user')).toMatchObject({ text: 'apply each comment', annotations });
    } finally { timeline.dispose(); }
  });

  it('the record as it is where the host kept no receipt', async () => {
    const root = await record(harness, ['']);
    const timeline = await createSessionTimeline(createSessionRecordSource({ harness, providerSessionId, roots: [root] }), { sessionId: 'S' });
    try {
      expect(users(timeline.getSnapshot({ limit: 100 }).turns).map((one) => one.text)).toEqual([HINT]);
    } finally { timeline.dispose(); }
  });
});

describe('a running turn that sent only a picture', () => {
  // The runtime's copy: the person's (empty) words, with the receipt of what was sent (`cell.ts`).
  const runtime = { id: 'S:turn:live', seq: 0, initiator: 'user', items: [{ kind: 'message', id: 'S:turn:live:message:client-1', seq: 0,
    role: 'user', text: '', _meta: { guguClientMessageId: 'client-1', ...nativePromptMeta(sent('')) } }] } as TranscriptTurn;

  it('is shown once, as the runtime holds it, and its record copy reads as sent once it ends', async () => {
    const root = await record('codex', [''], true);
    const timeline = await createSessionTimeline(createSessionRecordSource({ harness: 'codex', providerSessionId: THREAD, roots: [root] }), { sessionId: 'S' });
    try {
      timeline.syncActiveTurn(runtime);
      expect(timeline.getSnapshot({ limit: 100 }).turns.map((turn) => turn.id)).toEqual(['S:turn:live']);
      timeline.syncActiveTurn(null);
      expect(users(timeline.getSnapshot({ limit: 100 }).turns)).toEqual([{ text: '' }]);
    } finally { timeline.dispose(); }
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
      const before = timeline.getSnapshot({ limit: 100 }).turns.map((turn) => turn.id);
      expect(before).toHaveLength(1);
      timeline.syncActiveTurn(runtime);
      expect(timeline.getSnapshot({ limit: 100 }).turns.map((turn) => turn.id)).toEqual([...before, 'S:turn:live']);
    } finally { timeline.dispose(); }
  });
});

function rawPrompt(id: string, text: string, native = id): TranscriptTurn {
  return { id, seq: 0, initiator: 'user', items: [
    { kind: 'message', id: `${id}:message:${native}`, seq: 0, role: 'user', text },
  ] };
}

function learnedPrompt(id: string, original: string, recorded: string, native = id): TranscriptTurn {
  return { ...rawPrompt(id, original), referenceId: id, items: [
    { kind: 'message', id: `${id}:message:client`, seq: 0, role: 'user', text: original,
      _meta: { [HOST_PROMPT_HASH]: nativePromptDigest(recorded), guguNativeMessageId: native } },
  ] };
}

describe('host prompts retained by the display window', () => {
  it('releases finished prompt bodies and turn links while keeping running and held links', () => {
    const prompts = new HostPrompts();
    for (let index = 0; index < 200; index++) {
      prompts.learn(learnedPrompt(`runtime-${index}`, 'host original', `sent-${index}`, `recorded-${index}`));
    }
    const released = rawPrompt('recorded-0', 'sent-0');
    expect(prompts.restore([released])[0]).toMatchObject({ id: 'runtime-0', items: [{ text: 'host original' }] });
    const running = learnedPrompt('running', 'running original', 'running sent', 'native-running');
    const held = learnedPrompt('held', 'held original', 'held sent', 'native-held');
    prompts.learn(running);
    prompts.learn(held);
    prompts.retain([running, held]);

    expect(prompts.restore([released])[0]).toMatchObject({ id: 'recorded-0', items: [{ text: 'sent-0' }] });
    expect(prompts.restore([
      rawPrompt('recorded-running', 'running sent', 'native-running'),
      rawPrompt('recorded-held', 'held sent', 'native-held'),
    ])).toMatchObject([
      { id: 'running', items: [{ text: 'running original' }] },
      { id: 'held', items: [{ text: 'held original' }] },
    ]);
  });

  it('reads known and missed receipts again after eviction and sees a late native identity', () => {
    const saved = new Map<string, HostPrompt>([[nativePromptDigest('kept sent'), { text: 'kept original' }]]);
    const nativeLinks = new Map<string, PromptTurn>();
    const receipts = vi.fn((digest: string) => saved.get(digest));
    const byNativeId = vi.fn((id: string) => nativeLinks.get(id));
    const prompts = new HostPrompts(receipts, { byNativeId, byReceipt: () => [] });
    const known = rawPrompt('kept', 'kept sent');
    const late = rawPrompt('late', 'late sent');
    const first = prompts.restore([known, late]);
    expect(first).toMatchObject([{ items: [{ text: 'kept original' }] }, { items: [{ text: 'late sent' }] }]);
    expect(prompts.missOf('late')).toBe('no-receipt');
    prompts.retain([known, late]);
    expect(prompts.restore([known, late])[1]).toBe(first[1]);
    expect(receipts).toHaveBeenCalledTimes(2);
    expect(byNativeId).toHaveBeenCalledTimes(2);

    prompts.retain([]);
    expect(prompts.missOf('late')).toBeUndefined();
    saved.set(nativePromptDigest('late sent'), { text: 'late original' });
    nativeLinks.set('late', { turn: 'runtime-late', referenceId: 'reference', opened: true });
    expect(prompts.restore([known, late])).toMatchObject([
      { id: 'kept', items: [{ text: 'kept original' }] },
      { id: 'runtime-late', referenceId: 'reference', items: [{ text: 'late original' }] },
    ]);
    expect(receipts).toHaveBeenCalledTimes(4);
    expect(byNativeId).toHaveBeenCalledTimes(4);
  });

  it('keeps persisted ambiguity for repeated prompts and takes a late learned native identity', () => {
    const digest = nativePromptDigest('same sent');
    const old = { turn: 'old', referenceId: 'old', opened: true };
    const prompts = new HostPrompts(undefined, {
      byNativeId: () => undefined, byReceipt: key => key === digest ? [old] : [],
    });
    const running = learnedPrompt('running', 'same original', 'same sent', 'native-running');
    const pending = rawPrompt('recorded', 'same sent', 'native-late');
    prompts.learn(learnedPrompt('old', 'same original', 'same sent', 'native-old'));
    prompts.learn(running);
    prompts.restore([pending]);
    prompts.retain([running, pending]);
    const [before] = prompts.restore([rawPrompt('another', 'same sent')]);
    expect(before.id).toBe('another');
    expect(prompts.missOf('another')).toBe('ambiguous');

    prompts.learn(learnedPrompt('running', 'same original', 'same sent', 'native-late'));
    expect(prompts.restore([pending])[0]).toMatchObject({
      id: 'running', referenceId: 'running', items: [{ text: 'same original' }],
    });
    prompts.retain([pending]);
    expect(prompts.restore([pending])[0].id).toBe('running');
  });
});
