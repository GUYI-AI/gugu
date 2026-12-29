/**
 * #7333 IM 会话列表在母版角色里:行仍是「头像 + 两行」的控件形态(ListRow,圆角 8,❌ 套胶囊 nav),
 * 名字 / 预览 = 紧凑界面 14/20,时间 = 标注 12/18,未读数 = 17 高的红色计数,选中 = 中性 --selected,
 * 悬停 = --hover,键盘焦点有环;「添加联系人」弹层标题 16/24。
 * 渲染的是真 ChatListPanel(共享 testHarness 的会话 store);只换掉设备、agent 在线态与加人搜索体这三处外部依赖。
 */
import { chat, createNode, createReactHarness, displayIdentity, renderWithAppProviders, unread } from '../../../../../../../tests/support/testHarness';
import { chatWindowStub } from '../../../../../../../tests/support/chatWindowStub';
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { commandRegistry } from '@renderer/lib/commands/registry';
import { i18n } from '@/i18n';
import '@/i18n/registerMessagingCatalog';
import '@/i18n/registerContactsCatalog';
import '@/i18n/registerMainCatalog';
import '@/styles/tokens.css';
import { until, untilStable } from '../../../../../../../tests/support/awaitCondition';
import { publishSidebarChatView } from '@/lib/sidebarChatsBridge';

vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }));
vi.mock('@/store/devicesContext', async (original) => ({ ...(await original<object>()), useDevicesStore: () => ({ devices: [] }) }));
vi.mock('@/hooks/useAgentDisplayStatus', async (original) => ({ ...(await original<object>()), useAgentDisplayStatuses: () => ({}) }));
vi.mock('@/components/AddFriendSearch', () => ({ AddFriendSearch: () => null }));

const { ChatListPanel } = await import('@/components/ChatListPanel');
// app-state-ref is bound when app-state loads; this import loaded app-state only through remote-hosts-store.
await import('@renderer/lib/stores/app-state');

const CAPTION = { size: 12, leading: 18 } as const;
const COMPACT = { size: 14, leading: 20 } as const;
const TITLE = { size: 16, leading: 24 } as const;
const px = (value: string) => Number.parseFloat(value) || 0;
const tier = (element: Element | null | undefined) => {
  if (!element) return null;
  const style = getComputedStyle(element);
  return { size: px(style.fontSize), leading: Math.round(px(style.lineHeight)) };
};
const token = (name: string) => {
  const probe = document.createElement('i');
  probe.style.cssText = `position:absolute;transition:none;background-color:var(${name})`;
  document.body.append(probe);
  const value = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return value;
};

const now = Date.now();
const recent = new Date(now - 5 * 60_000).toISOString();
const longAgo = new Date(now - 60 * 24 * 60 * 60_000).toISOString();
const chats = [
  chat({ id: 'dm-1', kind: 'dm', peer_user_id: 'peer-lin', name: '', avatar: null, last_message_at: recent, last_message_preview: '周六去爬山吗?', ...unread(3) }),
  chat({ id: 'grp-1', kind: 'group', name: '周末小组', avatar: null, last_message_at: recent, last_message_preview: '好的' }),
  chat({ id: 't-live', kind: 'topic', name: '去哪儿', source_chat_id: 'grp-1', last_message_at: recent, ...unread(1) }),
  chat({ id: 't-sunk', kind: 'topic', name: '上个月的事', source_chat_id: 'grp-1', last_message_at: longAgo, ...unread(0) }),
];

let harness: ReturnType<typeof createReactHarness>;
beforeAll(async () => {
  await i18n.changeLanguage('zh-CN');
});
afterEach(() => { harness?.cleanup(); publishSidebarChatView({ focusedChatId: null, groups: [] }); });

it('prepares only visible unread groups locally and starts the read on selection, before opening the phone page', async () => {
  const actions: string[] = [];
  const { conversations } = chatWindowStub();
  harness = createReactHarness();
  harness.container.style.cssText = 'position: fixed; top: 150vh; left: 10px; width: 320px; height: 320px; display: flex;';
  await renderWithAppProviders(harness, createNode(ChatListPanel, { activeTab: 'chats', mobile: true, placement: 'page', onChatSelected: vi.fn() }), {
    chat: {
      chats: [
        chat({ id: 'missing', name: 'Unread', kind: 'group', avatar: null, ...unread(1, 0) }),
        chat({ id: 'seen', name: 'Read', kind: 'group', avatar: null, ...unread(0) }),
      ],
      conversations: { ...conversations, prepareUnread: id => {
        actions.push('prepare ' + id);
        return () => { actions.push('start ' + id); };
      } },
      openUnreadChat: async id => { actions.push('open ' + id); },
    },
  });
  const target = () => harness.container.querySelector<HTMLElement>('[data-chat-row="missing"]');
  await until('unread group mounted outside the viewport', () => !!target() && target()!.getBoundingClientRect().top > innerHeight);
  await untilStable('offscreen rows stayed idle', () => actions.length);
  expect(actions).toEqual([]);
  harness.container.style.top = '10px';
  await until('unread group entered the viewport', () => actions.length > 0);
  expect(actions).toEqual(['prepare missing']);
  await userEvent.click(target()!);
  expect(actions).toEqual(['prepare missing', 'start missing', 'open missing']);
});

async function renderList(activeChatId = 'grp-1', onChatSelected = vi.fn(), mobile = false, peerAvatar: string | null = null, placement: 'page' | 'sidebar' = 'page') {
  harness = createReactHarness();
  harness.container.style.cssText = 'width: 320px; height: 640px; display: flex;';
  await renderWithAppProviders(
    harness,
    createNode(ChatListPanel, { activeTab: 'chats', mobile, placement, onChatSelected }),
    { chat: { chats, activeChatId, identitiesById: { 'peer-lin': displayIdentity('peer-lin', { display_name: '林知夏', avatar: peerAvatar }) } } },
  );
  await until('the chat rows rendered', () => harness.container.querySelector('[data-chat-row="dm-1"]') !== null);
  return harness.container;
}

describe('a failed list read with nothing to show', () => {
  it('says the read failed and retries through the list refresh instead of claiming there are no conversations', async () => {
    const refreshChats = vi.fn(async () => undefined);
    harness = createReactHarness();
    harness.container.style.cssText = 'width: 320px; height: 640px; display: flex;';
    await renderWithAppProviders(harness, createNode(ChatListPanel, { activeTab: 'chats', mobile: false, placement: 'page', onChatSelected: vi.fn() }),
      { chat: { chats: [], activeChatId: null, identitiesById: {}, chatsLoadFailed: true, refreshChats } });
    await until('the failure rendered', () => harness.container.textContent?.includes('加载失败') === true);
    expect(harness.container.textContent).not.toContain(i18n.t('chatList.empty', { ns: 'messaging' }));
    await userEvent.click(page.getByRole('button', { name: '重试' }));
    expect(refreshChats).toHaveBeenCalledTimes(1);
  });
});

describe('the IM chat list in the master\'s roles (#7333)', () => {
  it("walks from the highlighted source group when a topic is open", async () => {
    const setActiveChatId = vi.fn();
    const before = chat({ id: 'newer', kind: 'group', name: 'Newer', last_message_at: new Date(now).toISOString() });
    const after = chat({ id: 'older', kind: 'group', name: 'Older', last_message_at: longAgo });
    harness = createReactHarness();
    await renderWithAppProviders(harness, createNode(ChatListPanel, { activeTab: 'chats', placement: 'page' }), {
      chat: { activeChatId: 't-live', setActiveChatId, chats: [before, chats[1]!, chats[2]!, after] },
    });
    const rows = harness.container.querySelectorAll('[data-chat-row]');
    expect([...rows].map(row => row.getAttribute('data-chat-row'))).toEqual(['newer', 'grp-1', 'older']);
    expect(rows[1]?.getAttribute('aria-selected')).toBe('true');
    expect(commandRegistry.dispatch('session.next')).toBe(true);
    expect(setActiveChatId).toHaveBeenLastCalledWith('older');
    expect(commandRegistry.dispatch('session.previous')).toBe(true);
    expect(setActiveChatId).toHaveBeenLastCalledWith('newer');
  });

  it('leaves the keyboard with the conversation a walk key opens, even when its composer takes it at once', async () => {
    const composer = document.createElement('input');
    document.body.append(composer);
    onTestFinished(() => composer.remove());
    harness = createReactHarness();
    await renderWithAppProviders(harness, createNode(ChatListPanel, { activeTab: 'chats', placement: 'page' }), {
      chat: { activeChatId: 'dm-1', setActiveChatId: () => composer.focus(), chats: chats.slice(0, 2) },
    });
    harness.container.querySelector<HTMLElement>('[data-chat-row="dm-1"]')!.focus();
    expect(commandRegistry.dispatch('chat.select2')).toBe(true);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    expect(document.activeElement).toBe(composer);
  });

  it('frames the rows of a group on the screen together in the sidebar', async () => {
    await page.viewport(1000, 800);
    publishSidebarChatView({ focusedChatId: 'grp-1', groups: [
      { members: ['chat:grp-1', 'chat:dm-1'], onScreen: true },
    ] });
    const root = await renderList('grp-1', vi.fn(), false, null, 'sidebar');
    // dm-1 sorts first; the group moves there while retaining its on-screen member order. Topics are not rows of this list.
    expect([...root.querySelectorAll('[data-chat-row]')].map((row) => row.getAttribute('data-chat-row'))).toEqual(['grp-1', 'dm-1']);
    expect(root.querySelector('[data-chat-row="grp-1"]')?.closest('[data-join]')?.getAttribute('data-join')).toBe('first');
    expect(root.querySelector('[data-chat-row="dm-1"]')?.getAttribute('data-join')).toBe('last');
    expect(root.querySelector('[data-chat-row="dm-1"]')?.hasAttribute('data-join-on')).toBe(true);
  });

  // A row of the list is a place to open, ❌ dragged beside to split (the inner column's rows still are).
  it.each([false, true])('chat and topic rows are not draggable (mobile: %s)', async (mobile) => {
    const root = await renderList('grp-1', vi.fn(), mobile);
    for (const row of root.querySelectorAll<HTMLElement>('[data-chat-row]')) expect(row.draggable).toBe(false);
  });

  it('mobile rows navigate without topic sub-rows, and include topic unread in the group', async () => {
    const onChatSelected = vi.fn();
    const root = await renderList('grp-1', onChatSelected, true);
    const source = () => root.querySelector<HTMLElement>('[data-chat-row="grp-1"]')!;
    const title = () => source().querySelector<HTMLElement>('.gg-list-row-title')!;

    await userEvent.click(title());
    expect(source().hasAttribute('aria-expanded')).toBe(false);
    expect(source().querySelector('button[aria-expanded]')).toBeNull();
    expect(root.querySelector('[data-topic-subrow]')).toBeNull();
    expect(source().querySelector('.gg-avatar-unread-mark[data-tone="danger"]')?.textContent).toBe('1');
    expect(onChatSelected).toHaveBeenCalledOnce();

    await userEvent.click(title());
    expect(root.querySelector('[data-topic-subrow]')).toBeNull();
    expect(onChatSelected).toHaveBeenCalledTimes(2);
  });

  it('a row is avatar + two lines: name and preview 14/20, time 12/18, the unread count a 17px red chip on the avatar top-right; corners 8, not a capsule', async () => {
    const root = await renderList();
    const row = root.querySelector<HTMLElement>('[data-chat-row="dm-1"]')!;
    expect(tier(row.querySelector('.gg-list-row-title'))).toEqual(COMPACT);
    expect(getComputedStyle(row.querySelector('.gg-list-row-title')!).fontWeight, 'an unread row\'s name is not emphasised').toBe('600');
    expect(tier(row.querySelector('.gg-list-row-subtitle'))).toEqual(COMPACT);
    expect(tier(row.querySelector('.gg-list-row-meta'))).toEqual(CAPTION);
    const count = row.querySelector<HTMLElement>('.gg-list-row-leading .gg-avatar-unread-mark[data-tone="danger"]')!;
    expect(count.textContent).toBe('3');
    const avatar = row.querySelector<HTMLElement>('.gg-avatar-unread')!.getBoundingClientRect();
    const badge = count.getBoundingClientRect();
    expect(Math.round(badge.height)).toBe(17);
    expect(badge.right - avatar.right).toBeCloseTo(avatar.width * 0.0275, 1);
    expect(avatar.top - badge.top).toBeCloseTo(avatar.height * 0.04, 1);
    expect(getComputedStyle(count).backgroundColor).toBe(token('--desktop-call'));
    expect(getComputedStyle(row).borderRadius, 'the row became a capsule').toBe('8px');
    expect(row.querySelector('.gg-list-row-leading img, .gg-list-row-leading svg, .gg-list-row-leading [class*="avatar"]'), 'the row lost its avatar').not.toBeNull();
    const lines = row.querySelectorAll('.gg-list-row-line');
    expect(lines.length, 'the row is not two lines').toBe(2);
  });

  it('selected is the neutral --selected; hover lays --hover; the keyboard ring shows on focus', async () => {
    const root = await renderList();
    const selected = root.querySelector<HTMLElement>('[data-chat-row="grp-1"]')!;
    await untilStable('the selected row settles', () => getComputedStyle(selected).backgroundColor);
    expect(getComputedStyle(selected).backgroundColor).toBe(token('--selected'));
    const row = root.querySelector<HTMLElement>('[data-chat-row="dm-1"]')!;
    await userEvent.hover(row);
    await untilStable('the hovered row settles', () => getComputedStyle(row).backgroundColor);
    expect(getComputedStyle(row).backgroundColor).toBe(token('--hover'));
    await userEvent.unhover(row);
    row.focus();
    await userEvent.keyboard('{ArrowDown}');
    const focused = document.activeElement as HTMLElement;
    expect(focused.matches(':focus-visible'), 'the arrow-key focus is not :focus-visible').toBe(true);
    expect(getComputedStyle(focused).outlineStyle).toBe('solid');
  });

  it('the add-contact sheet\'s title is 16/24', async () => {
    const root = await renderList();
    await userEvent.click(root.querySelector<HTMLElement>('[aria-label="' + i18n.t('chatList.create', { ns: 'messaging' }) + '"]')!);
    await until('the plus menu opens', () => document.querySelector('[data-testid="plus-menu-add-friend"]') !== null);
    await userEvent.click(document.querySelector<HTMLElement>('[data-testid="plus-menu-add-friend"]')!);
    const label = i18n.t('chatList.addContact', { ns: 'messaging' });
    await until('the add-contact sheet opens', () => [...document.querySelectorAll('span')].some((s) => s.textContent === label && s.style.flex));
    const title = [...document.querySelectorAll<HTMLElement>('span')].find((s) => s.textContent === label && s.style.flex)!;
    expect(tier(title)).toEqual(TITLE);
  });
});
