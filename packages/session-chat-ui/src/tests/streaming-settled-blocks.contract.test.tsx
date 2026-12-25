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
import { locateFindRange } from '@session-chat/find-highlight';
import { pressedSelection } from '@/components/chat/messageMenuTarget';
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

function conversation(width = 900) {
  const context = createChatContext({ locale: () => 'en-US' });
  context.setLayout({ preset: 'double', userGutter: width === 390 ? 0 : 72, agentConversation: true, phone: width === 390 });
  const state = createChatState(context);
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;inset:0;width:${width}px;height:900px`;
  document.body.append(host);
  const parse = vi.spyOn(state.parseCaches, 'parseBlocksStreaming');
  const view = createChatView({ context, state, parent: host, stickToBottom: true, commands: { conversationClock: () => 4000 } });
  disposers.push(() => { view.dispose(); state.dispose(); context.dispose(); host.remove(); });
  return { state, host, parse, view, context };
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
    expect(textNode(host, 'Finish')!.parentElement!.closest('p')).toBe(first.parentElement!.closest('p'));
    expect(card.querySelectorAll('p > br')).toHaveLength(257);
    expect(card.querySelector('[role="note"]')?.getAttribute('aria-label')).toBe('Result ready' + '\n4'.repeat(256) + '\nFinish');
    const runs = card.querySelectorAll('.gg-md');
    expect(height()).toBeCloseTo(258 * line, 0);
    expect(runs[runs.length - 1]!.getBoundingClientRect().bottom - runs[0]!.getBoundingClientRect().top).toBeCloseTo(height(), 0);
  });
});

const boundary = '\n4'.repeat(66) + '\nBoundary';
const query = 'Boundary\nFinish';
type Conversation = ReturnType<typeof conversation>;

async function readReply({ host, view }: Conversation, start: string) {
  const reply = () =>
    [...host.querySelectorAll<HTMLElement>('[data-conversation-text]')].find(el =>
      el.textContent?.includes(start) && el.textContent.includes('Finish'));
  await until('both ends of the reply are painted', reply, Boolean);
  const body = reply()!;
  const selection = document.getSelection()!;
  // A fade can split a word into several text nodes. Select the range the product itself highlights.
  const match = locateFindRange(body, query, 0);
  expect(match).not.toBeNull();
  selection.removeAllRanges();
  selection.addRange(match!);
  const picked = pressedSelection(body).text;
  selection.selectAllChildren(body);
  const whole = pressedSelection(body).text;
  selection.removeAllRanges();
  const aria = body.closest('[data-user-card]')!.querySelector('[role="note"]')!.getAttribute('aria-label');
  const hits = (await view.find(query))?.total;
  void view.find('');
  return { picked, whole, aria, hits };
}

async function fullReply(text: string, width: number, start = 'Start') {
  const reference = conversation(width);
  reference.state.transcript.history.seed([turnWithText(text)]);
  const result = await readReply(reference, start);
  expect(result.picked).toBe(query);
  expect(result.hits).toBe(1);
  return result;
}

for (const width of [900, 390]) {
  for (const [name, lead] of [
    ['plain lines', 'Start'],
    ['a link definition', '[x]: https://example.org\nStart'],
    ['inline math', 'Start $x^2$'],
  ]) {
    it(`matches a single parse across a hard break after ${name} at ${width}px`, async () => {
      const source = lead + boundary;
      const text = source + '\nFinish';
      const reference = await fullReply(text, width);
      const live = conversation(width);
      live.state.transcript.activeTurn.set(turnWithText(source));
      await until('boundary is painted before the append', () => textNode(live.host, 'Boundary'), Boolean);
      live.state.transcript.activeTurn.set(turnWithText(text));
      expect(await readReply(live, 'Start')).toEqual(reference);
    });
  }
}

it('releases the removed reply and reads a reinserted message like a single parse', async () => {
  const live = conversation();
  const source = 'Start' + boundary;
  const text = source + '\nFinish';
  const reference = await fullReply(text, 900);
  live.state.transcript.activeTurn.set(turnWithText(source));
  await until('first group is painted', () => textNode(live.host, 'Boundary'), Boolean);
  live.state.transcript.activeTurn.set(turnWithText(text));
  await until('last line is painted', () => textNode(live.host, 'Finish'), Boolean);
  const prior = live.state.parseCaches.parseBlocksStreaming('a', text);
  const turn = turnWithText(text);
  live.state.transcript.activeTurn.set({ ...turn, items: turn.items.slice(0, 1) });
  await until('reply is withdrawn', () => !textNode(live.host, 'Finish'));
  live.state.transcript.activeTurn.set(turn);
  const actual = await readReply(live, 'Start');
  expect(live.state.parseCaches.parseBlocksStreaming('a', text) === prior, 'withdrawn blocks survived').toBe(false);
  expect(actual).toEqual(reference);
});

it('keeps identical message ids separate across model changes and a return to the original reply', async () => {
  const live = conversation();
  const other = createChatState(live.context);
  disposers.push(() => other.dispose());
  const source = 'Start' + boundary;
  const text = source + '\nFinish';
  const elsewhere = 'Elsewhere' + boundary + '\nFinish';
  const reference = await fullReply(text, 900);
  const second = await fullReply(elsewhere, 900, 'Elsewhere');
  live.state.transcript.activeTurn.set(turnWithText(source));
  await until('first group is painted', () => textNode(live.host, 'Boundary'), Boolean);
  live.state.transcript.activeTurn.set(turnWithText(text));
  await until('last line is painted', () => textNode(live.host, 'Finish'), Boolean);
  other.transcript.activeTurn.set(turnWithText(elsewhere));
  live.view.setModel(other);
  expect(await readReply(live, 'Elsewhere')).toEqual(second);
  live.view.setModel(live.state);
  expect(await readReply(live, 'Start')).toEqual(reference);
});
