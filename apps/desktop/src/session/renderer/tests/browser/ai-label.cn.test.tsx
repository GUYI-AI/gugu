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
import { createReactHarness, displayIdentity, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import '@/styles/tokens.css';
import '@renderer/index.css';
import '@renderer/lib/stores/app-state';

const { MessageBubble } = await import('@/components/chat/MessageBubble');
const { useForwardToChats } = await import('@/components/chat/forwardToChats');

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
  { name: 'an agent\u2019s direct message', over: { sender_user_id: 'agent-1' }, isAgent: true, group: false, copied: 'Hello from the dock\n(AI-generated content)' },
  { name: 'a reply in the official support chat, which shows its agent as a service', over: { sender_user_id: 'agent-1' }, isAgent: true, group: false, service: true, copied: 'Hello from the dock\n(AI-generated content)' },
  { name: 'a message an agent sent for me', over: { sent_by_agent: true, is_mine: true }, isAgent: false, copied: 'Hello from the dock\n(AI-generated content)' },
  { name: 'a person\u2019s message', over: { sender_user_id: 'person-1' }, isAgent: false, copied: 'Hello from the dock' },
])('copies $name from a chat', async ({ over, isAgent, group = true, service = false, copied }) => {
  await i18n.changeLanguage('en-US');
  await page.viewport(1200, 800);
  const write = vi.spyOn(platform, 'writeClipboardText').mockResolvedValue();
  const msg = message({ id: 'm1', content: 'Hello from the dock', content_type: 'text', ...over });
  harness = createReactHarness();
  await renderWithAppProviders(harness, <MessageSenderProvider message={msg} group={group}>
    <MessageBubble msg={msg} isGroup={group} isAgent={isAgent} memberProfiles={{}} memberProfile={service ? { userId: 'agent-1', type: 'agent', displayName: 'Support', avatarUrl: null, peerControls: { showAgent: false, openProfile: false, apps: false, readReceipts: false, createTopic: false } } as never : undefined} onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}} />
  </MessageSenderProvider>);
  await until('the words are drawn', () => harness.container.textContent!.includes('Hello from the dock'));
  // The badge and the copied note go together: an agent\u2019s words have both, a person\u2019s neither.
  expect(harness.container.querySelector('[data-ai-sent]')?.textContent ?? null).toBe(copied.includes('AI-generated') ? 'AI generated' : null);
  await userEvent.click(page.getByText('Hello from the dock'), { button: 'right' });
  await userEvent.click(page.getByRole('menuitem', { name: 'Copy', exact: true }));
  await until('the clipboard was written', () => write.mock.calls.length > 0);
  expect(write).toHaveBeenCalledExactlyOnceWith(copied);
});

function ForwardProbe({ capture }: { capture: (forward: ReturnType<typeof useForwardToChats>) => void }) {
  const forward = useForwardToChats();
  useEffect(() => { capture(forward); }, [capture, forward]);
  return null;
}

it('keeps the label on an agent’s words when they are forwarded as a quote under someone else’s message', async () => {
  await i18n.changeLanguage('en-US');
  let forward: ReturnType<typeof useForwardToChats> | undefined;
  const sent: string[] = [];
  harness = createReactHarness();
  await renderWithAppProviders(harness, <ForwardProbe capture={(handler) => { forward = handler; }} />, { chat: {
    sendMessageToChat: async (_chat: string, body: string) => { sent.push(body); return undefined; },
    forwardMessage: async (source) => { sent.push('content' in source ? source.content ?? '' : ''); },
    identitiesById: { 'agent-1': displayIdentity('agent-1', { type: 'agent', display_name: 'Claude' }), 'person-1': displayIdentity('person-1', { display_name: 'Lin' }) },
  } });
  await forward!([
    { kind: 'message', message: message({ id: 'a', sender_user_id: 'agent-1', content: 'The report is ready.', content_type: 'text' }) },
    { kind: 'message', message: message({ id: 'p', sender_user_id: 'person-1', content: 'Thanks.', content_type: 'text' }) },
    { kind: 'text', sender: 'Claude', text: 'Answer from the task.', ai: true },
  ], ['chat'], { text: '', toUserIds: [] });
  const quote = sent.join('\n');
  expect(quote.match(/\(AI-generated content\)/g)).toHaveLength(2);
  expect(quote).not.toMatch(/Thanks\.\n(> )?\(AI-generated content\)/);
});
