import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { ScreenBlockContext } from '@renderer/app/screen-block-context';
import { i18n } from '@/i18n';
import { UI_EVENTS } from '@/lib/uiEvents';
import type { ContactUser } from '@gugu/core/shared/types/contacts';
import type { TabContentProps } from '@renderer/features/tabs/core/tab-provider';
import '@renderer/index.css';
import '@/styles/tokens.css';

// 「智能体设置」 on the details page of an agent's conversation: shown by the shell's own rule for "an agent of mine"
// (useOwnedAgentConversationEntry → isOwnedAgent, the contacts page's 「设置」 rule), never for someone else's agent or the
// retired personal assistant; clicking it asks the shell to open the settings modal for that agent.
const binding = vi.hoisted(() => ({ agentUserId: 'mine' }));
vi.mock('@renderer/features/sessions/session-view-context', () => ({
  useSessionViewContext: () => ({ projectId: 'p1' }),
  useWorkspaceViewModel: () => ({ paneLayout: { openBeside: () => undefined } }),
}));
vi.mock('@renderer/features/sessions/stores/session-registry', () => {
  const store = { data: { title: '小菜', providerId: 'codex', createdAt: 0, isPinned: false, isPinnedToSidebar: false } };
  return { sessionRegistry: { get: () => ({ sessions: new Map([['s1', store]]) }), allSessions: () => new Map([['s1', store]]) } };
});
vi.mock('@renderer/features/sessions/view/session-actions', () => ({ useSessionTabCommands: () => [] }));
vi.mock('@renderer/features/sessions/stores/session-agent-bindings', () => ({ sessionAgentBindings: { bindingFor: () => binding } }));
vi.mock('@renderer/features/live-window/LiveWindowDetailsCard', () => ({ LiveWindowDetailsCard: () => null }));
vi.mock('@renderer/features/sessions/session-details-pages', () => ({ useSessionDetailsPages: () => ({ over: null, rows: null }) }));
vi.mock('@/lib/chatSummariesBridge', async (original) => ({ ...(await original<object>()), agentChatOf: () => null, setChatRowNotificationLevel: async () => undefined, useChatSummaries: () => undefined }));
vi.mock('@/hooks/useShownAgentName', () => ({ useShownAgentName: ({ name }: { name: string }) => name }));
vi.mock('@/lib/avatarIdentity', async (original) => ({ ...(await original<object>()), useAvatarIdentity: () => null }));
vi.mock('@/store/chatContext', async (original) => ({ ...(await original<object>()), useChatStoreReader: () => () => ({ identitiesById: Object.fromEntries(contacts.map((contact) => [contact.id, contact])) }) }));
vi.mock('@/lib/retiredAssistant', async (original) => ({ ...(await original<object>()), useRetiredAssistant: () => ({ state: 'value', value: { agentId: 'assistant' } }) }));

const { TabContent } = await import('@renderer/features/sessions/session-details-tab-view');
const { useOwnedAgentConversationEntry } = await import('@/hooks/useOwnedAgentConversationEntry');

const contacts = [
  { id: 'mine', type: 'agent', owner_user_id: 'me', display_name: '小菜' },
  { id: 'theirs', type: 'agent', owner_user_id: 'someone-else', display_name: '别人的' },
  { id: 'assistant', type: 'agent', owner_user_id: 'me', display_name: '个人助理' },
] as ContactUser[];

function Shell() {
  useOwnedAgentConversationEntry({ ownerId: 'me', chats: () => [], mobile: false, onOpen: () => undefined });
  return null;
}

let harness: ReturnType<typeof createReactHarness> | undefined;
afterEach(() => { harness?.cleanup(); harness = undefined; });

const props = { host: { resolvedTabs: [{ kind: 'session-details', isActive: true, resource: { state: { sessionId: 's1' } } }] } } as unknown as TabContentProps;

async function mount(agentUserId: string) {
  binding.agentUserId = agentUserId;
  await i18n.changeLanguage('zh-CN');
  harness = createReactHarness();
  harness.container.classList.add('emlight', 'gugu-skin');
  await harness.render(
    <ScreenBlockContext.Provider value={{ blockId: null, focused: true, multi: false }}>
      <Shell />
      <TabContent {...props} />
    </ScreenBlockContext.Provider>
  );
  await expect.element(page.getByTestId('session-details-search')).toBeVisible();
}

it('shows 智能体设置 for my agent and asks the shell to open its settings', async () => {
  await mount('mine');
  const row = page.getByTestId('session-details-agent-settings');
  await expect.element(row).toHaveTextContent('智能体设置');
  const asked: unknown[] = [];
  const listen = (event: Event) => asked.push((event as CustomEvent).detail);
  window.addEventListener(UI_EVENTS.openAgentSettings, listen);
  await row.click();
  window.removeEventListener(UI_EVENTS.openAgentSettings, listen);
  expect(asked).toEqual([{ agentUserId: 'mine' }]);
});

it("has no 智能体设置 for someone else's agent", async () => {
  await mount('theirs');
  expect(page.getByTestId('session-details-agent-settings').query()).toBeNull();
});

it('has no 智能体设置 for the retired personal assistant', async () => {
  await mount('assistant');
  expect(page.getByTestId('session-details-agent-settings').query()).toBeNull();
});
