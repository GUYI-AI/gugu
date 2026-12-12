import { act, useRef, useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import type { GroupCollabSnapshot } from '@gugu/core/shared/types/chat';
import { chat, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { AUTOMATION_TEST_IDS } from '@/lib/automationDom';
import { i18n } from '@/i18n';
import '@/i18n/registerMessagingCatalog';
import '@/i18n/registerMainCatalog';
import '@/styles/tokens.css';
import '@renderer/index.css';

vi.mock('@gugu/core/cloud/config', async (original) => ({
  ...(await original<object>()),
  getSupabaseUrl: () => 'http://supabase.test.local',
  getSupabaseAnonKey: () => 'test-anon-key',
}));
vi.mock('@/lib/chat', () => import('../../../../../../../tests/support/contactsChatServiceTestDouble'));

const { ChatHeaderActions } = await import('@/components/chat/ChatHeaderActions');
const { ChatHeaderMenu } = await import('@/components/chat/ChatHeaderMenu');
const { MenuItem } = await import('@/components/ui/Menu');
const groupId = 'toolbar-group';
const collaboration: GroupCollabSnapshot = {
  scheduler: { chat_id: groupId, paused: false, queue_count: 0, blocked_count: 0, summary: null, updated_at: '2026-11-18T00:00:00Z' },
  humans: ['one', 'two', 'three'].map((id) => ({ id, role: 'member', type: 'human', account_status: null })),
  agents: [],
  sessions: [],
};

let harness: ReturnType<typeof createReactHarness> | undefined;
afterEach(() => { harness?.cleanup(); harness = undefined; document.documentElement.removeAttribute('data-phone-root'); });

function HeaderFixture({ openMembers }: { openMembers: (page?: 'main' | 'members') => void }) {
  const [menu, setMenu] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  return <div data-chat-workspace-header="split" className="flex" style={{ width: 760 }}>
    <div data-chat-workspace-chat-header="" className="flex h-full min-w-0 items-center px-2" style={{ width: 460 }}>
      <span className="min-w-0 flex-1 truncate">周末去杭州</span>
      <ChatHeaderActions isGroupChat isRoomChat infoShown={false} showHeaderMenu={menu} moreButtonRef={more}
        room={{ snapshot: collaboration, settings: null, onReload: async () => {} }}
        onSearch={() => {}} onOpenFolder={() => {}} onOpenInfo={openMembers} onCloseInfo={() => {}}
        onToggleHeaderMenu={() => setMenu(true)} onCloseHeaderMenu={() => setMenu(false)} />
    </div>
  </div>;
}

it('keeps group actions in reach as the chat column crosses both header widths', async () => {
  await page.viewport(900, 630);
  await i18n.changeLanguage('zh-CN');
  const view = harness = createReactHarness();
  view.container.className = 'emlight gugu-skin';
  const openInfo = vi.fn();
  await renderWithAppProviders(view, <HeaderFixture openMembers={openInfo} />, {
    chat: { activeChatId: groupId, chats: [chat({ id: groupId, kind: 'group', name: '周末去杭州' })] },
  });
  const groupHeader = view.container.querySelector<HTMLElement>('[data-chat-workspace-chat-header]')!;
  const hasText = (id: string, text: string) => groupHeader.querySelector(`[data-testid="${id}"]`)?.textContent?.includes(text);
  const resize = (width: number) => act(() => { groupHeader.style.width = `${width}px`; });
  const { chatHeaderAppsButton, chatHeaderMembersButton, chatHeaderMoreButton } = AUTOMATION_TEST_IDS;

  await until('the apps label is shown above 400 px', () => hasText(chatHeaderAppsButton, '应用') === true);
  await resize(324);
  await until('fold the label and keep the icon button at the default width', () =>
    hasText(chatHeaderAppsButton, '应用') === false);
  expect(hasText(chatHeaderMembersButton, '3')).toBe(true);
  await userEvent.click(page.getByTestId(chatHeaderMoreButton));
  expect(page.getByRole('menuitem', { name: /成员列表.*3/ }).query()).toBeNull();
  await userEvent.keyboard('{Escape}');

  await resize(240);
  await until('only the ellipsis remains beside the title below 300 px', () => groupHeader.querySelectorAll('button').length === 1);
  await userEvent.click(page.getByTestId(chatHeaderMoreButton));
  await expect.element(page.getByRole('menuitem', { name: '应用' })).toBeVisible();
  await expect.element(page.getByRole('menuitem', { name: /搜索聊天记录/ })).toBeVisible();
  await userEvent.click(page.getByRole('menuitem', { name: /成员列表.*3/ }));
  expect(openInfo).toHaveBeenCalledWith('members');

  await resize(456);
  await until('wide actions return when the divider moves back', () => hasText(chatHeaderAppsButton, '应用') === true);
});

it('on a phone a menu takes its rows\' width: no label is cut, and it stays on the screen', async () => {
  await page.viewport(376, 760);
  await i18n.changeLanguage('en-US');
  const view = harness = createReactHarness();
  view.container.className = 'emlight gugu-skin';
  // A phone has no hover for a cut label's tooltip (Android at a larger font cut 「Group info and …」 at the fixed 240 px).
  const long = 'Group info and every room setting';
  // The app marks <html> for a phone (@@@phone-root); the menu's layer sits outside the shell.
  document.documentElement.setAttribute('data-phone-root', '');
  await renderWithAppProviders(view, <div className="flex justify-end" style={{ width: 376 }}>
    <ChatHeaderMenu chatId={groupId} isGroupChat isRoomChat open mobile onOpenChange={() => {}} onSearch={() => {}} onOpenFolder={() => {}} onOpenInfo={() => {}}>
      <MenuItem onClick={() => {}}>{long}</MenuItem>
    </ChatHeaderMenu>
  </div>, { chat: { activeChatId: groupId, chats: [chat({ id: groupId, kind: 'group', name: '周末去杭州' })] } });
  await expect.element(page.getByRole('menuitem', { name: long })).toBeVisible();
  const menu = document.querySelector<HTMLElement>(`[data-testid="${AUTOMATION_TEST_IDS.groupHeaderMenu}"]`)!;
  const cut = [...menu.querySelectorAll<HTMLElement>('.gg-menu-item-label')].filter((label) => label.scrollWidth > label.clientWidth + 1).map((label) => label.textContent);
  expect(cut).toEqual([]);
  const box = menu.getBoundingClientRect();
  expect(box.width).toBeGreaterThan(240);
  expect(box.left).toBeGreaterThanOrEqual(0);
  expect(box.right).toBeLessThanOrEqual(376);
});

it('a desktop menu keeps its fixed 240 px', async () => {
  await page.viewport(1100, 760);
  await i18n.changeLanguage('en-US');
  const view = harness = createReactHarness();
  view.container.className = 'emlight gugu-skin';
  const long = 'Group info and every room setting';
  // No phone mark on <html>: a desktop never sets it (MainLayout sets it only when mobile).
  await renderWithAppProviders(view, <div className="flex justify-end" style={{ width: 1100 }}>
    <ChatHeaderMenu chatId={groupId} isGroupChat isRoomChat open onOpenChange={() => {}} onSearch={() => {}} onOpenFolder={() => {}} onOpenInfo={() => {}}>
      <MenuItem onClick={() => {}}>{long}</MenuItem>
    </ChatHeaderMenu>
  </div>, { chat: { activeChatId: groupId, chats: [chat({ id: groupId, kind: 'group', name: '周末去杭州' })] } });
  await expect.element(page.getByRole('menuitem', { name: long })).toBeVisible();
  const menu = document.querySelector<HTMLElement>(`[data-testid="${AUTOMATION_TEST_IDS.groupHeaderMenu}"]`)!;
  expect(menu.getBoundingClientRect().width).toBe(240);
});
