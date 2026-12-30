import { afterEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { page, userEvent } from 'vitest/browser';
import { chat, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { i18n, LocalizationProvider } from '@/i18n';
import '@/i18n/registerMessagingCatalog';
import '@/i18n/registerMainCatalog';
import '@/styles/tokens.css';
import '@renderer/index.css';
import { setupNavigationGuards } from '@renderer/app/view-registry';
import { openChatOnScreen, returnToChatOnScreen } from '@renderer/features/chats/open-chat';
import { installSessionTabViews } from '@renderer/features/sessions/session-tab-views';
import { installSessionViewRequestBridge, SESSION_VIEW_REQUEST_BRIDGE_KEY } from '@renderer/features/sessions/stores/session-view-requests';
import { LeftSidebar } from '@renderer/features/sidebar/left-sidebar';
import { WorkspaceLayoutContextProvider } from '@renderer/lib/layout/layout-provider';
import { ScreenFrame } from '@renderer/app/screen-frame';
import { screenLayout } from '@renderer/app/screen-layout';
import { auxWindows } from '@renderer/app/aux-windows';
import { openInWindow, windowFocused } from '@renderer/app/screen-layout-actions';
import { publishChatSummaries } from '@/lib/chatSummariesBridge';
import { ChatSlotHost } from '@/components/ChatSlotHost';
import { ChatListSlotHost } from '@/components/ChatListSlotHost';

vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }));
vi.mock('@/store/devicesContext', async (original) => ({ ...(await original<object>()), useDevicesStore: () => ({ devices: [] }) }));
vi.mock('@/hooks/useAgentDisplayStatus', async (original) => ({ ...(await original<object>()), useAgentDisplayStatuses: () => ({}) }));
vi.mock('@/components/AddFriendSearch', () => ({ AddFriendSearch: () => null }));

let harness: ReturnType<typeof createReactHarness>;
afterEach(() => {
  harness?.cleanup();
  for (const id of [...auxWindows.windows.keys()]) auxWindows.remove(id);
  screenLayout.replaceWith(null);
  publishChatSummaries([]);
  delete (window as unknown as Record<string, unknown>)[SESSION_VIEW_REQUEST_BRIDGE_KEY];
  vi.unstubAllGlobals();
});
it('detaches the selected sidebar conversation without selecting or displaying another conversation', async () => {
  await i18n.changeLanguage('zh-CN');
  await page.viewport(1200, 760);
  const previous = chat({ id: 'fixture-review', kind: 'group', name: '设计校对组', avatar: null, last_message_preview: '周五校对讨论' });
  const work = chat({ id: 'fixture-work', kind: 'group', name: '发布协调组', avatar: null, last_message_preview: '今日发布讨论' });
  setupNavigationGuards();
  installSessionTabViews();
  installSessionViewRequestBridge(window, {
    openChat: openChatOnScreen,
    returnToChat: returnToChatOnScreen,
    openChatInWindow: (chatId: string) => openInWindow({ kind: 'chat', chatId }),
  });
  publishChatSummaries([previous, work].map(({ id, name }) => ({ id, name, kind: 'group', first_unread: null, calls: 0 })));
  harness = createReactHarness();
  harness.container.className = 'gugu-skin';
  harness.container.style.cssText = 'width:1200px;height:760px;display:grid;grid-template-columns:310px 1fr;background:var(--bg);color:var(--fg)';
  await renderWithAppProviders(harness, <LocalizationProvider><WorkspaceLayoutContextProvider>
    <section style={{ overflow: 'auto', background: 'var(--sidebar-bg)' }}><LeftSidebar /></section>
    <main style={{ display: 'flex', minWidth: 0 }}><ScreenFrame /></main>
    <ChatListSlotHost /><ChatSlotHost />
  </WorkspaceLayoutContextProvider></LocalizationProvider>, { contacts: {}, chat: { chats: [work, previous] } });
  const row = (id: string) => harness.container.querySelector<HTMLElement>(`[data-chat-row="${id}"]`);
  await until('two group rows', () => !!row(work.id) && !!row(previous.id));
  const open = (id: string) => act(async () => row(id)!.click());
  const slot = (id: string) => harness.container.querySelector(`[data-chat-slot="${id}"]`);
  await open(previous.id);
  await until('previous conversation body opened', () => !!slot(previous.id));
  await open(work.id);
  await until('pop-out conversation body opened', () => !!slot(work.id));
  // A double-click opens no window; the row menu does.
  await act(async () => { row(work.id)!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
  expect(auxWindows.windows.size).toBe(0);
  await act(async () => { row(work.id)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 90 })); });
  await userEvent.click(page.getByTestId('conversation-row-open-window'));
  await until('a window of its own', () => !!auxWindows.windowOf({ kind: 'chat', chatId: work.id }));
  await act(async () => { windowFocused(auxWindows.windowOf({ kind: 'chat', chatId: work.id })!.id); });
  const priorVisible = !!slot(previous.id);
  await page.screenshot({ element: harness.container, path: `__screenshots__/pop-out-chat/${priorVisible ? 'before' : 'after'}.png` });
  expect.soft([...harness.container.querySelectorAll('[data-chat-row][aria-selected="true"]')].map(row => row.textContent)).toEqual([]);
  expect.soft(priorVisible).toBe(false);
  expect(harness.container.querySelector('main')!.textContent).toContain('选择一个对话开始聊天');
  await open(previous.id);
  await until('another group opens normally', () => !!slot(previous.id));
});
