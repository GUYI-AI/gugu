/**
 * The China edition marks the agent's words that leave through a copy (标识办法 art. 4) and says so beside what an agent
 * sent for someone. A person's own words go out as they were typed.
 */
import { act, useEffect, useRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { buildChatTheme, createChatContext, createChatState, createChatView, DEFAULT_CONFIG } from '@gugu/session-chat-ui';
import { MessageSenderProvider } from '@/components/chat/MessageSenderProvider';
import { i18n } from '@/i18n';
import '@/i18n/registerMessagingCatalog';
import { platform } from '@/platform';
import { createReactHarness, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import '@/styles/tokens.css';
import '@renderer/index.css';
import '@renderer/lib/stores/app-state';

const { MessageBubble } = await import('@/components/chat/MessageBubble');

let harness: ReturnType<typeof createReactHarness>;
afterEach(() => { harness?.cleanup(); vi.restoreAllMocks(); });

it('marks a copied reply of the agent, and leaves what the person typed alone', async () => {
  const written = vi.fn(async (_text: string) => {});
  function Harness() {
    const parent = useRef<HTMLDivElement>(null);
    useEffect(() => {
      const context = createChatContext({ locale: () => 'en-US', theme: buildChatTheme(DEFAULT_CONFIG, { preset: 'double', userGutter: 48, agentConversation: true }) });
      const state = createChatState(context);
      state.transcript.history.seed([{ id: 'turn', seq: 1, initiator: 'user', items: [
        { kind: 'message', id: 'question', role: 'user', seq: 0, text: 'My own words' },
        { kind: 'message', id: 'answer', role: 'assistant', seq: 1, text: 'The harbor stirred at dawn.' },
      ] }]);
      const view = createChatView({ context, state, parent: parent.current!,
        commands: { writeClipboardText: written, agentCopyText: (text) => `${text}\n[AI]` } });
      return () => view.dispose();
    }, []);
    return <div ref={parent} style={{ width: 720, height: 600 }} />;
  }
  await page.viewport(900, 700);
  harness = createReactHarness(); await harness.render(<Harness />);
  const buttons = () => [...harness.container.querySelectorAll<HTMLElement>('[data-slot="message-copy"]')];
  await until('both messages offer a copy', () => buttons().length === 2);
  for (const button of buttons()) await act(async () => { button.click(); });
  expect(written.mock.calls.map((call) => call[0]).sort()).toEqual(['My own words', 'The harbor stirred at dawn.\n[AI]']);
});

it.each([
  { name: 'an agent\u2019s message', over: { sender_user_id: 'agent-1' }, isAgent: true, copied: 'Hello from the dock\n(AI-generated content)' },
  { name: 'a message an agent sent for me', over: { sent_by_agent: true, is_mine: true }, isAgent: false, copied: 'Hello from the dock\n(AI-generated content)' },
  { name: 'a person\u2019s message', over: { sender_user_id: 'person-1' }, isAgent: false, copied: 'Hello from the dock' },
])('copies $name from a chat', async ({ over, isAgent, copied }) => {
  await i18n.changeLanguage('en-US');
  await page.viewport(1200, 800);
  const write = vi.spyOn(platform, 'writeClipboardText').mockResolvedValue();
  const msg = message({ id: 'm1', content: 'Hello from the dock', content_type: 'text', ...over });
  harness = createReactHarness();
  await renderWithAppProviders(harness, <MessageSenderProvider message={msg} group>
    <MessageBubble msg={msg} isGroup isAgent={isAgent} memberProfiles={{}} onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}} />
  </MessageSenderProvider>);
  await until('the words are drawn', () => harness.container.textContent!.includes('Hello from the dock'));
  if ('sent_by_agent' in over) expect(harness.container.querySelector('[data-ai-sent]')!.textContent).toBe('AI generated');
  await userEvent.click(page.getByText('Hello from the dock'), { button: 'right' });
  await userEvent.click(page.getByRole('menuitem', { name: 'Copy', exact: true }));
  await until('the clipboard was written', () => write.mock.calls.length > 0);
  expect(write).toHaveBeenCalledExactlyOnceWith(copied);
});
