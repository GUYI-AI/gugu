/**
 * ⌘↑/⌘↓ walk the conversation list from a pop-out too: the walk steps from the row the pop-out holds, and the main
 * window comes back to the front. Owner 12-12: ⌘↓ raised a pop-out and no key led back out of it.
 */
import { chat, createNode, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { afterEach, expect, it, vi } from 'vitest';
import { isMacHost } from '@shared/host-os';
import { auxWindows } from '@renderer/app/aux-windows';
import { bridgeHotkeys } from '@renderer/lib/aux-document';
import { KeyboardDispatcher } from '@renderer/lib/commands/keyboard-dispatcher';
import '@/i18n/registerMessagingCatalog';
import '@/i18n/registerMainCatalog';

const raise = vi.hoisted(() => ({ raiseWindow: vi.fn() }));
vi.mock('@renderer/app/raise-aux-window', () => raise);
vi.mock('@renderer/features/settings/use-app-settings-key', async () => { const { fakeAppSettings } = await import('../../../../../../../tests/support/appSettingsDouble'); return { useAppSettingsKey: () => fakeAppSettings({}) } });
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
    createNode(KeyboardDispatcher), createNode(ChatListPanel, { activeTab: 'chats', placement: 'page' })),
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

it('walks on from the row a pop-out holds and brings the main window back', async () => {
  const setActiveChatId = await renderList('first');

  const frame = document.body.appendChild(document.createElement('iframe'));
  cleanups.push(() => frame.remove());
  const popOut = frame.contentWindow!;
  const id = auxWindows.add({ kind: 'chat', chatId: 'middle' });
  auxWindows.setHandle(id, popOut);
  cleanups.push(() => { auxWindows.remove(id); auxWindows.closed(id); });
  cleanups.push(bridgeHotkeys(popOut.document));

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
