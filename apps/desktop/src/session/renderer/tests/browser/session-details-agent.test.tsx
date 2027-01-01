import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { ScreenBlockContext } from '@renderer/app/screen-block-context';
import { i18n } from '@/i18n';
import '@/i18n/registerMessagingCatalog';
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
vi.mock('@renderer/features/sessions/session-view-context', async () => ({
  SessionViewContext: (await import('react')).createContext(null),
  useSessionViewContext: () => ({ projectId: 'p1' }),
  useWorkspaceViewModel: () => ({ paneLayout: { openBeside: () => undefined } }),
}));
const loaded = vi.hoisted(() => ({ session: true, children: [] as string[] }));
const open = vi.hoisted(() => vi.fn());
vi.mock('@renderer/features/sessions/open-session-in-session', () => ({ openSessionInSessionWhenReady: open }));
vi.mock('@renderer/features/sessions/stores/session-registry', () => {
  const store = { data: { title: '小菜', providerId: 'codex', createdAt: 0, isPinned: false, isPinnedToSidebar: false } };
  return { sessionRegistry: { get: (id: string) => (loaded.session ? { sessions: new Map([[id, store]]) } : undefined), allSessions: () => new Map() } };
});
vi.mock('@renderer/lib/stores/app-state', async (original) => {
  const { buildSessionTree } = await import('@renderer/features/sessions/session-tree');
  return { ...(await original<object>()), sidebarStore: { get placement() {
    const roots = buildSessionTree([
      { id: 's1', title: '小菜', projectId: 'p1' },
      ...loaded.children.map((title, i) => ({ id: 'child-' + i, title, projectId: 'p' + i, parentSessionId: 's1' })),
      { id: 'nested', title: '记录', projectId: 'p2', parentSessionId: 'child-0' },
      { id: 'other', title: '无关', projectId: 'p3' },
    ]);
    const all = [...roots];
    for (const node of all) all.push(...node.children);
    return { nodeById: new Map(all.map(node => [node.item.id, node])) };
  } } };
});
vi.mock('@renderer/features/sessions/view/session-actions', () => ({ useSessionTabCommands: () => [] }));
vi.mock('@renderer/features/sessions/stores/session-agent-bindings', () => ({ sessionAgentBindings: { bindingFor: () => binding } }));
vi.mock('@renderer/features/live-window/LiveWindowDetailsCard', () => ({ LiveWindowDetailsCard: () => null }));
vi.mock('@/lib/chatSummariesBridge', async (original) => ({ ...(await original<object>()), agentChatOf: () => null, setChatRowNotificationLevel: async () => undefined, useChatSummaries: () => undefined }));
vi.mock('@/lib/avatarIdentity', async (original) => ({ ...(await original<object>()), useAvatarIdentity: () => null }));
vi.mock('@/store/chatContext', async (original) => ({ ...(await original<object>()), useChatStoreReader: () => () => ({ identitiesById: Object.fromEntries(contacts.map((contact) => [contact.id, contact])) }) }));
vi.mock('@/lib/retiredAssistant', async (original) => ({ ...(await original<object>()), useRetiredAssistant: () => ({ state: 'value', value: { agentId: 'assistant' } }) }));

const { appState } = await import('@renderer/lib/stores/app-state');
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
  name: '小菜', bio: '看测试的', avatar: null, paused: false, groups: 0,
  setPaused: vi.fn(), saveBio: vi.fn(async () => true), changePicture: vi.fn(async () => {}), rename: vi.fn(async () => {}),
  archive: vi.fn(async () => true),
};

let harness: ReturnType<typeof createReactHarness> | undefined;
afterEach(() => {
  harness?.cleanup(); harness = undefined; loaded.session = true; loaded.children = []; open.mockClear(); machine.away = null; ask.mockClear();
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
  await expect.element(page.getByTestId('session-details')).toBeVisible();
}

it('shows the creation avatar picker before saving a picture in details', async () => {
  vi.mocked(model.changePicture).mockClear();
  await mount('mine');
  await page.getByTestId('agent-details-avatar').click();
  const picker = page.getByTestId('agent-details-avatar-picker');
  await expect.element(picker).toBeVisible();
  const choices = () => picker.element().querySelectorAll<HTMLButtonElement>('button[aria-pressed]');
  expect(choices()).toHaveLength(16);
  expect(model.changePicture).not.toHaveBeenCalled();
  await page.elementLocator(choices()[0]!).click();
  await expect.poll(() => vi.mocked(model.changePicture).mock.calls.length).toBe(1);
  expect(vi.mocked(model.changePicture).mock.calls[0]![0].type).toBe('image/webp');
  await expect.element(picker).not.toBeInTheDocument();
});

it('draws what changes my agent, and hands 指令 to the shell to draw', async () => {
  await mount('mine');
  await expect.element(page.getByTestId('agent-details-bio')).toHaveTextContent('看测试的');
  const name = page.getByTestId('session-details-name').element().getBoundingClientRect();
  const local = page.getByTestId('session-details-local').element().getBoundingClientRect();
  expect(local.left).toBeGreaterThanOrEqual(name.right);
  expect(local.top + local.height / 2).toBeCloseTo(name.top + name.height / 2, 0);
  expect(page.getByTestId('agent-details-bio').element().getBoundingClientRect().top).toBeGreaterThanOrEqual(local.bottom);
  await expect.element(page.getByTestId('session-details-groups')).toHaveTextContent('暂无');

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
  await expect.element(page.getByTestId('session-details-instructions')).toBeVisible();
  expect(page.getByTestId('session-details-search').query()).toBeNull();
});

it.each([['someone else\'s agent', 'theirs'], ['the retired personal assistant', 'assistant']])('changes nothing of %s', async (_who, agentUserId) => {
  await mount(agentUserId);
  for (const testId of ['agent-details-bio', 'session-details-instructions', 'session-details-groups']) {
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

it('shows the whole family in the contacts outline and wraps long names', async () => {
  loaded.children = ['启动与登录', '进群补拉与桌面、手机端长聊天对照，第一轮与第二轮', 'Mac 拖装和签名更新', 'LongUnbrokenName'.repeat(4)];
  await mount('mine');
  const row = page.getByTestId('session-details-children');
  await expect.element(row).toHaveTextContent('6');
  await row.click();
  const list = page.getByTestId('session-details-child-list');
  await expect.element(list).toBeVisible();
  expect(page.getByRole('menu').query()).toBeNull();
  expect(page.getByTestId('session-details-search').query()).toBeNull();
  await expect.element(page.getByTestId('agent-family')).toBeVisible();
  expect(list.element().querySelector('[aria-current="true"]')?.getAttribute('data-session-id')).toBe('s1');
  expect(list.element().querySelector('input')).toBeNull();
  const box = list.element() as HTMLElement;
  box.style.width = '300px';
  const titles = box.querySelectorAll<HTMLElement>('[data-agent-name]');
  expect(Array.from(titles, title => title.textContent)).toEqual(['小菜', loaded.children[0], '记录', ...loaded.children.slice(1)]);
  expect(titles[2]!.getBoundingClientRect().left).toBeGreaterThan(titles[1]!.getBoundingClientRect().left);
  expect(titles[5]!.clientHeight).toBeGreaterThan(titles[0]!.clientHeight);
  for (const title of titles) {
    expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth + 1);
  }
  await page.getByRole('button', { name: '返回' }).click();
  await expect.element(row).toBeVisible();
});

it('shows ancestors and siblings when opened from a leaf', async () => {
  loaded.children = ['东区', '西区'];
  const tab = { host: { resolvedTabs: [{ kind: 'session-details', isActive: true, resource: { state: { sessionId: 'nested' } } }] } } as unknown as TabContentProps;
  await mount('mine', tab);
  await page.getByTestId('session-details-children').click();
  const family = page.getByTestId('agent-family');
  await expect.element(family).toHaveTextContent('西区');
  expect(family.element().querySelector('[aria-current="true"]')?.getAttribute('data-session-id')).toBe('nested');
  const navigate = vi.spyOn(appState.navigation, 'navigate').mockImplementation(() => undefined);
  try {
    await page.getByRole('button', { name: /东区/ }).click();
    expect(open).toHaveBeenCalledWith({ projectId: 'p0', sessionId: 'child-0' });
  } finally { navigate.mockRestore(); }
});

it('searches an expanded family and opens the chosen child in its own project by keyboard', async () => {
  loaded.children = Array.from({ length: 11 }, (_, i) => 'Team agent ' + i);
  await mount('mine');
  const navigate = vi.spyOn(appState.navigation, 'navigate').mockImplementation(() => undefined);
  try {
    await page.getByTestId('session-details-children').click();
    const input = page.getByTestId('session-details-child-list').getByRole('searchbox');
    await input.fill('no match');
    await expect.element(page.getByRole('status')).toBeVisible();
    await input.fill('  TEAM AGENT 10  ');
    expect(page.getByTestId('session-details-child').elements()).toHaveLength(13);
    const child = page.getByRole('button', { name: /Team agent 10/ });
    expect(page.getByRole('button', { name: /Team agent 9/ }).element().classList.contains('opacity-40')).toBe(true);
    await expect.element(child).toHaveTextContent('Team agent 10');
    (child.element() as HTMLElement).focus();
    await userEvent.keyboard('{Enter}');
    expect(navigate).toHaveBeenCalledWith('session', { projectId: 'p10', sessionId: 'child-10' });
    expect(open).toHaveBeenCalledExactlyOnceWith({ projectId: 'p10', sessionId: 'child-10' });
  } finally { navigate.mockRestore(); }
});
