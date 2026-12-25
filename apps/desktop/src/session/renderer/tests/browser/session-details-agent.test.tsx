import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { ScreenBlockContext } from '@renderer/app/screen-block-context';
import { i18n } from '@/i18n';
import { agentDetailsBridge, type AgentDetails } from '@/lib/agentDetailsBridge';
import { installShellSlots, readShellSlots, type AgentPageSlotElement } from '@/lib/shellSlots';
import type { ContactUser } from '@gugu/core/shared/types/contacts';
import type { TabContentProps } from '@renderer/features/tabs/core/tab-provider';
import '@renderer/index.css';
import '@/styles/tokens.css';

// The details of an agent's conversation: what changes the agent is drawn for an agent of mine only (the shell's own
// rule, useOwnedAgentConversationEntry → isOwnedAgent), never for someone else's or the retired personal assistant.
// What it shows and changes comes from the shell over lib/agentDetailsBridge; here the model is published by hand.
const binding = vi.hoisted(() => ({ agentUserId: 'mine' }));
const leave = vi.hoisted(() => vi.fn((_sessionId: string) => {}));
vi.mock('@renderer/features/sessions/leave-session-view', () => ({ leaveSessionView: leave }));
const machine = vi.hoisted(() => ({ away: null as string | null }));
const ask = vi.hoisted(() => vi.fn((_name: string, _props: { onSuccess: () => void; onClose: () => void }) => {}));
vi.mock('@renderer/features/sessions/machine-unavailable-label', async (original) => ({ ...(await original<object>()), machineUnavailableLabel: () => machine.away }));
vi.mock('@renderer/lib/modal/modal-provider', async (original) => ({ ...(await original<object>()), showModal: ask }));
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
const { sessionDetailsTabProvider, SessionDetailsResource } = await import('@renderer/features/sessions/session-details-tab');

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
  setPaused: vi.fn(), saveBio: vi.fn(async () => true), changePicture: vi.fn(async () => {}), rename: vi.fn(async () => {}),
  setAutoReply: vi.fn(), archive: vi.fn(async () => true),
};

let harness: ReturnType<typeof createReactHarness> | undefined;
afterEach(() => {
  harness?.cleanup(); harness = undefined; loaded.session = true; machine.away = null; ask.mockClear();
  agentDetailsBridge().publish('mine', undefined);
});

const props = { host: { resolvedTabs: [{ kind: 'session-details', isActive: true, resource: { state: { sessionId: 's1' } } }] } } as unknown as TabContentProps;

installShellSlots();

async function mount(agentUserId: string, tab = props) {
  binding.agentUserId = agentUserId;
  agentDetailsBridge().publish('mine', model);
  await i18n.changeLanguage('zh-CN');
  harness = createReactHarness();
  harness.container.classList.add('emlight', 'gugu-skin');
  await harness.render(
    <ScreenBlockContext.Provider value={{ blockId: null, focused: true, multi: false }}>
      <Shell />
      <TabContent {...tab} />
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
  const slot = readShellSlots()!.getSlots().get('agent-page:instructions:mine') as AgentPageSlotElement;
  expect(slot.dataset.testid).toBe('session-details-page-instructions');
  slot.agentPage!.onBack();
  await expect.element(page.getByTestId('session-details-instructions')).toBeVisible();
  expect([...readShellSlots()!.getSlots().keys()]).toEqual([]);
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

it('the tab asks before it closes over 指令 that could not be saved, and stays mounted behind other tabs', async () => {
  const resource = new SessionDetailsResource({ sessionId: 's1' });
  await mount('mine', { host: { resolvedTabs: [{ kind: 'session-details', isActive: true, resource }] } } as unknown as TabContentProps);
  const close = () => sessionDetailsTabProvider.onBeforeClose!({} as never, resource, {} as never, { alone: true });
  expect(close()).toBe(true);
  await page.getByTestId('session-details-instructions').click();
  await expect.element(page.getByTestId('session-details-page-instructions')).toBeInTheDocument();
  const { nav } = (readShellSlots()!.getSlots().get('agent-page:instructions:mine') as AgentPageSlotElement).agentPage!;
  nav.editors.own = { pending: () => true, settle: async () => false };
  expect(resource.holdsUnsaved).toBe(true);

  const kept = close();
  await expect.poll(() => ask.mock.calls.length).toBe(1);
  ask.mock.lastCall![1].onClose();
  expect(await kept).toBe(false);

  const dropped = close();
  await expect.poll(() => ask.mock.calls.length).toBe(2);
  ask.mock.lastCall![1].onSuccess();
  expect(await dropped).toBe(true);
});

it('a bio that could not be saved stays in its box to be sent again', async () => {
  vi.mocked(model.saveBio).mockClear().mockResolvedValueOnce(false);
  await mount('mine');
  await page.getByTestId('agent-details-bio').click();
  await page.getByTestId('agent-details-bio-input').fill('断网时写的');
  await userEvent.keyboard('{Enter}');
  await expect.element(page.getByTestId('agent-details-bio-input')).toHaveValue('断网时写的');
  await page.getByTestId('agent-details-bio-input').click();
  await userEvent.keyboard('{Enter}');
  await expect.element(page.getByTestId('agent-details-bio')).toBeVisible();
  expect(vi.mocked(model.saveBio).mock.calls).toEqual([['断网时写的'], ['断网时写的']]);
});

it('renames my agent through the account while its machine is away', async () => {
  machine.away = '这台电脑连不上';
  await mount('mine');
  await page.getByTestId('session-details-name').click();
  await page.getByTestId('session-details-name-input').fill('大菜');
  await userEvent.keyboard('{Enter}');
  await expect.poll(() => vi.mocked(model.rename).mock.calls).toEqual([['大菜']]);
});

it('leaves the page once the agent is archived from it, and offers no page there is nothing to draw on', async () => {
  loaded.session = false;
  vi.mocked(model.archive).mockClear();
  await mount('mine');
  await page.getByTestId('session-details-more').click();
  await page.getByTestId('session-details-session:archive').click();
  await expect.poll(() => vi.mocked(leave).mock.calls).toEqual([['s1']]);
  agentDetailsBridge().publish('mine', undefined);
  await expect.poll(() => page.getByTestId('session-details-instructions').query()).toBeNull();
  expect(page.getByTestId('session-details-groups').query()).toBeNull();
});

it('archives my agent from the ⋯ while its machine is away and its session is loaded', async () => {
  machine.away = '这台电脑连不上';
  leave.mockClear();
  vi.mocked(model.archive).mockClear();
  await mount('mine');
  await page.getByTestId('session-details-more').click();
  await page.getByTestId('session-details-session:archive').click();
  await expect.poll(() => leave.mock.calls.length).toBe(1);
  expect(model.archive).toHaveBeenCalledOnce();
  expect(leave).toHaveBeenCalledWith('s1');
});
