/**
 * ⌘↑/⌘↓ walk the conversation list from a pop-out too: the walk steps from the row the pop-out holds, and the main
 * window comes back to the front. Owner 12-12: ⌘↓ raised a pop-out and no key led back out of it.
 */
import { chat, createNode, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { userEvent } from 'vitest/browser';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { AppKeyboardShortcuts } from '@renderer/lib/components/app-keyboard-shortcuts';
import { ModalRenderer } from '@renderer/lib/modal/modal-renderer';
import { modalStore } from '@renderer/lib/modal/modal-store';
import { setupAppCommandProvider } from '@renderer/lib/commands/app-commands';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import '@renderer/index.css';
import '@/styles/tokens.css';
import { afterEach, expect, it, vi } from 'vitest';
import { isMacHost } from '@shared/host-os';
import { auxWindows, type AuxWindowContent } from '@renderer/app/aux-windows';
import { publishSidebarChatView, publishSidebarGroupAgents, setSidebarBirthGroup, toggleSidebarFilter } from '@/lib/sidebarChatsBridge';
import { bridgeHotkeys } from '@renderer/lib/aux-document';
import { useTabShortcuts } from '@renderer/features/tabs/hooks/useTabShortcuts';
import { commandRegistry } from '@renderer/lib/commands/registry';
import { KeyboardDispatcher } from '@renderer/lib/commands/keyboard-dispatcher';
import '@/i18n/registerMessagingCatalog';
import '@/i18n/registerMainCatalog';

const raise = vi.hoisted(() => ({ raiseWindow: vi.fn() }));
vi.mock('@renderer/app/raise-aux-window', () => raise);
vi.mock('@renderer/lib/layout/layout-provider', async (load) => ({ ...await load<object>(), useWorkspaceLayoutContext: () => ({ toggleLeft: vi.fn() }) }));
vi.mock('@renderer/lib/layout/navigation-provider', async (load) => ({ ...await load<object>(), useWorkspaceSlots: () => ({ currentView: 'home' }), useParams: () => ({ params: {} }) }));
vi.mock('@renderer/features/settings/use-app-settings-key', async () => { const { fakeAppSettings } = await import('../../../../../../../tests/support/appSettingsDouble'); return { useAppSettingsKey: () => fakeAppSettings({ vimNavigation: true }) } });
vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }));
vi.mock('@/store/devicesContext', async (original) => ({ ...(await original<object>()), useDevicesStore: () => ({ devices: [] }) }));
vi.mock('@/hooks/useAgentDisplayStatus', async (original) => ({ ...(await original<object>()), useAgentDisplayStatuses: () => ({}) }));

const { ChatListPanel } = await import('@/components/ChatListPanel');
await import('@renderer/lib/stores/app-state');

const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const rows = [
  chat({ id: 'first', kind: 'group', name: 'First', last_message_at: at(1) }),
  chat({ id: 'middle', kind: 'group', name: 'Middle', last_message_at: at(2) }),
  chat({ id: 'last', kind: 'group', name: 'Last', last_message_at: at(3) }),
];

let harness: ReturnType<typeof createReactHarness>;
const cleanups: Array<() => void> = [];
afterEach(() => { cleanups.splice(0).reverse().forEach((cleanup) => cleanup()); harness?.cleanup(); raise.raiseWindow.mockClear(); });

function press(doc: Document, key: string, shiftKey = false): KeyboardEvent {
  const mac = isMacHost();
  const event = new KeyboardEvent('keydown', { key, shiftKey, view: doc.defaultView, bubbles: true, cancelable: true, metaKey: mac, ctrlKey: !mac });
  doc.body.dispatchEvent(event);
  return event;
}

async function renderList(activeChatId: string) {
  const setActiveChatId = vi.fn();
  harness = createReactHarness();
  await renderWithAppProviders(harness, createNode('div', null,
    createNode(KeyboardDispatcher), createNode(ChatListPanel, { placement: 'page' })),
  { chat: { chats: rows, activeChatId, setActiveChatId } });

  return setActiveChatId;
}

it.each([
  ['first', 'ArrowUp', false],
  ['last', 'ArrowDown', false],
  ['middle', 'ArrowUp', true],
  ['middle', 'ArrowDown', true],
  ['middle', '9', false],
] as const)('consumes a missing target from %s (Mod+%s, shift=%s)', async (activeChatId, key, shift) => {
  const setActiveChatId = await renderList(activeChatId);
  expect(press(document, key, shift).defaultPrevented).toBe(true);
  expect(setActiveChatId).not.toHaveBeenCalled();
  expect(raise.raiseWindow).not.toHaveBeenCalled();
});

function attachPopOut(content: AuxWindowContent) {
  const frame = document.body.appendChild(document.createElement('iframe'));
  cleanups.push(() => frame.remove());
  const popOut = frame.contentWindow!;
  const id = auxWindows.add(content);
  auxWindows.setHandle(id, popOut);
  cleanups.push(() => { auxWindows.remove(id); auxWindows.closed(id); });
  cleanups.push(bridgeHotkeys(popOut.document));
  return popOut;
}

it('walks on from the row a pop-out holds and brings the main window back', async () => {
  const setActiveChatId = await renderList('first');
  const popOut = attachPopOut({ kind: 'chat', chatId: 'middle' });

  press(popOut.document, 'ArrowDown');
  expect(setActiveChatId).toHaveBeenLastCalledWith('last');
  expect(raise.raiseWindow).toHaveBeenLastCalledWith(window);

  // The row before the pop-out's is the one the main window shows: it only comes back to the front.
  setActiveChatId.mockClear();
  raise.raiseWindow.mockClear();
  press(popOut.document, 'ArrowUp');
  expect(raise.raiseWindow).toHaveBeenCalledExactlyOnceWith(window);
  expect(setActiveChatId).not.toHaveBeenCalled();
});

it('walks from a filtered group session without a DM even when the main window lights another row', async () => {
  harness = createReactHarness();
  harness.container.style.cssText = 'width: 320px; height: 520px; overflow-y: auto;';
  const open = vi.fn();
  const agents = ['lit', 'above', 'popped', 'below', 'end'];
  publishSidebarChatView({ focusedChatId: null, groups: [], oneList: true });
  publishSidebarGroupAgents(agents.map((id, index) => ({
    agentId: id, sessionId: 'session-' + id, title: id, time: 100 - index,
    home: { chatId: 'first', name: 'First' }, lit: id === 'lit', unread: id === 'above' || id === 'end',
    open: () => open(id),
  })));
  toggleSidebarFilter('agent');
  setSidebarBirthGroup('first');
  cleanups.push(() => {
    toggleSidebarFilter('agent');
    publishSidebarGroupAgents([]);
    publishSidebarChatView({ focusedChatId: null, groups: [] });
  });
  await renderWithAppProviders(harness, <>
    <KeyboardDispatcher /><ChatListPanel placement="sidebar" />
  </>, { shellTab: 'tasks', chat: { chats: rows, activeChatId: null }, contacts: {} });
  const drawn = () => [...harness.container.querySelectorAll<HTMLElement>('[data-chat-row]')].map(row => row.dataset.chatRow);
  await until('group agents on the sidebar', () => drawn().length === agents.length);
  expect(drawn()).toEqual(agents.map(id => 'group-agent:' + id));
  const popOut = attachPopOut({ kind: 'session', projectId: 'first', sessionId: 'session-popped' });
  for (const [key, shift, expected] of [
    ['ArrowDown', false, 'below'], ['ArrowUp', false, 'above'],
    ['ArrowDown', true, 'end'], ['ArrowUp', true, 'above'],
  ] as const) {
    open.mockClear();
    raise.raiseWindow.mockClear();
    expect(press(popOut.document, key, shift).defaultPrevented).toBe(true);
    expect(open).toHaveBeenCalledExactlyOnceWith(expected);
    expect(raise.raiseWindow).toHaveBeenCalledExactlyOnceWith(window);
  }
  open.mockClear();
  press(document, 'ArrowDown');
  expect(open).toHaveBeenCalledExactlyOnceWith('above');
});

it('resolves palette picks after exit in the invoking document, including from a search field', async () => {
  const close = vi.fn();
  const stale = vi.fn();
  let enabled = true;
  const remove = commandRegistry.register({ scopeId: 'session-sub', getCommands: () => [
    { id: 'session.sidebarFiles', execute: stale, enabled }, { id: 'session.sidebarChanges', execute: stale },
  ] });
  cleanups.push(remove, () => modalStore.closeModal());
  function Pane() {
    useTabShortcuts({ activeTabId: 'tool', activeTabFixed: false, setPreviousTabActive: vi.fn(), setNextTabActive: vi.fn(), closeActiveTab: close });
    return null;
  }
  setupAppCommandProvider();
  harness = createReactHarness();
  await renderWithAppProviders(harness,
    <QueryClientProvider client={new QueryClient()}><SessionLocalizationProvider>
      <KeyboardDispatcher /><AppKeyboardShortcuts /><ModalRenderer /><Pane />
      <ChatListPanel placement="page" /><input type="search" data-sidebar-search="" />
      <div data-pane-content=""><div contentEditable data-testid="chat-composer" /></div>
    </SessionLocalizationProvider></QueryClientProvider>, { chat: { chats: rows, activeChatId: 'middle' } });
  const search = harness.container.querySelector<HTMLInputElement>('[data-sidebar-search]')!;
  const option = (id: string) => document.querySelector<HTMLElement>('[cmdk-item][data-value="' + id + '"]');
  const open = async () => {
    search.focus();
    await userEvent.keyboard(isMacHost() ? '{Meta>}{Shift>}p{/Shift}{/Meta}' : '{Control>}{Shift>}p{/Shift}{/Control}');
    await until('the real palette is ready', () => !!document.activeElement?.matches('[cmdk-input]'));
  };
  const pick = async (id: string) => {
    await userEvent.click(option(id)!);
    await until('the exiting palette has unmounted', () => !document.querySelector('[cmdk-root]'));
  };
  await open();
  expect(commandRegistry.dispatch('session.tabClose')).toBe(false);
  for (const id of ['chat.previousUnread', 'chat.nextUnread', 'session.tabClose', 'session.focusComposer']) expect(option(id)).not.toBeNull();
  for (const id of ['session.previous', 'chat.select1', 'app.closeWindow']) expect(option(id)).toBeNull();
  await pick('session.tabClose');
  expect(close).toHaveBeenCalledOnce();

  await open();
  await pick('session.focusComposer');
  await until('the editor has focus', () => document.activeElement?.matches('[data-testid="chat-composer"]') === true);

  await open();
  enabled = false;
  await pick('session.sidebarFiles');
  await open();
  remove();
  await pick('session.sidebarChanges');
  expect(stale).not.toHaveBeenCalled();

  await open();
  await pick('app.showKeyboardShortcuts');
  await until('the next modal replaced the finished palette', () =>
    modalStore.activeModalId === 'keyboardShortcutsModal' && document.querySelectorAll('[role="dialog"]').length === 1);
});
