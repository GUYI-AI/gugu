import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { i18n } from '@/i18n';
import { AuthContext } from '@/store/auth';
import { ContactsHandleContext, type ContactsContextValue } from '@/store/contactsContext';
import { createSelectStore } from '@/lib/selectStore';
import type { ContactUser } from '@gugu/core/shared/types/contacts';
import type { TabContentProps } from '@renderer/features/tabs/core/tab-provider';
import '@renderer/index.css';
import '@/styles/tokens.css';

// 「智能体设置」 on the details page of an agent's conversation: the first row of the 「智能体」 group, only for an agent
// I own (the contacts page's 「设置」 condition), opening the contacts page's AgentSettingsModal on its first page.
vi.mock('@renderer/features/sessions/session-view-context', () => ({
  useSessionViewContext: () => ({ projectId: 'p1' }),
  useWorkspaceViewModel: () => ({ paneLayout: { openBeside: () => undefined } }),
}));
vi.mock('@renderer/features/sessions/stores/session-registry', () => {
  const store = { data: { title: '小菜', providerId: 'codex', createdAt: 0, isPinned: false, isPinnedToSidebar: false } };
  return {
    sessionRegistry: {
      get: () => ({ sessions: new Map([['s1', store]]) }),
      allSessions: () => new Map([['s1', store]]),
    },
  };
});
vi.mock('@renderer/features/sessions/view/session-actions', () => ({
  useSessionTabCommands: () => [{ id: 'session:reload', label: '重启此智能体', run: () => undefined }],
}));
vi.mock('@renderer/features/sessions/stores/session-agent-bindings', () => ({ sessionAgentBindings: { bindingFor: () => ({ agentUserId: 'agent-1' }) } }));
vi.mock('@renderer/features/live-window/LiveWindowDetailsCard', () => ({ LiveWindowDetailsCard: () => null }));
vi.mock('@/lib/chatSummariesBridge', async (original) => ({ ...(await original<object>()), agentChatOf: () => null, setChatRowNotificationLevel: async () => undefined, useChatSummaries: () => undefined }));
vi.mock('@/hooks/useShownAgentName', () => ({ useShownAgentName: ({ name }: { name: string }) => name }));
vi.mock('@/lib/avatarIdentity', async (original) => ({ ...(await original<object>()), useAvatarIdentity: () => null }));
vi.mock('@/components/agentsettings/AgentSettingsModal', () => ({
  AgentSettingsModal: ({ agent, initialTab }: { agent: ContactUser; initialTab?: string }) =>
    <div data-testid="agent-settings-modal">{agent.id}:{initialTab ?? 'first'}</div>,
}));

const { TabContent } = await import('@renderer/features/sessions/session-details-tab-view');

let harness: ReturnType<typeof createReactHarness> | undefined;
afterEach(() => {
  harness?.cleanup();
  harness = undefined;
});

const props = { host: { resolvedTabs: [{ kind: 'session-details', isActive: true, resource: { state: { sessionId: 's1' } } }] } } as unknown as TabContentProps;

async function mount(ownerUserId: string) {
  await i18n.changeLanguage('zh-CN');
  const contacts = createSelectStore({ contacts: [{ id: 'agent-1', type: 'agent', owner_user_id: ownerUserId, display_name: '小菜' }] } as unknown as ContactsContextValue);
  const auth = { user: { id: 'me' }, loading: false, status: 'signed-in', updateUser: () => undefined, logout: async () => ({ success: true }) } as unknown as React.ContextType<typeof AuthContext>;
  harness = createReactHarness();
  harness.container.classList.add('emlight', 'gugu-skin');
  await harness.render(
    <AuthContext.Provider value={auth}>
      <ContactsHandleContext.Provider value={contacts}>
        <TabContent {...props} />
      </ContactsHandleContext.Provider>
    </AuthContext.Provider>
  );
}

it('puts 智能体设置 first in the 智能体 group for my own agent and opens its settings on the first page', async () => {
  await mount('me');
  const settings = page.getByTestId('session-details-agent-settings');
  await expect.element(settings).toHaveTextContent('智能体设置');
  const rows = [...settings.element().parentElement!.querySelectorAll('[data-testid^="session-details-"]')].map((row) => row.getAttribute('data-testid'));
  expect(rows.slice(0, 2)).toEqual(['session-details-agent-settings', 'session-details-session:reload']);
  await settings.click();
  await expect.element(page.getByTestId('agent-settings-modal')).toHaveTextContent('agent-1:first');
});

it('has no 智能体设置 for an agent someone else owns', async () => {
  await mount('someone-else');
  await expect.element(page.getByTestId('session-details-session:reload')).toBeVisible();
  expect(page.getByTestId('session-details-agent-settings').query()).toBeNull();
});
