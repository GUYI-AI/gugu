/** @jsxImportSource solid-js */
import { renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { createChatContext } from '@session-chat/chat-context';
import { createChatView } from '@session-chat/chat-view';
import { generateMockTranscript } from '@session-chat/mock-transcript';
import { createChatState } from '@session-chat/state/chat-state';
import { expect, it } from 'vitest';
import { hostRowPrompts } from '../../../../apps/desktop/src/lib/pendingSessionDeliveries';
import type { LifeView } from '../../../../apps/desktop/src/session/shared/core/sessions/session-life';
import { untilStable } from '../../../../tests/support/awaitCondition';

it('keeps the reader still when a rejected agent delivery loses its activity header', async () => {
  const context = createChatContext({ locale: () => 'en-US', layout: { preset: 'double', userGutter: 0, agentConversation: true } });
  const state = createChatState(context);
  const host = document.body.appendChild(document.createElement('div'));
  host.style.cssText = 'position:fixed;top:0;left:0;width:640px;height:460px';
  const prior = generateMockTranscript(20, 7);
  state.transcript.history.seed(prior);
  // Separate inbox deliveries: the first is refused before admission; the host pumps the next one.
  const receive = (rejected: boolean) => {
    const items: LifeView['pending']['items'] = ['peer', 'next', 'reader', 'rest'].map((id, i) => {
      const text = renderDeliveryEnvelope({
        route: 'chat', chat: `group-${i}`, chatKind: 'group', from: id, fromId: `user:${id}`,
        fromType: i ? 'human' : 'agent', messageId: `msg:${id}`, at: '2026-11-02 04:00 UTC-8',
        content: i === 3 ? 'More messages below the reader. '.repeat(80) : `Message from ${id}`,
      });
      const failure = i === 0 && rejected ? 'Refused' : null;
      return { seq: i + 1, messageId: id, preview: id, text, kind: 'inbox-batch', failure,
        state: failure ? 'failed' : i === Number(rejected) ? 'dispatching' : 'queued' };
    });
    const life: LifeView = { sessionId: 's', version: rejected ? 2 : 1, kind: 'ready', stage: null, hold: null, failure: null,
      lastExit: null, nativeSession: null, pending: { count: rejected ? 3 : 4, items } };
    state.session.setPendingMessages(hostRowPrompts(life, prior));
  };
  receive(false);
  const view = createChatView({ context, state, parent: host, stickToBottom: true });
  try {
    const scroll = host.querySelector<HTMLElement>('[data-chat-scroll]')!;
    const settle = () => untilStable('rows settle', () => [scroll.scrollHeight, scroll.clientHeight, scroll.scrollTop]);
    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    const row = () => host.querySelector<HTMLElement>('[data-item-id="reader"]')!;
    const index = () => Number(row().closest<HTMLElement>('[data-index]')!.dataset.index);
    await settle();
    view.scrollToItem('reader');
    await settle();
    expect(host.querySelector('[data-agent-activity]')!.getBoundingClientRect().bottom).toBeLessThan(0);
    const before = index();
    scroll.scrollTop += 2;
    scroll.dispatchEvent(new Event('scroll'));
    await frame();
    const start = row().getBoundingClientRect().top;
    receive(true);
    // The header closes over a height tween before its row is gone, and the reader holds still on every frame of it.
    for (let i = 0; i < 12 || index() !== before - 1; i++) {
      await frame();
      expect(Math.abs(row().getBoundingClientRect().top - start), `frame ${i}`).toBeLessThanOrEqual(1);
    }
    expect(host.querySelector('[data-agent-activity]')).toBeNull();
  } finally {
    view.dispose(); state.dispose(); context.dispose(); host.remove();
  }
});
