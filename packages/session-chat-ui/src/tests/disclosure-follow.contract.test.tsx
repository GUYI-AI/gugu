/** @jsxImportSource solid-js */
import { afterEach, describe, expect, it } from 'vitest';
import { createChatContext } from '@session-chat/chat-context';
import { createChatView } from '@session-chat/chat-view';
import type { ChatMessage, TranscriptTurn } from '@session-chat/model';
import { createChatState } from '@session-chat/state/chat-state';
import { until, untilStable } from '../../../../tests/support/awaitCondition';

/**
 * Opening details while following keeps following as long as the clicked header stays in view; details too tall for that
 * pin the header where it was, read from its head. Closing always keeps following. A reader who scrolled into history
 * keeps the clicked row where it was.
 */
const peer = 'user:11111111-1111-4111-8111-111111111111';
const me = '22222222-2222-4222-8222-222222222222';
const dispose: (() => void)[] = [];
afterEach(() => dispose.splice(0).forEach(fn => fn()));

const say = (id: string, role: ChatMessage['role'], text: string): ChatMessage => ({ kind: 'message', id, seq: 0, role, text });
const delivery = (id: string) => say(id, 'user',
  `<gugu_delivery route="chat" from="d3" from_id="${peer}" from_type="agent" chat="group" chat_kind="group" msg="msg:${id}"><![CDATA[Agent update ${id}]]></gugu_delivery>`);
const done = (id: string, items: unknown[]): TranscriptTurn => ({ id, seq: 0, initiator: 'user', outcome: { kind: 'done' }, startedAt: Date.now() - 200_000, items } as TranscriptTurn);
const shell = (id: string, command: string) => ({ kind: 'execute-tool-call', id, seq: 0, toolCallId: id, toolName: 'Bash', title: 'Run', command, status: 'done' });

function mount({ commands = 3, received = 2, height = 520, reply = 'All green.', plan = 'Checking.' } = {}) {
  const context = createChatContext({ locale: () => 'en-US', layout: { preset: 'double', agentConversation: true, userGutter: 72 },
    actor: id => id === peer ? { id, type: 'agent', name: 'd3' } : null,
    selfIdentity: () => ({ userId: me, displayName: 'Owner', guguNumber: null }), chatName: () => 'gugu', chatKind: () => 'group' });
  const state = createChatState(context);
  state.transcript.history.seed([
    ...Array.from({ length: 6 }, (_, i) => done(`filler-${i}`, [say(`fq-${i}`, 'user', `Question ${i}`), say(`fa-${i}`, 'assistant', `Answer ${i}`)])),
    done('work', [say('ask', 'user', 'Check the build'), say('plan', 'assistant', plan),
      shell('sh-1', `grep -rn needle ${'packages/session-chat-ui/src/components/rows/'.repeat(6)}`),
      ...Array.from({ length: commands - 1 }, (_, i) => shell(`sh-${i + 2}`, `cat file-${i + 2}.txt`)),
      say('reply', 'assistant', reply)]),
    done('incoming', Array.from({ length: received }, (_, i) => delivery(`in-${i + 1}`))),
  ]);
  state.session.setBackgroundTasks({ commands: [{ id: 'cmd', launchToolCallId: 'toolu_cmd', taskId: 'task-1', name: 'pnpm test' }], subagents: [] });
  const host = document.body.appendChild(document.createElement('div'));
  host.style.cssText = `position:fixed;inset:0;width:800px;height:${height}px`;
  const view = createChatView({ context, state, parent: host });
  dispose.push(() => { view.dispose(); state.dispose(); context.dispose(); host.remove(); });
  const outer = () => host.querySelector<HTMLElement>('[data-chat-scroll]')!;
  const settle = () => untilStable('scroll settles', () => [outer().scrollHeight, outer().scrollTop]);
  return { host, state, outer, settle, bottom: async () => { view.scrollToBottom(); await settle(); },
    gap: () => outer().scrollHeight - outer().clientHeight - outer().scrollTop };
}
type Mounted = ReturnType<typeof mount>;

const button = (host: HTMLElement, selector: string) => host.querySelector<HTMLElement>(`${selector}`)?.closest<HTMLElement>('[data-collapse-id]')
  ?? host.querySelector<HTMLElement>(`${selector} [data-collapse-id]`);
const click = async (m: Mounted, selector: string) => {
  const target = button(m.host, selector)!;
  const was = target.getAttribute('aria-expanded');
  target.click();
  await until(`${selector} toggled`, () => button(m.host, selector)?.getAttribute('aria-expanded') !== was);
  await m.settle();
};
/** Each disclosure, with what must already be open for it to be on screen. */
const disclosures: [string, string, string[]][] = [
  ['finished turn summary', '[data-conversation-process="work:process"]', []],
  ['grouped shell commands', '[data-slot="tool-run"]', ['[data-conversation-process="work:process"]']],
  ['one step', '[data-conversation-step="sh-1"]', ['[data-conversation-process="work:process"]', '[data-slot="tool-run"]']],
  ['background commands', '[data-collapse-id="background-tasks:open"]', []],
  ['received messages', '[data-agent-activity]', []],
];

const ENVELOPE = (body: string) => `<gugu_delivery route="scheduled" from="Alice" from_id="user:alice" chat="7" chat_kind="group" msg="msg:m-1" at="2026-09-03 12:00">
  <reply_to msg="msg:quoted" from_id="user:bob" from="Bob"><![CDATA[the earlier plan]]></reply_to>
  <![CDATA[${body}]]>
</gugu_delivery>`;

/** A delivery card in the classic layout (a scheduled one draws its source header), details folded under the header. */
function mountDelivery(height: number) {
  const context = createChatContext({ locale: () => 'en-US', layout: { preset: 'double', userGutter: 72 } });
  const state = createChatState(context);
  state.transcript.history.seed([
    ...Array.from({ length: 6 }, (_, i) => done(`filler-${i}`, [say(`fq-${i}`, 'user', `Question ${i}`), say(`fa-${i}`, 'assistant', `Answer ${i}`)])),
    done('delivered', [say('d1', 'user', ENVELOPE('Please review the auth refactor before merging.')), say('d1-reply', 'assistant', 'On it.')]),
  ]);
  const host = document.body.appendChild(document.createElement('div'));
  host.style.cssText = `position:fixed;inset:0;width:800px;height:${height}px`;
  const view = createChatView({ context, state, parent: host });
  dispose.push(() => { view.dispose(); state.dispose(); context.dispose(); host.remove(); });
  const outer = () => host.querySelector<HTMLElement>('[data-chat-scroll]')!;
  const settle = () => untilStable('scroll settles', () => [outer().scrollHeight, outer().scrollTop]);
  return { host, state, outer, settle, bottom: async () => { view.scrollToBottom(); await settle(); },
    gap: () => outer().scrollHeight - outer().clientHeight - outer().scrollTop };
}

describe('disclosures while following the conversation', () => {
  it.each(disclosures)('keeps following through opening and closing the %s while its header stays in view', async (_, selector, opened) => {
    const m = mount();
    await until('disclosure mounted', () => !!button(m.host, opened[0] ?? selector));
    for (const prerequisite of opened) await click(m, prerequisite);
    await m.bottom();
    await until('disclosure mounted', () => !!button(m.host, selector));
    expect(m.state.scroll.get().kind).toBe('tail');
    expect(m.gap()).toBeLessThanOrEqual(1);
    const height = m.outer().scrollHeight;
    await click(m, selector);
    expect(m.outer().scrollHeight).not.toBe(height);
    expect(m.state.scroll.get().kind).toBe('tail');
    expect(m.gap()).toBeLessThanOrEqual(1);
    await click(m, selector);
    expect(m.state.scroll.get().kind).toBe('tail');
    expect(m.gap()).toBeLessThanOrEqual(1);
  });

  it.each([
    ['finished turn summary', '[data-conversation-process="work:process"]', [], { height: 300 }],
    ['grouped shell commands', '[data-slot="tool-run"]', ['[data-conversation-process="work:process"]'], { commands: 30, height: 300 }],
    ['one step', '[data-conversation-step="sh-1"]', ['[data-conversation-process="work:process"]', '[data-slot="tool-run"]'], { height: 320 }],
    ['narration', '[data-conversation-narration="plan"]', ['[data-conversation-process="work:process"]'],
      { height: 320, plan: `Checking. ${'An intermediate explanation with enough detail to wrap. '.repeat(18)}` }],
    ['received messages', '[data-agent-activity]', [], { received: 20 }],
  ] as const)('pins the %s at its header when opening them would push it above the view', async (_, selector, opened, size) => {
    const m = mount(size);
    await until('disclosure mounted', () => !!button(m.host, opened[0] ?? selector));
    for (const prerequisite of opened) await click(m, prerequisite);
    await m.bottom();
    await until('disclosure mounted', () => !!button(m.host, selector));
    expect(m.state.scroll.get().kind).toBe('tail');
    const top = () => button(m.host, selector)!.getBoundingClientRect().top;
    const before = top();
    await click(m, selector);
    expect(m.state.scroll.get().kind).toBe('anchor');
    // Where it was, or whole at the top edge when that edge already cut it.
    expect(Math.abs(top() - Math.max(before, m.outer().getBoundingClientRect().top))).toBeLessThanOrEqual(1);
    expect(m.gap()).toBeGreaterThan(1);
  });

  it('pins a header the top edge already cuts with the whole header in view', async () => {
    const m = mount();
    const process = '[data-conversation-process="work:process"]';
    await until('process mounted', () => !!button(m.host, process));
    await m.bottom();
    const top = () => button(m.host, process)!.getBoundingClientRect().top - m.outer().getBoundingClientRect().top;
    // Shorten the view until the top edge cuts a few pixels off the header, still at the bottom.
    m.host.style.height = `${520 - top() - 6}px`;
    await m.bottom();
    expect(m.state.scroll.get().kind).toBe('tail');
    expect(top()).toBeLessThan(0);
    await click(m, process);
    expect(m.state.scroll.get().kind).toBe('anchor');
    expect(top()).toBeGreaterThanOrEqual(0);
  });

  it.each([['header low in the view', 'tail'], ['header near the top', 'anchor']] as const)('opens delivery details with the %s and ends %s', async (place, kind) => {
    const m = mountDelivery(520);
    const toggle = () => m.host.querySelector<HTMLElement>('[data-delivery-card="d1"] [data-collapse-id]');
    await until('delivery mounted', () => !!toggle());
    await m.bottom();
    const top = () => toggle()!.getBoundingClientRect().top - m.outer().getBoundingClientRect().top;
    // Near the top: shorten the view until the header sits just below its top edge, still at the bottom.
    if (place === 'header near the top') m.host.style.height = `${520 - top() + 20}px`;
    await m.bottom();
    expect(m.state.scroll.get().kind).toBe('tail');
    const before = top();
    toggle()!.click();
    await until('details open', () => toggle()?.getAttribute('aria-expanded') === 'true');
    await m.settle();
    expect(m.state.scroll.get().kind).toBe(kind);
    if (kind === 'tail') expect(m.gap()).toBeLessThanOrEqual(1);
    else expect(Math.abs(top() - before)).toBeLessThanOrEqual(1);
  });

  it('keeps following when details are opened again while they are still closing', async () => {
    const m = mount();
    const process = '[data-conversation-process="work:process"]';
    await until('process mounted', () => !!button(m.host, process));
    await m.bottom();
    await click(m, process);
    const top = () => button(m.host, process)!.getBoundingClientRect().top - m.outer().getBoundingClientRect().top;
    // Open, the header sits just inside the view, so what has yet to close is more than the room above it.
    m.host.style.height = `${520 - top() + 6}px`;
    await m.bottom();
    const open = m.outer().scrollHeight;
    // Both in one task: no frame has run, so nothing of the close has been taken off the canvas yet.
    button(m.host, process)!.click();
    expect(button(m.host, process)!.getAttribute('aria-expanded')).toBe('false');
    button(m.host, process)!.click();
    await m.settle();
    expect(button(m.host, process)!.getAttribute('aria-expanded')).toBe('true');
    expect(m.state.scroll.get().kind).toBe('tail');
    expect(m.gap()).toBeLessThanOrEqual(1);
    expect(m.outer().scrollHeight).toBe(open);
  });

  it('keeps following when closing details whose header is already above the view', async () => {
    const m = mount({ height: 300, reply: 'Long reply paragraph.\n\n'.repeat(12) });
    const process = '[data-conversation-process="work:process"]';
    m.state.viewState.setCollapsed('work:process', true);
    await until('steps open', () => button(m.host, process)?.getAttribute('aria-expanded') === 'true');
    await m.bottom();
    // Above the view by more than closing takes away: the header stays above the new bottom view.
    expect(button(m.host, process)!.getBoundingClientRect().top).toBeLessThan(m.outer().getBoundingClientRect().top - 120);
    await click(m, process);
    expect(m.state.scroll.get().kind).toBe('tail');
    expect(m.gap()).toBeLessThanOrEqual(1);
  });

  it.each(disclosures)('keeps the %s where the reader clicked it in history', async (_, selector, opened) => {
    const m = mount();
    await until('disclosure mounted', () => !!button(m.host, opened[0] ?? selector));
    for (const prerequisite of opened) await click(m, prerequisite);
    await m.bottom();
    await until('disclosure mounted', () => !!button(m.host, selector));
    m.outer().scrollTop -= 40;
    await until('reader leaves the tail', () => m.state.scroll.get().kind === 'anchor');
    await m.settle();
    const top = () => button(m.host, selector)!.getBoundingClientRect().top;
    const before = top();
    await click(m, selector);
    expect(m.state.scroll.get().kind).toBe('anchor');
    expect(Math.abs(top() - before)).toBeLessThanOrEqual(1);
  });
});
