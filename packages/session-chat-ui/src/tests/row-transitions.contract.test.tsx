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
        const rowish = effect.target instanceof HTMLElement && effect.target.matches('[data-index], [data-row-leaving]');
        if (rowish) seen.add(animation);
      }
    }
    const frames = [...seen].map(a => (a.effect as KeyframeEffect).getKeyframes());
    return { moved: frames.filter(k => 'translate' in k[0]!).length, faded: frames.filter(k => 'opacity' in k[0]!).length };
  };
  return { host, state, view, settle, started };
}

it('plays for rows that appear and leave under a live turn, and leaves no copy behind', async () => {
  const { host, state, settle, started } = await mount();
  state.transcript.history.seed(old(10, 20));
  state.transcript.activeTurn.set(live([delivery, tool('running')]), 'generating');
  await settle();

  const sent = await started(() => state.transcript.activeTurn.set(live([delivery, tool('done'), send]), 'generating'));
  expect(sent.moved).toBeGreaterThan(0);
  expect(sent.faded).toBeGreaterThan(0);
  await until('leaving copies removed', () => !host.querySelector('[data-row-leaving]'));

  await settle();
  const spoken = await started(() => state.transcript.activeTurn.set(live([delivery, tool('done'), send, say]), 'generating'));
  expect(spoken.faded).toBeGreaterThan(0);
});

it('plays nothing for a first load, an older page, scrolling or a streamed token', async () => {
  const { host, state, view, settle, started } = await mount();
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
  expect(host.querySelector('[data-row-leaving]')).toBeNull();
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
