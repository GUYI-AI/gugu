import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { i18n } from '@/i18n';
import { publishSelfIdentity } from '@/lib/selfIdentityBridge';
import { UI_EVENTS } from '@/lib/uiEvents';
import { AuthContext } from '@/store/auth';
import { ContactsHandleContext, type ContactsContextValue } from '@/store/contactsContext';
import { createSelectStore } from '@/lib/selectStore';
import type { ContactUser } from '@gugu/core/shared/types/contacts';
import type { TabContentProps } from '@renderer/features/tabs/core/tab-provider';
import '@renderer/index.css';
import '@/styles/tokens.css';

// 「智能体设置」 on the details page of an agent's conversation: the first row of the 「智能体」 group, only for an agent
// I own (the contacts page's 「设置」 condition). The settings window is the shell's (AgentSettingsHost): the row asks for it.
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
const agentIdentity = vi.hoisted(() => ({ owner: 'me' }));
vi.mock('@/lib/avatarIdentity', async (original) => ({ ...(await original<object>()),
  useAvatarIdentity: (id: string) => (id === 'agent-1' ? { id, type: 'agent', owner_user_id: agentIdentity.owner } : null) }));

vi.mock('@/components/agentsettings/AgentSettingsModal', () => ({
  AgentSettingsModal: ({ agent, initialTab }: { agent: ContactUser; initialTab?: string }) =>
    <div data-testid="agent-settings-modal">{agent.id}:{initialTab ?? 'first'}</div>,
}));

const { AgentSettingsHost } = await import('@/components/AgentSettingsHost');
const { TabContent } = await import('@renderer/features/sessions/session-details-tab-view');

let harness: ReturnType<typeof createReactHarness> | undefined;
afterEach(() => {
  harness?.cleanup();
  harness = undefined;
});

const props = { host: { resolvedTabs: [{ kind: 'session-details', isActive: true, resource: { state: { sessionId: 's1' } } }] } } as unknown as TabContentProps;

async function mount(ownerUserId: string) {
  await i18n.changeLanguage('zh-CN');
  agentIdentity.owner = ownerUserId;
  publishSelfIdentity({ userId: 'me', displayName: null, guguNumber: null });
  harness = createReactHarness();
  harness.container.classList.add('emlight', 'gugu-skin');
  await harness.render(<TabContent {...props} />);
}

it('puts 智能体设置 first in the 智能体 group for my own agent and asks the shell for its settings', async () => {
  await mount('me');
  const asked: unknown[] = [];
  const listen = (event: Event) => asked.push((event as CustomEvent).detail);
  window.addEventListener(UI_EVENTS.sessionpageAgentSettings, listen);
  const settings = page.getByTestId('session-details-agent-settings');
  await expect.element(settings).toHaveTextContent('智能体设置');
  const rows = [...settings.element().parentElement!.querySelectorAll('[data-testid^="session-details-"]')].map((row) => row.getAttribute('data-testid'));
  expect(rows.slice(0, 2)).toEqual(['session-details-agent-settings', 'session-details-session:reload']);
  await settings.click();
  window.removeEventListener(UI_EVENTS.sessionpageAgentSettings, listen);
  expect(asked).toEqual([{ agentUserId: 'agent-1' }]);
});

it('has no 智能体设置 for an agent someone else owns', async () => {
  await mount('someone-else');
  await expect.element(page.getByTestId('session-details-session:reload')).toBeVisible();
  expect(page.getByTestId('session-details-agent-settings').query()).toBeNull();
});

it('the shell opens the contacts page settings window, on its first page, for the agent the details page asks for', async () => {
  const contacts = createSelectStore({ contacts: [{ id: 'agent-1', type: 'agent', owner_user_id: 'me', display_name: '小菜' }] } as unknown as ContactsContextValue);
  const auth = { user: { id: 'me' }, loading: false, status: 'signed-in', updateUser: () => undefined, logout: async () => ({ success: true }) } as unknown as React.ContextType<typeof AuthContext>;
  harness = createReactHarness();
  await harness.render(
    <AuthContext.Provider value={auth}>
      <ContactsHandleContext.Provider value={contacts}><AgentSettingsHost /></ContactsHandleContext.Provider>
    </AuthContext.Provider>
  );
  expect(page.getByTestId('agent-settings-modal').query()).toBeNull();
  window.dispatchEvent(new CustomEvent(UI_EVENTS.sessionpageAgentSettings, { detail: { agentUserId: 'agent-1' } }));
  await expect.element(page.getByTestId('agent-settings-modal')).toHaveTextContent('agent-1:first');
});
