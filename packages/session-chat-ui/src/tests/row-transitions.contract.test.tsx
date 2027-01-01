/** @jsxImportSource solid-js */
import { afterEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { createChatContext } from '../chat-context';
import { createChatState } from '../state/chat-state';
import { createChatView } from '../chat-view';
import type { TranscriptTurn } from '../model';
import { until, untilStable } from '../../../../tests/support/awaitCondition';
import { plainMessageBody } from './fixtures/plain-message-body';

const peer = 'user:11111111-1111-4111-8111-111111111111';
const cleanup: (() => void)[] = [];
afterEach(() => { while (cleanup.length) cleanup.pop()?.(); });

const delivery = { kind: 'message', id: 'in', seq: 0, role: 'user', text:
  `<gugu_delivery route="chat" from="Peer" from_id="${peer}" from_type="agent" chat="group" chat_kind="group" msg="msg:in"><![CDATA[please check]]></gugu_delivery>` };
const tool = (status: 'running' | 'done') => ({ kind: 'mcp-tool-call', id: 't1', toolCallId: 't1', seq: 1, title: 'shot', server: 'browser', tool: 'shot', status, rawInput: '{}', outputText: '' });
const send = { kind: 'mcp-tool-call', id: 's1', toolCallId: 's1', seq: 2, title: 'Send', server: 'gugu', tool: 'message_send', status: 'done',
  rawInput: JSON.stringify({ chat_id: 'group', to_user_ids: [peer], text: 'checking now' }), outputText: 'sent (id=msg:6417511d-8f36-4cbc-8cbb-81ce9f97df73)' };
const say = { kind: 'message', id: 'say', seq: 3, role: 'assistant', text: 'The gradient comes from two masks.' };
const live = (items: object[]) => ({ id: 'live', seq: 100, initiator: 'agent', startedAt: Date.now(), items }) as unknown as TranscriptTurn;
const old = (from: number, to: number) => Array.from({ length: to - from }, (_, k) => {
  const i = from + k;
  return { id: `o${i}`, seq: i, initiator: 'user', items: [
    { kind: 'message', id: `o${i}-u`, seq: 0, role: 'user', text: `question ${i}` },
    { kind: 'message', id: `o${i}-a`, seq: 1, role: 'assistant', text: `answer ${i}` }] } as unknown as TranscriptTurn;
});

async function mount() {
  await page.viewport(900, 800);
  const context = createChatContext({ locale: () => 'en-US', layout: { preset: 'double', agentConversation: true, userGutter: 0 },
    actor: id => id === peer ? { id, type: 'agent', name: 'Peer' } : null, chatName: () => 'group', chatKind: () => 'group' });
  const state = createChatState(context);
  const host = document.body.appendChild(document.createElement('div'));
  host.style.cssText = 'position:fixed;left:0;top:0;width:900px;height:700px';
  const view = createChatView({ context, state, parent: host, commands: { onMessageBodyMount: plainMessageBody } });
  cleanup.push(() => { view.dispose(); state.dispose(); context.dispose(); host.remove(); });
  const rows = () => [...host.querySelectorAll<HTMLElement>('[data-index]')];
  const settle = async () => {
    await untilStable('rows settle', () => JSON.stringify(rows().map(el => [el.dataset.index, el.getBoundingClientRect().top, el.getBoundingClientRect().height])), 30);
    await until('transitions end', () => host.getAnimations({ subtree: true }).length === 0 || !host.getAnimations({ subtree: true }).some(a => (a.effect as KeyframeEffect).getKeyframes().some(f => 'translate' in f)));
  };
  /** Every translate/opacity transition this module starts, seen on any of the next frames. */
  const started = async (change: () => void) => {
    const seen = new Set<Animation>();
    change();
    for (let i = 0; i < 6; i++) {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      for (const animation of host.getAnimations({ subtree: true })) {
        const effect = animation.effect as KeyframeEffect;
        const rowish = effect.target instanceof HTMLElement && effect.target.matches('[data-index]');
        if (rowish) seen.add(animation);
      }
    }
    const frames = [...seen].map(a => (a.effect as KeyframeEffect).getKeyframes());
    return { moved: frames.filter(k => 'translate' in k[0]!).length, faded: frames.filter(k => 'opacity' in k[0]!).length };
  };
  return { host, state, view, settle, started };
}

it('plays for rows that move or appear under a live turn, and fades none in where another gave way', async () => {
  const { state, settle, started } = await mount();
  state.transcript.history.seed(old(10, 20));
  await settle();

  const arrived = await started(() => state.transcript.activeTurn.set(live([delivery]), 'generating'));
  expect(arrived.faded).toBeGreaterThan(0);

  state.transcript.activeTurn.set(live([delivery, tool('running')]), 'generating');
  await settle();
  // The process line gives way to the send, which is there at once instead of fading in from nothing.
  const sent = await started(() => state.transcript.activeTurn.set(live([delivery, tool('done'), send]), 'generating'));
  expect(sent.moved).toBeGreaterThan(0);
  expect(sent.faded).toBe(0);
});

it('plays nothing for a first load, an older page, scrolling or a streamed token', async () => {
  const { state, view, settle, started } = await mount();
  expect(await started(() => state.transcript.history.seed(old(10, 20)))).toEqual({ moved: 0, faded: 0 });
  await settle();
  expect(await started(() => view.scrollToTop())).toEqual({ moved: 0, faded: 0 });
  await settle();
  expect(await started(() => state.transcript.history.prepend(old(0, 10)))).toEqual({ moved: 0, faded: 0 });
  await settle();
  view.scrollToBottom();
  state.transcript.activeTurn.set(live([say]), 'generating');
  await settle();
  expect(await started(() => state.transcript.activeTurn.set(live([{ ...say, text: `${say.text} More.` }]), 'generating'))).toEqual({ moved: 0, faded: 0 });
});

it('plays nothing while a running turn is scrolled out of view and back, or an older page arrives', async () => {
  const { state, view, settle, started } = await mount();
  state.transcript.history.seed(old(10, 60));
  state.transcript.activeTurn.set(live([delivery, tool('done'), send, say]), 'generating');
  await settle();
  expect(await started(() => view.scrollToTop())).toEqual({ moved: 0, faded: 0 });
  await settle();
  expect(await started(() => state.transcript.history.prepend(old(0, 10)))).toEqual({ moved: 0, faded: 0 });
  await settle();
  expect(await started(() => view.scrollToBottom())).toEqual({ moved: 0, faded: 0 });
});

it('shows every row as itself on every frame of a change: no stand-in, and no style but translate and opacity', async () => {
  const { host, state, settle } = await mount();
  state.transcript.history.seed(old(10, 20));
  state.transcript.activeTurn.set(live([delivery, tool('done')]), 'generating');
  await settle();
  const layer = host.querySelector<HTMLElement>('[data-chat-rows]')!;
  const look = () => new Map([...layer.querySelectorAll<HTMLElement>('[data-index] *')].map(node => {
    const style = getComputedStyle(node);
    return [node, [style.color, style.backgroundColor, style.font, style.borderColor].join('|')];
  }));
  expect(layer.querySelector('[data-user-card]')).not.toBeNull();
  state.transcript.activeTurn.set(live([delivery, tool('done'), send]), 'generating');
  const frames: Map<HTMLElement, string>[] = [], properties = new Set<string>();
  for (let i = 0; i < 20; i++) {
    await new Promise(resolve => requestAnimationFrame(resolve));
    expect([...layer.children].filter(child => !child.hasAttribute('data-index'))).toEqual([]);
    frames.push(look());
    for (const animation of layer.getAnimations({ subtree: true })) {
      const effect = animation.effect as KeyframeEffect;
      if (!(effect.target instanceof HTMLElement) || !effect.target.matches('[data-index]')) continue;
      for (const frame of effect.getKeyframes()) for (const key of Object.keys(frame)) {
        if (!['offset', 'computedOffset', 'easing', 'composite'].includes(key)) properties.add(key);
      }
    }
  }
  expect([...properties].sort()).toEqual(['translate']);
  await settle();
  const settledLook = look();
  for (const frame of frames) for (const [node, style] of frame) {
    if (settledLook.has(node)) expect(style, node.outerHTML.slice(0, 200)).toBe(settledLook.get(node));
  }
});

it('never counts a send as a tool step, not even before its receipt', async () => {
  const { host, state, settle } = await mount();
  const running = { ...send, status: 'running', outputText: '' };
  const counted: string[] = [];
  const thought = { kind: 'thinking', id: 'th', seq: 0, text: 'Looking.', status: 'done', startedAt: Date.now(), durationMs: 1000 };
  // The thought keeps the process line out of the exchange's fold, so its tally stays on screen.
  for (const items of [[thought, tool('done')], [thought, tool('done'), running]]) {
    state.transcript.activeTurn.set(live(items), 'generating');
    await settle();
    counted.push(...[...host.querySelectorAll<HTMLElement>('[data-row-kind="tool-run"]')].map(row => row.innerText.trim()));
  }
  expect(counted.length).toBeGreaterThanOrEqual(2);
  expect(new Set(counted), counted.join(' | ')).toEqual(new Set([counted[0]]));
});

it('draws an agent session delivery as activity from its first frame, before any directory knows the sender', async () => {
  const { host, state, settle } = await mount();
  const unknown = 'session:22222222-2222-4222-8222-222222222222';
  state.transcript.activeTurn.set(live([{ kind: 'message', id: 'pong', seq: 0, role: 'user', text:
    `<gugu_delivery route="session-direct" from="Helper" from_id="${unknown}" msg="msg:pong"><![CDATA[PONG]]></gugu_delivery>`,
    // Handed to the running turn and not yet echoed by it.
    sendStatus: { state: 'accepted' } }]), 'generating');
  await settle();
  expect(host.querySelector('[data-agent-activity]')).not.toBeNull();
  expect(host.querySelector('[data-user-card]')).toBeNull();
});
