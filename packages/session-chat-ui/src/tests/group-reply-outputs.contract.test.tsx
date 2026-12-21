/** @jsxImportSource solid-js */
import { afterEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { createChatContext } from '../chat-context';
import { createChatState } from '../state/chat-state';
import { createChatView } from '../chat-view';
import type { TranscriptTurn } from '../model';
import { until, untilStable } from '../../../../tests/support/awaitCondition';

// Design 12-03 (streaming outputs): a turn's outputs sit under its process line and above its text bubble. A reply to the
// viewer in a group folds behind «replied to you in …»; its outputs stay on screen right under that line.
const me = '22222222-2222-4222-8222-222222222222';
const fileId = '00000000-0000-4000-8000-000000000106';
const receipt = { type: 'artifact.ready', index: 0, kind: 'document', fileRef: { item_id: fileId },
  filename: 'Recording transcript.md', mimeType: 'text/markdown', sizeBytes: 92 };
const replyText = 'I published the Markdown transcript.';
const reopened = { id: 't5', seq: 0, initiator: 'user', startedAt: 1_000, endedAt: 25_000, outcome: { kind: 'done' }, items: [
  { kind: 'message', id: 't5:u', seq: 0, role: 'user', text: 'Transcribe the attached recording.' },
  { kind: 'mcp-tool-call', id: 't5:transcription', seq: 1, toolCallId: 'transcription', server: 'gugu', tool: 'transcribe_audio',
    title: 'mcp__gugu__transcribe_audio', status: 'done', rawOutput: JSON.stringify({ structuredContent: receipt }), outputText: JSON.stringify(receipt) },
  { kind: 'mcp-tool-call', id: 't5:send', seq: 2, toolCallId: 'send5', server: 'gugu', tool: 'message_send', title: 'message_send', status: 'done',
    rawInput: JSON.stringify({ chat_id: 'group', to_user_ids: [`user:${me}`], text: replyText }),
    outputText: 'sent (id=msg:aaaaaaa5-aaaa-4aaa-8aaa-aaaaaaaaaaaa)' },
  { kind: 'message', id: 't5:r', seq: 3, role: 'assistant', text: '[NO_REPLY]' },
] } as unknown as TranscriptTurn;

const cleanup: Array<() => void> = [];
afterEach(() => { while (cleanup.length) cleanup.pop()?.(); });

async function mount() {
  await page.viewport(1000, 800);
  const context = createChatContext({ locale: () => 'en-US', layout: { preset: 'double', agentConversation: true, userGutter: 24 },
    selfIdentity: () => ({ userId: me, displayName: 'Owner', guguNumber: null }), chatName: () => 'Project', chatKind: () => 'group' });
  const state = createChatState(context);
  state.transcript.history.seed([reopened]);
  const host = document.body.appendChild(document.createElement('div'));
  host.style.cssText = 'position:fixed;top:0;left:0;width:800px;height:700px';
  const view = createChatView({ context, state, parent: host, commands: { onOpenLink: () => true } });
  cleanup.push(() => { view.dispose(); state.dispose(); context.dispose(); host.remove(); });
  const header = () => host.querySelector<HTMLElement>('[data-agent-activity]')!;
  const toggle = () => header().querySelector<HTMLButtonElement>('[data-collapse-id]')!;
  const grid = () => host.querySelector<HTMLElement>(`[data-output-id]`);
  const bubble = () => host.querySelector<HTMLElement>('[data-agent-conversation-message^="t5:send"]') ?? undefined;
  const head = () => host.querySelector<HTMLElement>('[data-agent-conversation-message="t5:process:head"]');
  await until('exchange and its outputs mounted', () => !!host.querySelector('[data-agent-activity]') && !!grid());
  await untilStable('initial geometry settled', () => [grid()?.getBoundingClientRect().top]);
  // The counts own the center of the row. Use the chevron to expand the full transcript.
  const clickToggle = () => {
    const box = toggle().getBoundingClientRect();
    const arrow = header().querySelector('svg:last-child')!.getBoundingClientRect();
    return userEvent.click(toggle(), { position: { x: arrow.left + arrow.width / 2 - box.left, y: box.height / 2 } });
  };
  return { host, header, toggle, grid, bubble, head, clickToggle };
}

const rect = (element: Element | null | undefined) => element!.getBoundingClientRect();
const shown = (element: HTMLElement | undefined) => !!element && element.getBoundingClientRect().height > 0
  && getComputedStyle(element).visibility !== 'hidden' && Number(getComputedStyle(element.closest('[data-index]') ?? element).opacity || 1) > 0;

describe('outputs of a group reply to the viewer', () => {
  it('sit right under the folded line, and under the process line above the bubble once open', async () => {
    const t = await mount();
    expect(shown(t.bubble())).toBe(false);
    expect(rect(t.grid()).top - rect(t.header()).bottom).toBeLessThan(24);

    await t.clickToggle();
    await until('reply bubble open', () => shown(t.bubble()));
    await untilStable('opened geometry settled', () => [rect(t.grid()).top, rect(t.bubble()).top]);
    expect(rect(t.head()).bottom).toBeLessThanOrEqual(rect(t.grid()).top);
    expect(rect(t.grid()).bottom).toBeLessThanOrEqual(rect(t.bubble()).top);

    await t.clickToggle();
    await until('reply bubble folded', () => !shown(t.bubble()));
    await untilStable('folded geometry settled', () => [rect(t.grid()).top]);
    expect(rect(t.grid()).top - rect(t.header()).bottom).toBeLessThan(24);
  });

  it('draws the line\'s focus ring for the keyboard, not for a mouse click', async () => {
    const t = await mount();
    await t.clickToggle();
    await until('reply bubble open', () => shown(t.bubble()));
    expect(document.activeElement).toBe(t.toggle());
    expect(getComputedStyle(t.toggle()).outlineStyle).toBe('none');
    await userEvent.keyboard('{Enter}');
    await until('folded by the keyboard', () => t.toggle().getAttribute('aria-expanded') === 'false');
    expect(getComputedStyle(t.toggle()).outlineStyle).toBe('solid');
  });
});
