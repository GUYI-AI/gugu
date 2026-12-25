import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { ScreenBlockContext } from '@renderer/app/screen-block-context';
import { i18n } from '@/i18n';
import { agentDetailsBridge, type AgentDetails } from '@/lib/agentDetailsBridge';
import type { ContactUser } from '@gugu/core/shared/types/contacts';
import type { TabContentProps } from '@renderer/features/tabs/core/tab-provider';
import '@renderer/index.css';
import '@/styles/tokens.css';

// The details of an agent's conversation: what changes the agent is drawn for an agent of mine only (the shell's own
// rule, useOwnedAgentConversationEntry → isOwnedAgent), never for someone else's or the retired personal assistant.
// What it shows and changes comes from the shell over lib/agentDetailsBridge; here the model is published by hand.
const binding = vi.hoisted(() => ({ agentUserId: 'mine' }));
vi.mock('@renderer/features/sessions/session-view-context', () => ({
  useSessionViewContext: () => ({ projectId: 'p1' }),
  useWorkspaceViewModel: () => ({ paneLayout: { openBeside: () => undefined } }),
}));
const loaded = vi.hoisted(() => ({ session: true }));
vi.mock('@renderer/features/sessions/stores/session-registry', () => {
  const store = { data: { title: '小菜', providerId: 'codex', createdAt: 0, isPinned: false, isPinnedToSidebar: false } };
  return { sessionRegistry: { get: () => (loaded.session ? { sessions: new Map([['s1', store]]) } : undefined), allSessions: () => new Map(loaded.session ? [['s1', store]] : []) } };
});
vi.mock('@renderer/features/sessions/view/session-actions', () => ({ useSessionTabCommands: () => [] }));
vi.mock('@renderer/features/sessions/stores/session-agent-bindings', () => ({ sessionAgentBindings: { bindingFor: () => binding } }));
vi.mock('@renderer/features/live-window/LiveWindowDetailsCard', () => ({ LiveWindowDetailsCard: () => null }));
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

const model: AgentDetails = {
  name: '小菜', bio: '看测试的', avatar: null, paused: false, autoReply: false, groups: 0,
  setPaused: vi.fn(), saveBio: vi.fn(async () => {}), changePicture: vi.fn(async () => {}), rename: vi.fn(async () => {}),
  setAutoReply: vi.fn(), archive: vi.fn(async () => true),
};

let harness: ReturnType<typeof createReactHarness> | undefined;
afterEach(() => {
  harness?.cleanup(); harness = undefined; loaded.session = true;
  agentDetailsBridge().publish('mine', undefined);
});

const props = { host: { resolvedTabs: [{ kind: 'session-details', isActive: true, resource: { state: { sessionId: 's1' } } }] } } as unknown as TabContentProps;

async function mount(agentUserId: string) {
  binding.agentUserId = agentUserId;
  agentDetailsBridge().publish('mine', model);
  await i18n.changeLanguage('zh-CN');
  harness = createReactHarness();
  harness.container.classList.add('emlight', 'gugu-skin');
  await harness.render(
    <ScreenBlockContext.Provider value={{ blockId: null, focused: true, multi: false }}>
      <Shell />
      <TabContent {...props} />
    </ScreenBlockContext.Provider>
  );
  await expect.element(page.getByTestId(loaded.session ? 'session-details-search' : 'session-details')).toBeVisible();
}

it('draws what changes my agent, and hands 指令 to the shell to draw', async () => {
  await mount('mine');
  await expect.element(page.getByTestId('agent-details-bio')).toHaveTextContent('看测试的');
  await expect.element(page.getByTestId('session-details-groups')).toHaveTextContent('暂无');
  await page.getByTestId('session-details-auto-reply').click();
  expect(model.setAutoReply).toHaveBeenCalledExactlyOnceWith(true);

  await page.getByTestId('session-details-more').click();
  await expect.element(page.getByTestId('session-details-copy-agent-id')).toBeVisible();
  await page.getByTestId('session-details-pause').click();
  expect(model.setPaused).toHaveBeenCalledOnce();

  await page.getByTestId('session-details-instructions').click();
  await expect.element(page.getByTestId('session-details-page-instructions')).toBeInTheDocument();
  const slot = agentDetailsBridge().pages().get('mine:instructions')!;
  expect(slot.element.dataset.testid).toBe('session-details-page-instructions');
  slot.onBack();
  await expect.element(page.getByTestId('session-details-instructions')).toBeVisible();
  expect(agentDetailsBridge().pages().size).toBe(0);
});

it('is there for my agent while its session is not loaded', async () => {
  loaded.session = false;
  await mount('mine');
  await expect.element(page.getByTestId('session-details-name')).toHaveTextContent('小菜');
  await expect.element(page.getByTestId('session-details-auto-reply')).toBeVisible();
  expect(page.getByTestId('session-details-search').query()).toBeNull();
});

it.each([['someone else\'s agent', 'theirs'], ['the retired personal assistant', 'assistant']])('changes nothing of %s', async (_who, agentUserId) => {
  await mount(agentUserId);
  for (const testId of ['agent-details-bio', 'session-details-instructions', 'session-details-groups', 'session-details-auto-reply']) {
    expect(page.getByTestId(testId).query()).toBeNull();
  }
  await page.getByTestId('session-details-more').click();
  expect(page.getByTestId('session-details-pause').query()).toBeNull();
  expect(page.getByTestId('session-details-copy-agent-id').query()).toBeNull();
});
