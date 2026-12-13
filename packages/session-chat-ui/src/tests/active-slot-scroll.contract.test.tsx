/** @jsxImportSource solid-js */
import { createChatContext } from '@session-chat/chat-context';
import { createChatView } from '@session-chat/chat-view';
import { createChatState } from '@session-chat/state/chat-state';
import { expect, it } from 'vitest';
import { untilStable } from '../../../../tests/support/awaitCondition';

const sender = 'user:fixture-agent';
const activity = `<gugu_delivery route="session-direct" from="Fixture peer" from_id="${sender}" from_type="agent" msg="msg:fixture-prior"><![CDATA[Prior activity]]></gugu_delivery>`;

for (const slot of [18, 22]) {
  it(`keeps the reader still when active slot ${slot} changes hands mid-drag`, async () => {
    const context = createChatContext({ locale: () => 'en-US',
      layout: { preset: 'double', userGutter: 0, agentConversation: true },
      actor: id => id === sender ? { id, name: 'Fixture peer', type: 'agent' } : null });
    const state = createChatState(context);
    const host = document.body.appendChild(document.createElement('div'));
    host.style.cssText = 'position:fixed;top:0;left:0;width:640px;height:460px';
    // Replace a header + zero-height folded child with two messages, keeping the reader's index and id.
    const update = (replace: boolean) => {
      const messages = Array.from({ length: 50 }, (_, i) => ({ id: `u-${i}`, text: `Message ${i}` }));
      if (replace) messages.splice(slot, 1, { id: 'short', text: 'First row' }, { id: 'long', text: 'Long new content. '.repeat(35) });
      else messages[slot] = { id: 'activity', text: activity };
      state.transcript.activeTurn.set({ id: 'live', seq: 0, initiator: 'agent',
        items: messages.map((message, seq) => ({ ...message, kind: 'message', role: 'user', seq })) }, 'generating');
    };
    update(false);
    const view = createChatView({ context, state, parent: host, stickToBottom: true });
    try {
      const scroll = host.querySelector<HTMLElement>('[data-chat-scroll]')!;
      const settle = () => untilStable('rows settle', () => [scroll.scrollHeight, scroll.clientHeight, scroll.scrollTop]);
      const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      const top = () => host.querySelector<HTMLElement>('[data-item-id="u-21"]')!.getBoundingClientRect().top;
      await settle();
      view.scrollToItem('u-21');
      await settle();
      const header = host.querySelector('[data-agent-activity]')!.getBoundingClientRect();
      expect(header.bottom < 0).toBe(slot < 21);
      expect(header.top).toBeLessThan(scroll.clientHeight);
      const height = scroll.scrollHeight;
      scroll.scrollTop += 2;
      scroll.dispatchEvent(new Event('scroll'));
      await frame();
      const start = top();
      update(true);
      for (let i = 0; i < 12; i++) {
        await frame();
        expect(Math.abs(top() - start), `reader drift at frame ${i}`).toBeLessThanOrEqual(1);
      }
      expect(scroll.scrollHeight).toBeGreaterThan(height);
    } finally {
      view.dispose(); state.dispose(); context.dispose(); host.remove();
    }
  });
}
