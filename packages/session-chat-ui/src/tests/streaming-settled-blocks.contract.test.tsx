/** @jsxImportSource solid-js */
/**
 * Chromium contract: while an agent reply streams, its settled blocks keep their DOM.
 *
 * The streaming parse keeps settled blocks object-stable so their rows survive each chunk. The bubble's copy text used
 * to take the full parse, which drops the streaming record: every chunk then re-parsed the whole reply and remounted
 * every block, and a reader's text selection in it vanished on the next chunk (owner, 2026-11-07).
 * Reading: a selection in the first paragraph survives later chunks. Positive control: the tail does grow.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createChatContext } from '@session-chat/chat-context';
import { createChatView } from '@session-chat/chat-view';
import { createChatState } from '@session-chat/state/chat-state';
import type { TranscriptItem, TranscriptTurn } from '@session-chat/model';
import { until, untilStable } from '../../../../tests/support/awaitCondition';

const disposers: (() => void)[] = [];
afterEach(() => disposers.splice(0).forEach(dispose => dispose()));

function liveTurn(words: number): TranscriptTurn {
  const text = `Settled paragraph. ${'It wraps across the bubble. '.repeat(6)}\n\nTail ${Array.from({ length: words }, (_, i) => `w${i}`).join(' ')}`;
  return turnWithText(text);
}

function turnWithText(text: string): TranscriptTurn {
  const items = [
    { kind: 'message', id: 'u', seq: 0, role: 'user', text: 'Explain.' },
    { kind: 'message', id: 'a', seq: 1, role: 'assistant', streaming: true, text },
  ] as TranscriptItem[];
  return { id: 'live', seq: 0, initiator: 'user', startedAt: 1000, items };
}

function textNode(root: Element, needle: string): Text | null {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue?.includes(needle)) return node as Text;
  return null;
}

function conversation() {
  const context = createChatContext({ locale: () => 'en-US' });
  context.setLayout({ preset: 'double', userGutter: 72, agentConversation: true });
  const state = createChatState(context);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;width:900px;height:900px';
  document.body.append(host);
  const parse = vi.spyOn(state.parseCaches, 'parseBlocksStreaming');
  const view = createChatView({ context, state, parent: host, stickToBottom: true, commands: { conversationClock: () => 4000 } });
  disposers.push(() => { view.dispose(); state.dispose(); context.dispose(); host.remove(); });
  return { state, host, parse };
}

describe('streaming reply', () => {
  it('keeps a selection in a settled block while later chunks arrive', async () => {
    const { state, host } = conversation();
    state.transcript.activeTurn.set(liveTurn(1), 'generating');
    await until('settled paragraph is painted', () => textNode(host, 'Settled paragraph'), Boolean);
    await untilStable('reply settles', () => host.textContent);
    const settled = textNode(host, 'Settled paragraph')!;
    const range = document.createRange();
    range.setStart(settled, 0);
    range.setEnd(settled, 'Settled'.length);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);

    for (const words of [2, 3, 4]) {
      state.transcript.activeTurn.set(liveTurn(words), 'generating');
      await until(`chunk ${words} is painted`, () => host.textContent?.includes(`w${words - 1}`), Boolean);
    }

    expect(settled.isConnected, 'the settled paragraph was rebuilt by a later chunk').toBe(true);
    expect(getSelection()!.toString()).toBe('Settled');
  });

  it('keeps completed lines mounted without adding paragraph gaps or dropping repeated lines', async () => {
    const { state, host, parse } = conversation();
    const source = 'Result **ready**' + '\n4'.repeat(256);
    state.transcript.activeTurn.set(turnWithText(source), 'generating');
    await until('first lines are painted', () => textNode(host, 'Result'), Boolean);
    const first = textNode(host, 'Result')!;
    const card = first.parentElement!.closest('[data-user-card]')!;
    const height = () => [...card.querySelectorAll('.gg-md')].reduce((sum, el) => sum + el.getBoundingClientRect().height, 0);
    const line = Number.parseFloat(getComputedStyle(first.parentElement!).lineHeight);
    state.transcript.activeTurn.set(turnWithText(source + '\nFinish'), 'generating');
    await until('last line is painted', () => textNode(host, 'Finish'), Boolean);
    expect(parse.mock.calls.filter(([, text]) => text === source + '\nFinish')).toHaveLength(1);
    expect(first.isConnected, 'a new line replaced the whole paragraph').toBe(true);
    expect(card.querySelector('[role="note"]')?.getAttribute('aria-label')).toBe('Result ready' + '\n4'.repeat(256) + '\nFinish');
    const runs = card.querySelectorAll('.gg-md');
    expect(height()).toBeCloseTo(258 * line, 0);
    expect(runs[runs.length - 1]!.getBoundingClientRect().bottom - runs[0]!.getBoundingClientRect().top).toBeCloseTo(height(), 0);
  });
});
