// @vitest-environment jsdom
import { render } from 'solid-js/web';
import { expect, it, vi } from 'vitest';
import type { ChatCommands } from '@session-chat/commands';
import { CommandsContext } from '@session-chat/components/contexts/CommandsContext';
import { ThemeContext } from '@session-chat/components/contexts/ThemeContext';
import { CachesContext } from '@session-chat/components/contexts/CachesContext';
import { SelfIdentityProvider } from '@session-chat/lib/self-identity';
import { createChatCaches } from '@session-chat/core/caches';
import { DEFAULT_CONFIG, buildChatTheme } from '@session-chat/core/config';
import type { MeasureCtx, RenderCtx } from '@session-chat/core/define';
import type { ChatMessage } from '@session-chat/model';
import { messageUnitDef, normalizeMessage } from './message.def';

vi.mock('../readable-label', async (importOriginal) => ({
  ...await importOriginal<typeof import('../readable-label')>(),
  conversationLabel: (text: string) => ({ text, width: text.length * 8, height: 18, size: 12, lineHeight: 18 }),
}));

function mount(message: ChatMessage, commands: ChatCommands) {
  const selfIdentity = { userId: 'owner', displayName: 'Owner', guguNumber: 123456 };
  const theme = buildChatTheme(DEFAULT_CONFIG, { preset: 'double', userGutter: 72, agentConversation: true });
  const caches = createChatCaches();
  const measure: MeasureCtx = { theme, caches, width: 600, selfIdentity, commands, isCollapsed: () => false, expanded: () => false };
  const ctx: RenderCtx = { measureCtx: () => measure, viewState: { isCollapsed: () => false } };
  const host = document.body.appendChild(document.createElement('div'));
  const dispose = render(() => ThemeContext.Provider({
    value: () => theme,
    get children() {
      return CachesContext.Provider({
        value: caches,
        get children() {
          return SelfIdentityProvider({
            value: () => selfIdentity,
            get children() {
              return CommandsContext.Provider({
                value: () => commands,
                get children() {
                  return messageUnitDef.Render({ data: normalizeMessage({ ...message, conversationPart: 'head' }), ctx, vars: messageUnitDef.vars! });
                },
              });
            },
          });
        },
      });
    },
  }), host);
  return { host, dispose: () => { dispose(); host.remove(); } };
}

it('opens the current agent session in preference to the agent contact', () => {
  const onOpenSender = vi.fn();
  const { host, dispose } = mount({ kind: 'message', id: 'agent', role: 'assistant', text: 'Reply' }, {
    conversationAgentName: () => 'Working agent',
    conversationAgentUserId: () => 'agent-user',
    conversationAgentSession: () => 'agent-session',
    onOpenSender,
  });
  try {
    const label = host.querySelector<HTMLButtonElement>('[data-slot="sender-name-link"]')!;
    expect(label.textContent).toBe('Working agent');
    label.click();
    expect(onOpenSender).toHaveBeenCalledExactlyOnceWith({ kind: 'session', sessionId: 'agent-session' });
  } finally { dispose(); }
});

it('opens the addressed sender of a delivered message', () => {
  const onOpenSender = vi.fn();
  const userId = '12345678-0123-4567-89ab-0123456789ab';
  const text = `<gugu_delivery route="chat" chat_kind="dm" from="Peer" from_id="user:${userId}"><![CDATA[Input]]></gugu_delivery>`;
  const { host, dispose } = mount({ kind: 'message', id: 'delivery', role: 'user', text }, { onOpenSender });
  try {
    const label = host.querySelector<HTMLButtonElement>('[data-slot="sender-name-link"]')!;
    expect(label.textContent).toBe('Peer');
    label.click();
    expect(onOpenSender).toHaveBeenCalledExactlyOnceWith({ kind: 'sender', userId });
  } finally { dispose(); }
});

it('keeps the label for a delivered message without an address and offers no sender action', () => {
  const onOpenSender = vi.fn();
  const text = '<gugu_delivery route="chat" chat_kind="group" from="Peer"><![CDATA[Input]]></gugu_delivery>';
  const { host, dispose } = mount({ kind: 'message', id: 'incomplete-delivery', role: 'user', text }, { onOpenSender });
  try {
    expect(host.querySelector('[title="Peer"]')?.textContent).toBe('Peer');
    expect(host.querySelector('[data-slot="sender-name-link"]')).toBeNull();
    expect(onOpenSender).not.toHaveBeenCalled();
  } finally { dispose(); }
});
