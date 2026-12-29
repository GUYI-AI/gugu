/** @jsxImportSource solid-js */
/**
 * Chromium contract: a step the reader opened during a run stays open and in view when the run goes on.
 *
 * The next remark of the reply splits the step group before it and the newer steps get a group of their own; the group
 * holding the opened step used to fold away with it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createChatContext } from '@session-chat/chat-context';
import { createChatView } from '@session-chat/chat-view';
import { createChatState } from '@session-chat/state/chat-state';
import type { TranscriptItem, TranscriptTurn } from '@session-chat/model';
import { until, untilStable } from '../../../../tests/support/awaitCondition';

const disposers: (() => void)[] = [];
afterEach(() => disposers.splice(0).forEach(dispose => dispose()));

const run = (id: string, seq: number, status: 'done' | 'running' = 'done') => ({ kind: 'execute-tool-call', id, seq,
  toolCallId: id, toolName: 'Bash', title: `echo ${id}`, command: `echo ${id}`, outputText: `${id} printed`, status } as TranscriptItem);
const say = (id: string, seq: number, text: string) => ({ kind: 'message', id, seq, role: 'assistant', text } as TranscriptItem);
// The latest remark is drawn as the bubble under the steps, so the steps around it read as one group until the next one.
const items: TranscriptItem[] = [
  { kind: 'message', id: 'u', seq: 0, role: 'user', text: 'Run the steps.' } as TranscriptItem,
  run('one', 1), say('first', 2, 'One is in.'), run('two', 3), run('three', 4, 'running'),
  say('second', 5, 'Three is in, checking the rest.'), run('four', 6), run('five', 7, 'running'),
];
const turn = (count: number): TranscriptTurn => ({ id: 'live', seq: 0, initiator: 'user', startedAt: 1000, items: items.slice(0, count) });

function mount() {
  const context = createChatContext({ locale: () => 'en-US' });
  context.setLayout({ preset: 'double', userGutter: 72, agentConversation: true });
  const state = createChatState(context);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;width:900px;height:1000px';
  document.body.append(host);
  const view = createChatView({ context, state, parent: host, commands: { conversationClock: () => 22000 } });
  disposers.push(() => { view.dispose(); state.dispose(); context.dispose(); host.remove(); });
  const all = () => [...host.querySelectorAll<HTMLElement>('[data-conversation-process] ~ * [data-collapse-id], [data-process-id] [data-collapse-id]')];
  const toggle = (text: string) => all().find((el) => el.textContent?.includes(text));
  const set = async (count: number) => {
    state.transcript.activeTurn.set(turn(count));
    await untilStable('transcript settles', () => [host.querySelector('[data-chat-canvas]')?.getBoundingClientRect().height, host.textContent]);
  };
  return { host, set, toggle };
}

/** The words are drawn where the reader sees them: inside the steps' viewport, not scrolled out of it. */
function expectInView(host: HTMLElement, words: string) {
  const viewport = host.querySelector<HTMLElement>('[data-slot="conversation-process-steps"]')!.getBoundingClientRect();
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node && !node.textContent?.includes(words)) node = walker.nextNode();
  expect(node, `"${words}" is drawn`).not.toBeNull();
  const range = document.createRange();
  range.selectNodeContents(node!);
  const box = range.getBoundingClientRect();
  expect(box.height).toBeGreaterThan(0);
  expect(box.top).toBeGreaterThanOrEqual(viewport.top - 1);
  expect(box.bottom).toBeLessThanOrEqual(viewport.bottom + 1);
}

describe('a step opened while the reply runs', () => {
  it('stays open and in view when a remark splits its group and more steps arrive', async () => {
    const { host, set, toggle } = mount();
    await set(5);
    await until('the group is listed', () => !!toggle('3 commands'));
    toggle('3 commands')!.click();
    await until('the step is listed', () => !!toggle('echo two'));
    toggle('echo two')!.click();
    await until('the step opens', () => host.textContent?.includes('two printed') === true);
    await set(8);
    expect(host.textContent).toContain('echo five');
    expect(toggle('echo two')?.getAttribute('aria-expanded')).toBe('true');
    expectInView(host, 'two printed');
  });

  it('stays open and in view when the group was closed and opened again before it splits', async () => {
    const { host, set, toggle } = mount();
    await set(5);
    await until('the group is listed', () => !!toggle('3 commands'));
    toggle('3 commands')!.click();
    await until('the step is listed', () => !!toggle('echo two'));
    toggle('echo two')!.click();
    await until('the step opens', () => host.textContent?.includes('two printed') === true);
    toggle('3 commands')!.click();
    await until('the group closes', () => !toggle('echo two'));
    toggle('3 commands')!.click();
    await until('the step is listed again, still open', () => host.textContent?.includes('two printed') === true);
    await set(8);
    expect(toggle('echo two')?.getAttribute('aria-expanded')).toBe('true');
    expectInView(host, 'two printed');
  });

  it('leaves the group closed when the reader closed it again', async () => {
    const { host, set, toggle } = mount();
    await set(5);
    await until('the group is listed', () => !!toggle('3 commands'));
    toggle('3 commands')!.click();
    await until('the step is listed', () => !!toggle('echo two'));
    toggle('echo two')!.click();
    await until('the step opens', () => host.textContent?.includes('two printed') === true);
    toggle('3 commands')!.click();
    await until('the group closes', () => !toggle('echo two'));
    await set(8);
    expect(toggle('echo two')).toBeUndefined();
    expect(host.textContent).not.toContain('two printed');
  });
});
