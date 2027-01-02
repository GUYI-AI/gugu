import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import type { Device } from '@gugu/core/shared/types/chat';
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { ScreenBlockContext } from '@renderer/app/screen-block-context';
import { DevicesContext, type DevicesContextValue } from '@/store/devicesContext';
import { retainDeviceSessions, updateDeviceSessions } from '@renderer/lib/remote-sessions/session-directory';
import { publishRendererSession } from '@/lib/sessionPublication';
import { clearOwnedAgentResources, ownedAgentResourceHost } from '@/lib/ownedAgentResources';
import { i18n } from '@/i18n';
import '@/i18n/registerMessagingCatalog';
import type { TabContentProps } from '@renderer/features/tabs/core/tab-provider';
import '@renderer/index.css';
import '@/styles/tokens.css';

// An agent's details carry its one folder (`agentFolderChat`) as a group's details do: 「设备与文件夹」, the folders mounted
// on the group it was born in, else on its private chat; removing one takes it off that chat.
vi.mock('@renderer/features/sessions/session-view-context', async () => ({
  SessionViewContext: (await import('react')).createContext(null),
  useSessionViewContext: () => ({ projectId: 'p1', sessionId: 's1' }),
  useWorkspaceViewModel: () => ({ paneLayout: { openBeside: () => undefined } }),
}));
const local = vi.hoisted(() => ({ created: false, chat: false }));
vi.mock('@renderer/features/sessions/stores/session-registry', () => {
  const store = { data: {
    get startupOrigin() { return local.created ? 'session-page' : undefined; },
    get bornInChatId() { return local.created ? null : undefined; },
    title: '小菜', providerId: 'codex', createdAt: 0, isPinned: false, isPinnedToSidebar: false } };
  return { sessionRegistry: { get: () => ({ sessions: new Map([['s1', store]]) }), allSessions: () => new Map([['s1', store]]) } };
});
vi.mock('@renderer/features/sessions/view/session-actions', () => ({ useSessionTabCommands: () => [] }));
vi.mock('@renderer/features/sessions/stores/session-agent-bindings', () => ({ sessionAgentBindings: { bindingFor: () => local.chat ? { agentUserId: 'agent-1' } : undefined } }));
vi.mock('@renderer/features/live-window/LiveWindowDetailsCard', () => ({ LiveWindowDetailsCard: () => null }));
vi.mock('@/lib/chatSummariesBridge', async (original) => ({ ...(await original<object>()), agentChatOf: () => local.chat ? { chatId: 'dm-1', summary: { notificationLevel: 'all' } } : null, useChatSummaries: () => undefined }));
vi.mock('@/hooks/useShownAgentName', () => ({ useShownAgentName: ({ name }: { name: string }) => name }));
vi.mock('@/lib/avatarIdentity', async (original) => ({ ...(await original<object>()), useAvatarIdentity: () => null }));
const files = vi.hoisted(() => ({ open: vi.fn(() => 'files-tab'), show: vi.fn(async () => {}) }));
vi.mock('@/lib/ownedAgentResources', async original => ({ ...await original<object>(), ownedAgentResourceTabs: () => files }));
vi.mock('@renderer/features/sessions/open-chat-resource', () => ({ openChatResource: files.show }));
const mounts = vi.hoisted(() => ({ byChat: new Map<string, string[]>(), unmount: vi.fn(async () => undefined) }));
vi.mock('@/lib/groups/groupMounts', async (original) => ({
  ...(await original<object>()),
  useGroupMounts: (chatId: string | null) => chatId
    ? { state: 'value', value: (mounts.byChat.get(chatId) ?? []).map((path, i) => ({ chatId, deviceId: 'box', path, createdAt: `2026-12-04T00:00:0${i}Z` })), error: null }
    : { state: 'unknown' },
  unmountFolder: mounts.unmount,
}));

const { TabContent } = await import('@renderer/features/sessions/session-details-tab-view');

const BOX = { device_id: 'box', label: '工作站', hostname: 'box', platform: 'linux', status: 'online', is_online: true, last_seen_at: '2026-12-04T00:00:00Z', capabilities: { terminals: [], runtimes: [] } } as unknown as Device;
const devices = { devices: [BOX], loading: false, error: null } as unknown as DevicesContextValue;
const props = { host: { resolvedTabs: [{ kind: 'session-details', isActive: true, resource: { state: { sessionId: 's1' } } }] } } as unknown as TabContentProps;
const row = (facts: Partial<SessionpageSessionSummary>) => ({ conversationId: 's1', supported: true, runtime: 'acp', ...facts }) as SessionpageSessionSummary;

let harness: ReturnType<typeof createReactHarness> | undefined;
// A desktop's width (the task page is the desktop's).
beforeEach(async () => { await page.viewport(900, 700); await i18n.changeLanguage('zh-CN'); mounts.byChat.clear(); mounts.unmount.mockClear(); });
afterEach(() => { local.created = local.chat = false; harness?.cleanup(); harness = undefined; retainDeviceSessions([]); });

async function mount(session: SessionpageSessionSummary, value = devices) {
  updateDeviceSessions('desktop', { cached: false, loading: false, error: null, sessions: [session] });
  harness = createReactHarness();
  harness.container.classList.add('emlight', 'gugu-skin');
  await harness.render(
    <DevicesContext.Provider value={value}>
      <ScreenBlockContext.Provider value={{ blockId: null, focused: true, multi: false }}>
        <TabContent {...props} />
      </ScreenBlockContext.Provider>
    </DevicesContext.Provider>
  );
}

it('keeps an offline folder visible with no open action', async () => {
  mounts.byChat.set('group-1', ['/srv/work/repo']);
  await mount(row({ bornInChatId: 'group-1' }), { ...devices, devices: [{ ...BOX, is_online: false, status: 'offline' }] });
  await page.getByTestId('session-details-devices-folders').click();
  await page.getByTestId('agent-folder-toggle').click();
  await expect.element(page.getByTestId('group-folder-row')).toHaveTextContent('repo');
  expect(page.getByTestId('group-folder-open').elements()).toHaveLength(0);
});

it('opens its group mount beside the agent, even when the device is remote', async () => {
  publishRendererSession('SIGNED_IN', { user: { id: 'me' } } as never);
  try {
    mounts.byChat.set('group-1', ['/srv/work/repo']);
    await mount(row({ bornInChatId: 'group-1', chatId: 'dm-1' }));
    await page.getByTestId('session-details-devices-folders').click();
    await page.getByTestId('agent-folder-toggle').click();
    await page.getByTestId('group-folder-open').click();
    expect(ownedAgentResourceHost('me', 'group-1')).toMatchObject({ projectId: 'p1', sessionId: 's1' });
    expect(files.open).toHaveBeenCalledExactlyOnceWith('group-1', expect.objectContaining({ kind: 'workspace.main' }), {
      viewState: expect.objectContaining({ root: 'workspace', workspace: 'folder:box//srv/work/repo' }),
    });
    expect(files.show).toHaveBeenCalledExactlyOnceWith({ projectId: 'p1', sessionId: 's1', chatId: 'group-1', sourceTabId: 'files-tab' });
  } finally {
    clearOwnedAgentResources('me');
    publishRendererSession('SIGNED_OUT', null);
  }
});

it('an agent born in a group: the row and its page are the group\'s folders, ❌ its private chat\'s', async () => {
  mounts.byChat.set('group-1', ['/srv/work/repo']);
  mounts.byChat.set('dm-1', ['/srv/private/notes', '/srv/private/drafts']);
  await mount(row({ bornInChatId: 'group-1', chatId: 'dm-1' }));
  await expect.element(page.getByTestId('session-details-devices-folders')).toHaveTextContent('设备与文件夹');
  await expect.element(page.getByTestId('session-details-devices-folders')).toHaveTextContent('1 台设备，1 个文件夹');

  await page.getByTestId('session-details-devices-folders').click();
  await page.getByTestId('agent-folder-toggle').click();
  await expect.element(page.getByTestId('group-folder-row')).toHaveTextContent('repo');
  expect(page.getByTestId('group-folder-row').elements()).toHaveLength(1);
  await page.getByTestId('group-folder-more').click();
  await page.getByRole('menuitem').click();
  expect(mounts.unmount).toHaveBeenCalledExactlyOnceWith({ chatId: 'group-1', deviceId: 'box', path: '/srv/work/repo' });

  await page.getByRole('button', { name: '返回' }).click();
  await expect.element(page.getByTestId('session-details-devices-folders')).toBeVisible();
});

// owner 12-04: on its private chat the row names the agent's folders (no 「未添加」 state); with none it asks for one.
it('an agent born in no chat: its private chat\'s folders, named', async () => {
  mounts.byChat.set('dm-1', ['/srv/private/notes']);
  await mount(row({ bornInChatId: null, chatId: 'dm-1' }));
  // Exactly the name: one folder is not 「notes 等 1 个」 (Chinese has no singular plural form).
  await expect.element(page.getByTestId('session-details-devices-folders')).toHaveTextContent(/^设备与文件夹notes$/);
  await page.getByTestId('session-details-devices-folders').click();
  await page.getByTestId('agent-folder-toggle').click();
  await expect.element(page.getByTestId('group-folder-row')).toHaveTextContent('notes');
});

it('an agent born in no chat with several folders: the first, and how many', async () => {
  mounts.byChat.set('dm-1', ['/srv/private/notes', '/srv/private/drafts']);
  await mount(row({ bornInChatId: null, chatId: 'dm-1' }));
  await expect.element(page.getByTestId('session-details-devices-folders')).toHaveTextContent(/^设备与文件夹notes 等 2 个$/);
});

it('an agent born in no chat before folders were required: 「未添加文件夹」, as a group\'s row says it (design 12-03)', async () => {
  await mount(row({ bornInChatId: null, chatId: 'dm-1' }));
  await expect.element(page.getByTestId('session-details-devices-folders')).toHaveTextContent(/^设备与文件夹未添加文件夹$/);
});

it('a side session: its parent\'s birth group', async () => {
  mounts.byChat.set('group-1', ['/srv/work/repo']);
  updateDeviceSessions('laptop', { cached: false, loading: false, error: null, sessions: [{ conversationId: 'root', supported: true, runtime: 'acp', bornInChatId: 'group-1' } as SessionpageSessionSummary] });
  await mount(row({ parentConversationId: 'root', chatId: 'dm-1' }));
  await page.getByTestId('session-details-devices-folders').click();
  await page.getByTestId('agent-folder-toggle').click();
  await expect.element(page.getByTestId('group-folder-row')).toHaveTextContent('repo');
});

it('an agent with no folder chat yet (no birth group, no private chat): no row', async () => {
  await mount(row({}));
  await expect.element(page.getByTestId('session-details')).toBeVisible();
  expect(page.getByTestId('session-details-devices-folders').elements()).toHaveLength(0);
});

it('shows the new standalone agent folder from the chat list before the directory has its chat id', async () => {
  local.created = local.chat = true;
  mounts.byChat.set('dm-1', ['/srv/private/notes']);
  await mount(row({}));
  await expect.element(page.getByTestId('session-details-devices-folders')).toHaveTextContent('notes');
  await page.getByTestId('session-details-devices-folders').click();
  await page.getByTestId('agent-folder-toggle').click();
  await expect.element(page.getByTestId('group-folder-row')).toHaveTextContent('notes');
});

it('reserves the folder row during creation and opens the correct group when it arrives', async () => {
  local.created = true;
  await mount(row({}));
  const entry = page.getByTestId('session-details-devices-folders');
  await expect.element(entry).toHaveAttribute('aria-disabled', 'true');
  mounts.byChat.set('group-1', ['/srv/work/repo']);
  updateDeviceSessions('desktop', { cached: false, loading: false, error: null, sessions: [row({ bornInChatId: 'group-1' })] });
  await expect.element(entry).toHaveTextContent('1 台设备，1 个文件夹');
  await entry.click();
  await page.getByTestId('agent-folder-toggle').click();
  await expect.element(page.getByTestId('group-folder-row')).toHaveTextContent('repo');
});

it('opens the selected phone mount in Files with its own device and full path', async () => {
  await page.viewport(390, 844);
  const { AgentFolderList } = await import('@renderer/features/sessions/agent-folders-details');
  const onOpen = vi.fn(async () => {});
  mounts.byChat.set('group-1', ['/srv/a/repo', '/srv/b/docs']);
  harness = createReactHarness();
  await harness.render(
    <DevicesContext.Provider value={devices}>
      <AgentFolderList mobile chatId="group-1" onBack={() => {}} onOpen={onOpen} />
    </DevicesContext.Provider>
  );
  const toggle = page.getByTestId('agent-folder-toggle');
  const entries = page.getByTestId('group-folder-open');
  await expect.element(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(entries.elements()).toHaveLength(0);
  await expect.element(page.getByTestId('group-folder-add')).toHaveAccessibleName('添加文件夹');
  expect(page.getByTestId('group-folders').element().textContent).not.toContain('我的');
  await toggle.click();
  expect(entries.elements()).toHaveLength(2);
  await toggle.click();
  expect(entries.elements()).toHaveLength(0);
  await toggle.click();
  await entries.filter({ hasText: 'docs' }).click();
  expect(onOpen).toHaveBeenCalledExactlyOnceWith('group-1', expect.objectContaining({
    root: 'workspace', workspace: 'folder:box//srv/b/docs', folder: null,
  }));
  await entries.filter({ hasText: 'repo' }).click();
  expect(onOpen).toHaveBeenLastCalledWith('group-1', expect.objectContaining({ workspace: 'folder:box//srv/a/repo' }));
});
