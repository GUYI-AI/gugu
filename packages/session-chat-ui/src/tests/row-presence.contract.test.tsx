/** @jsxImportSource solid-js */
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { createChatContext } from '../chat-context';
import { createChatState } from '../state/chat-state';
import { createChatView } from '../chat-view';
import { ANIMATION_WINDOW_SEEN_EVENT } from '@gugu/session-shared/animation-visibility';
import type { TranscriptTurn } from '../model';
import { untilStable } from '../../../../tests/support/awaitCondition';
import { plainMessageBody } from './fixtures/plain-message-body';

const peer = 'user:11111111-1111-4111-8111-111111111111';
const cleanup: (() => void)[] = [];
afterEach(() => { while (cleanup.length) cleanup.pop()?.(); });

const delivery = { kind: 'message', id: 'in', seq: 0, role: 'user', text:
  `<gugu_delivery route="chat" from="Peer" from_id="${peer}" from_type="agent" chat="group" chat_kind="group" msg="msg:in"><![CDATA[please check]]></gugu_delivery>` };
const thought = { kind: 'thinking', id: 'th', seq: 1, text: 'Looking at both masks first.\n\nThen the fade.', status: 'done', startedAt: 1, durationMs: 1000 };
const tool = (status: 'running' | 'done') => ({ kind: 'mcp-tool-call', id: 't1', toolCallId: 't1', seq: 2, title: 'shot', server: 'browser', tool: 'shot', status, rawInput: '{"path":"/a"}', outputText: 'ok' });
const said = { kind: 'message', id: 'said', seq: 3, role: 'assistant', text: 'I will check both masks.' };
const send = { kind: 'mcp-tool-call', id: 's1', toolCallId: 's1', seq: 4, title: 'Send', server: 'gugu', tool: 'message_send', status: 'done',
  rawInput: JSON.stringify({ chat_id: 'group', to_user_ids: [peer], text: 'checking now' }), outputText: 'sent (id=msg:6417511d-8f36-4cbc-8cbb-81ce9f97df73)' };
const live = (items: object[]) => ({ id: 'live', seq: 100, initiator: 'agent', startedAt: Date.now(), items }) as unknown as TranscriptTurn;
const old = (from: number, to: number) => Array.from({ length: to - from }, (_, k) => {
  const i = from + k;
  return { id: `o${i}`, seq: i, initiator: 'user', items: [
    { kind: 'message', id: `o${i}-u`, seq: 0, role: 'user', text: `question ${i}` },
    { kind: 'message', id: `o${i}-a`, seq: 1, role: 'assistant', text: `answer ${i}` }] } as unknown as TranscriptTurn;
});

const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve(undefined)));

async function mount() {
  await page.viewport(900, 800);
  const context = createChatContext({ locale: () => 'en-US', layout: { preset: 'double', agentConversation: true, userGutter: 0 },
    actor: id => id === peer ? { id, type: 'agent', name: 'Peer' } : null, chatName: () => 'group', chatKind: () => 'group' });
  const state = createChatState(context);
  const host = document.body.appendChild(document.createElement('div'));
  host.style.cssText = 'position:fixed;left:0;top:0;width:900px;height:700px';
  const view = createChatView({ context, state, parent: host, commands: { onMessageBodyMount: plainMessageBody } });
  cleanup.push(() => { view.dispose(); state.dispose(); context.dispose(); host.remove(); });
  const rows = () => [...host.querySelectorAll<HTMLElement>('[data-chat-rows] > [data-index]')]
    .map(element => ({ element, rect: element.getBoundingClientRect() }))
    .filter(row => row.rect.height > 0.5)
    .sort((a, b) => a.rect.top - b.rect.top);
  const settle = () => untilStable('rows settle', () => JSON.stringify(rows().map(row => [row.element.dataset.index, row.rect.top, row.rect.height])), 30);
  /** Every frame of a change: how tall the canvas was, and that no row was drawn over another. */
  const watch = async (change: () => void) => {
    const canvas = host.querySelector<HTMLElement>('[data-chat-canvas]')!;
    const heights = [canvas.getBoundingClientRect().height];
    const overlaps: string[] = [];
    // The tween's clock moves with the frames, so a slow machine cannot finish it between two of them.
    let now = performance.now();
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    change();
    for (let i = 0; i < 30; i++) {
      await frame();
      now += 16;
      const drawn = rows();
      for (let k = 1; k < drawn.length; k++) {
        const over = drawn[k - 1]!.rect.bottom - drawn[k]!.rect.top;
        if (over > 1) overlaps.push(`frame ${i}: ${drawn[k - 1]!.element.innerText.slice(0, 20)} over ${drawn[k]!.element.innerText.slice(0, 20)} by ${over}`);
      }
      const height = canvas.getBoundingClientRect().height;
      if (Math.abs(height - heights.at(-1)!) > 0.5) heights.push(height);
    }
    clock.mockRestore();
    await settle();
    return { heights, overlaps };
  };
  return { host, state, view, rows, settle, watch };
}

const send2 = { ...send, outputText: 'sent (id=msg:7417511d-8f36-4cbc-8cbb-81ce9f97df73)' };

it('closes the rows an event removes, as the rows themselves, without drawing any over another', async () => {
  const { host, state, settle, watch } = await mount();
  state.transcript.history.seed(old(10, 20));
  state.transcript.activeTurn.set(live([delivery, thought, tool('done'), send2]), 'generating');
  await settle();
  const look = (node: Element) => [...node.querySelectorAll('*')].map(child => {
    const style = getComputedStyle(child);
    return [style.color, style.backgroundColor, style.font, style.borderColor].join('|');
  }).join('\n');
  const drawn = [...host.querySelectorAll<HTMLElement>('[data-row-kind]')].filter(row => !row.dataset.itemId?.startsWith('o'));
  const looks = drawn.map(look);
  const texts = drawn.map(row => row.textContent);
  let during: string[] = [];
  let duringTexts: (string | null)[] = [];
  const result = await watch(() => {
    state.transcript.activeTurn.set(live([delivery, thought, tool('done'), send2, { ...tool('running'), id: 't2', toolCallId: 't2', seq: 5 }]), 'generating');
    requestAnimationFrame(() => {
      during = drawn.map(row => row.isConnected ? look(row) : 'gone');
      duringTexts = drawn.map(row => row.textContent);
    });
  });
  expect(result.overlaps).toEqual([]);
  // Every row that was there looked, on its way out, as it did before.
  // Each row that went was still itself a frame in: the same words, drawn as before.
  const went = drawn.flatMap((row, i) => row.isConnected ? [] : [i]);
  expect(went.length).toBeGreaterThan(0);
  // A live line's clock may pass a second meanwhile.
  const words = (text: string | null | undefined) => text?.replace(/\d+s\b/g, 'Ns');
  expect(went.map(i => words(duringTexts[i]))).toEqual(went.map(i => words(texts[i])));
  expect(went.map(i => during[i])).toEqual(went.map(i => looks[i]));
});

it('plays the same tween for a click on the process line, a tally and a thought as for an event', async () => {
  const { host, state, settle, watch } = await mount();
  state.transcript.history.seed(old(10, 20));
  state.transcript.history.seed([...old(10, 20), { ...live([delivery, thought, tool('done'), said]), endedAt: Date.now(), outcome: { kind: 'done' } } as TranscriptTurn]);
  await settle();
  const toggle = (id: RegExp) => [...host.querySelectorAll<HTMLElement>('[data-collapse-id]')]
    .find(element => id.test(element.dataset.collapseId!) && !element.dataset.collapseId!.startsWith('o'))!;
  const clicked: string[] = [];
  for (const id of [/^agent-activity:/, /process/, /:run:/, /^th$/]) {
    const target = toggle(id);
    if (!target) continue;
    const open = await watch(() => target.click());
    clicked.push(`${id.source} ${open.heights.length > 2 ? 'tween' : open.heights.join(',')}`);
    expect(open.overlaps).toEqual([]);
  }
  const close = await watch(() => toggle(/process/).click());
  clicked.push(`close ${close.heights.length > 2 ? 'tween' : close.heights.join(',')}`);
  expect(close.overlaps).toEqual([]);
  expect(clicked).toEqual([`^agent-activity: tween`, 'process tween', ':run: tween', '^th$ tween', 'close tween']);
});

it('tweens nothing for a first load, an older page or scrolling', async () => {
  const { state, view, settle, watch, host } = await mount();
  await watch(() => state.transcript.history.seed(old(10, 60)));
  view.scrollToTop();
  await settle();
  const canvas = host.querySelector<HTMLElement>('[data-chat-canvas]')!;
  const first = canvas.getBoundingClientRect().height;
  const prepended = await watch(() => state.transcript.history.prepend(old(0, 10)));
  // Sized once per row as it is estimated and measured, never grown from nothing over frames.
  expect(prepended.heights.length, prepended.heights.join(',')).toBeLessThanOrEqual(3);
  expect(canvas.getBoundingClientRect().height).toBeGreaterThan(first);
});


it('never counts a send as a tool step, not even before its receipt', async () => {
  const { host, state, settle } = await mount();
  const running = { ...send, status: 'running', outputText: '' };
  const counted: string[] = [];
  // The thought keeps the process line out of the exchange's fold, so its tally stays on screen.
  for (const items of [[{ ...thought, seq: 0 }, tool('done')], [{ ...thought, seq: 0 }, tool('done'), running]]) {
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

it('never grows a new row past its height and back', async () => {
  const { state, settle, watch } = await mount();
  state.transcript.history.seed(old(10, 20));
  state.transcript.activeTurn.set(live([delivery]), 'generating');
  await settle();
  // The steps viewport arrives with the first step: a guess at its height is far above what it measures.
  const { heights } = await watch(() => state.transcript.activeTurn.set(live([delivery, thought]), 'generating'));
  expect(heights.length).toBeGreaterThan(2);
  expect(heights).toEqual([...heights].sort((a, b) => a - b));
});

const seen = (value: boolean) => window.dispatchEvent(new CustomEvent(ANIMATION_WINDOW_SEEN_EVENT, { detail: value }));
it('draws a change made while the window is minimized in one step', async () => {
  const { state, settle, watch } = await mount();
  state.transcript.history.seed(old(10, 20));
  state.transcript.activeTurn.set(live([delivery]), 'generating');
  await settle();
  cleanup.push(() => seen(true));
  seen(false);
  const { heights } = await watch(() => state.transcript.activeTurn.set(live([delivery, thought]), 'generating'));
  expect(heights.length, heights.join(',')).toBeLessThanOrEqual(2);
});
