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
import { ensureScreenLayoutSync, openChatTabInWindow, openInWindow, windowClosed, windowFocused } from '@renderer/app/screen-layout-actions';
import { clearChatRemovalFacts, publishChatRemovalFacts } from '@/lib/chatRemovalBridge';
import { publishChatSummaries } from '@/lib/chatSummariesBridge';
import { HtmlPreviewFrame, type HtmlPreviewRegistration } from '@/components/preview/HtmlPreviewFrame';
import { previewDocumentHtml } from '@shared/preview/preview-link-script';
import { ChatSlotHost } from '@/components/ChatSlotHost';
import { chatLayoutOf, forgetChatLayouts, openPanelItem } from '@renderer/features/chats/chat-tabs/chat-layouts';
import { readShellSlots, chatTabSlotKey } from '@/lib/shellSlots';
import { ChatListSlotHost } from '@/components/ChatListSlotHost';

vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }));
vi.mock('@/lib/replica', async (original) => ({ ...(await original<object>()), replicaAccount: () => ({ id: 'me', live: true }) }));
vi.mock('@/store/devicesContext', async (original) => ({ ...(await original<object>()), useDevicesStore: () => ({ devices: [] }) }));
vi.mock('@/hooks/useAgentDisplayStatus', async (original) => ({ ...(await original<object>()), useAgentDisplayStatuses: () => ({}) }));
vi.mock('@/components/AddFriendSearch', () => ({ AddFriendSearch: () => null }));

let harness: ReturnType<typeof createReactHarness>;
afterEach(() => {
  harness?.cleanup();
  clearChatRemovalFacts();
  forgetChatLayouts();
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

// Only the file source is local. Mount the product's sandboxed HTML frame in the other document.
const scroll = { x: 0, y: 0 };
const registered = new Set<string>();
const subscriptions = new Set<() => void>();
const subscribeChanges = (changed: () => void) => {
  subscriptions.add(changed);
  return () => { subscriptions.delete(changed); };
};
const register = async (content: string): Promise<HtmlPreviewRegistration> => {
  const url = URL.createObjectURL(new Blob([previewDocumentHtml(content)], { type: 'text/html' }));
  registered.add(url);
  return { ok: true, url, update: async () => url, assetsChanged: async () => false, release: () => {
    URL.revokeObjectURL(url);
    registered.delete(url);
  } };
};
vi.mock('@/components/chat/MessageFilePreview', async original => ({
  ...await original<object>(),
  MessageFilePreview: ({ file }: { file: { fileName: string } }) => (
    <HtmlPreviewFrame fileName={file.fileName} rawContent={`<body style="height:3800px">A window of its own
      <script>addEventListener('message', e => { if (e.data?.type === 'sample-scroll') scrollTo(0, e.data.y) })</script></body>`}
      register={register} subscribeChanges={subscribeChanges} onLink={() => true} scrollPosition={scroll} />
  ),
}));

it.each(['close away', 'remove away', 'remove here'])('keeps a detached file on navigation and releases it on %s', async mode => {
  scroll.y = 0;
  const a = chat({ id: 'topic-a', kind: 'topic', name: 'Design', source_chat_id: 'group' });
  const b = chat({ id: 'topic-b', kind: 'topic', name: 'Release', source_chat_id: 'group' });
  const chats = [chat({ id: 'group', kind: 'group', name: 'Notes' }), a, b];
  setupNavigationGuards();
  installSessionTabViews();
  ensureScreenLayoutSync();
  const summaries = chats.map(row => ({ ...row, first_unread: null, calls: 0 }));
  publishChatSummaries(summaries);
  harness = createReactHarness();
  harness.container.className = 'gugu-skin';
  harness.container.style.cssText = 'width:960px;height:700px;display:flex';
  await renderWithAppProviders(harness, <LocalizationProvider><WorkspaceLayoutContextProvider>
    <ScreenFrame /><ChatSlotHost />
  </WorkspaceLayoutContextProvider></LocalizationProvider>, { contacts: {}, chat: { chats } });
  const open = async (id: string) => {
    await act(async () => openChatOnScreen(id, false));
    await until('the chosen topic has a slot', () => !!harness.container.querySelector(`[data-chat-slot="${id}"]`));
  };
  await open(a.id);
  const home = chatLayoutOf(a.id);
  const file = { kind: 'file' as const, fileName: 'diagram.html', mimeType: 'text/html', sizeBytes: 40, source: { kind: 'item' as const, itemId: 'notes' } };
  let tab = '';
  await act(async () => { tab = openPanelItem(a.id, { kind: null, title: file.fileName, preview: file, itemId: 'notes' }, { intent: 'newTab' })!; });
  await until('the inline preview loads', () => !!harness.container.querySelector('iframe[title="diagram.html"]'));
  const frame = document.body.appendChild(document.createElement('iframe'));
  const child = frame.contentDocument!;
  const slot = child.body.appendChild(child.createElement('div'));
  const key = chatTabSlotKey(a.id, tab);
  let id = '';
  try {
    await act(async () => {
      openChatTabInWindow(a.id, home, tab);
      id = [...auxWindows.windows.keys()][0]!;
    });
    // Register the window slot after React has detached the inline slot.
    await act(async () => { readShellSlots()!.setSlot(key, slot); });
    const fileNode = () => slot.querySelector('iframe');
    await until('detached body is visible', () => !!fileNode());
    const preview = fileNode()!;
    const source = preview.contentWindow!;
    const moveTo = (y: number) => vi.waitFor(() => {
      // The sample scrolls itself. The sandbox only accepts restore commands from its own parent.
      source.postMessage({ type: 'sample-scroll', y }, '*');
      expect(scroll.y).toBe(y);
    });
    await moveTo(130);
    await open(b.id);
    expect(harness.container.querySelector('[data-chat-slot="topic-a"]')).toBeNull();
    expect(fileNode()).toBe(preview);
    expect(fileNode()?.contentWindow).toBe(source);
    expect(scroll.y).toBe(130);
    await moveTo(180);
    await open(a.id);
    expect(fileNode()).toBe(preview);
    expect(fileNode()?.contentWindow).toBe(source);
    await moveTo(230);
    expect(slot.querySelectorAll('iframe')).toHaveLength(1);
    await act(async () => { readShellSlots()!.setSlot(key, null); windowClosed(id); });
    expect(fileNode()).toBeNull();
    expect(home.windowPanes.size).toBe(0);
    expect(home.groups.some(group => group.pane.entries.has(tab))).toBe(true);
    await act(async () => {
      openChatTabInWindow(a.id, home, tab);
      id = [...auxWindows.windows.keys()][0]!;
    });
    await act(async () => { readShellSlots()!.setSlot(key, slot); });
    await until('reopening the returned tab mounts a new frame', () => !!fileNode());
    expect(fileNode()).not.toBe(preview);
    if (mode !== 'remove here') await open(b.id);
    const detached = fileNode()!;
    await act(async () => {
      publishChatSummaries(summaries.filter(row => row.id !== a.id));
      publishChatRemovalFacts('me', () => false);
    });
    expect(fileNode()).toBe(detached);
    expect(registered.has(detached.src)).toBe(true);
    expect(subscriptions.size).toBe(1);
    if (mode === 'close away') {
      await act(async () => { readShellSlots()!.setSlot(key, null); windowClosed(id); });
    } else {
      await act(async () => publishChatRemovalFacts('me', chatId => chatId === a.id));
    }
    expect(auxWindows.windows.has(id)).toBe(false);
    expect(home.windowPanes.size).toBe(0);
    expect(slot.childElementCount).toBe(0);
    expect(subscriptions.size).toBe(0);
    expect(registered.size).toBe(0);
    if (mode !== 'remove here') expect(harness.container.querySelector('[data-chat-slot="topic-b"]')).not.toBeNull();
  } finally {
    readShellSlots()!.setSlot(key, null);
    if (id) windowClosed(id);
    frame.remove();
  }
});

it('removes every detached file of a departed topic even when only its windows remain', () => {
    setupNavigationGuards();
    installSessionTabViews();
    ensureScreenLayoutSync();
    const detach = (chatId: string, itemId: string) => {
      const tab = openPanelItem(chatId, { kind: null, title: itemId, itemId }, { intent: 'newTab' })!;
      openChatTabInWindow(chatId, chatLayoutOf(chatId), tab);
    };
    const owners = () => [...auxWindows.windows.values()].flatMap(({ content }) => content.kind === 'chat-tab' ? [content.chatId] : []);
    try {
      detach('departed', 'first.html');
      detach('departed', 'second.html');
      detach('kept', 'other.html');
      publishChatRemovalFacts('another-account', () => true);
      publishChatRemovalFacts('me', () => false);
      expect(owners()).toEqual(['departed', 'departed', 'kept']);
      publishChatRemovalFacts('me', chatId => chatId === 'departed');
      expect(owners()).toEqual(['kept']);
      expect(chatLayoutOf('departed').windowPanes.size).toBe(0);
      expect(chatLayoutOf('kept').windowPanes.size).toBe(1);
    } finally {
      for (const { id, content } of [...auxWindows.windows.values()]) if (content.kind === 'chat-tab') windowClosed(id);
      clearChatRemovalFacts();
    }
  });
