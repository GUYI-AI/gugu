/**
 * @@@sidebar-chat-window — the sidebar's conversation lines mount only around the visible part of their scroller. A message
 * moves its conversation to the top; with every line mounted React re-inserted every line above it, so the cost of a
 * message to the k-th conversation grew with k. This pins it: the mounted lines are a window, and a message to a
 * conversation far down the list inserts only the line that arrives on screen.
 */
import { act } from 'react';
import { chat, createNode, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { cdp, page } from 'vitest/browser';
import { useRecordRestore } from '@/lib/messages/restoredAgents';
import { publishSidebarChatView } from '@/lib/sidebarChatsBridge';
import { i18n } from '@/i18n';
import '@/i18n/registerMessagingCatalog';
import '@/i18n/registerMainCatalog';
import '@/styles/tokens.css';
import '@renderer/features/sidebar/sidebar-list-fold.css';
import { until } from '../../../../../../../tests/support/awaitCondition';

vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }));
vi.mock('@/store/devicesContext', async (original) => ({ ...(await original<object>()), useDevicesStore: () => ({ devices: [] }) }));
vi.mock('@/hooks/useAgentDisplayStatus', async (original) => ({ ...(await original<object>()), useAgentDisplayStatuses: () => ({}) }));
vi.mock('@/components/AddFriendSearch', () => ({ AddFriendSearch: () => null }));

const { ChatListPanel } = await import('@/components/ChatListPanel');
// app-state-ref is bound when app-state loads; this import loaded app-state only through remote-hosts-store.
await import('@renderer/lib/stores/app-state');

const base = Date.now() - 60_000;
const groups = Array.from({ length: 150 }, (_, index) => chat({
  id: `g-${index}`, kind: 'group', name: `Group ${index}`, avatar: null,
  last_message_at: new Date(base - index * 60_000).toISOString(), last_message_preview: `line ${index}`,
}));

let harness: ReturnType<typeof createReactHarness>;
beforeAll(async () => { await i18n.changeLanguage('en-US'); });
afterEach(() => harness?.cleanup());

async function render(chats: typeof groups) {
  await renderWithAppProviders(harness, createNode(ChatListPanel, { activeTab: 'chats', mobile: false, placement: 'sidebar' }), { chat: { chats, activeChatId: null } });
}
const mounted = () => [...harness.container.querySelectorAll<HTMLElement>('[data-chat-row]')].map((row) => row.dataset.chatRow)

it('mounts a window of the sidebar lines and moves only the arriving line to the top', async () => {
  await page.viewport(1000, 800);
  harness = createReactHarness();
  // the sidebar's one scroller (@@@sidebar-single-scroller)
  harness.container.style.cssText = 'width: 320px; height: 600px; overflow-y: auto;';
  await render(groups);
  await until('the first lines rendered', () => mounted()[0] === 'g-0');
  expect(mounted().length, 'only the lines around the visible part are mounted').toBeLessThan(40);

  const inserted: string[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records) for (const node of record.addedNodes) {
      if (node instanceof HTMLElement) for (const row of [node, ...node.querySelectorAll<HTMLElement>('[data-chat-row]')]) if (row.dataset.chatRow) inserted.push(row.dataset.chatRow);
    }
  });
  observer.observe(harness.container, { childList: true, subtree: true });
  // a message to the 120th conversation: it becomes the most recent one
  await render(groups.map((group) => group.id === 'g-120' ? { ...group, last_message_at: new Date().toISOString(), last_message_preview: 'new' } : group));
  await until('the conversation moved to the top', () => mounted()[0] === 'g-120');
  observer.disconnect();
  expect(inserted.length, `inserted lines: ${inserted.join(', ')}`).toBeLessThanOrEqual(2);
  expect(inserted).toContain('g-120');
});

it('places existing rows and the list spacer immediately when a new row arrives with reduced motion', async () => {
  await cdp().send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  try {
    harness = createReactHarness();
    harness.container.style.cssText = 'width: 320px; height: 600px; overflow-y: auto;';
    await render(groups.slice(1, 2));
    await until('the existing row is mounted', () => mounted()[0] === 'g-1');
    await render(groups.slice(0, 2));
    await until('the new row is first', () => mounted().join() === 'g-0,g-1');

    const first = harness.container.querySelector<HTMLElement>('[data-chat-row="g-0"]')!;
    const second = harness.container.querySelector<HTMLElement>('[data-chat-row="g-1"]')!;
    const movedLine = second.closest<HTMLElement>('[data-index]')!;
    expect(getComputedStyle(movedLine).transitionProperty).toBe('none');
    expect(getComputedStyle(movedLine.parentElement!).transitionProperty).toBe('none');
    expect(second.getBoundingClientRect().top).toBeGreaterThanOrEqual(first.getBoundingClientRect().bottom);
  } finally {
    await cdp().send('Emulation.setEmulatedMedia', { features: [] });
  }
});

it('one tray spans the pinned rows even when its last row is outside the mounted window', async () => {
  harness = createReactHarness();
  const host = harness.container;
  host.dataset.region = 'sidebar-scroll';
  host.style.cssText = 'width: 320px; height: 360px; overflow-y: auto; padding-top: 5px;';
  const tray = () => host.querySelector<HTMLElement>('[data-pinned-tray]');
  const pin = (count: number) => render(groups.map((group, index) => ({ ...group, is_pinned: index < count })));
  await pin(100);
  await until('the tray extends beyond the viewport', () => (tray()?.offsetHeight ?? 0) > host.clientHeight);
  expect(mounted().length).toBeLessThan(100);
  await pin(1);
  const line = () => host.querySelector<HTMLElement>('[data-tray-line="last"]');
  await until('the tray follows the one remaining pin', () => !!line() && tray()?.getBoundingClientRect().bottom === line()?.getBoundingClientRect().bottom);
  expect(tray()!.getBoundingClientRect().top).toBeCloseTo(host.getBoundingClientRect().top);
  expect(getComputedStyle(tray()!).pointerEvents).toBe('none');
  await pin(0);
  expect(tray()).toBeNull();
});

it('reveals the restored batch below pins and unread rows without altering activity times', async () => {
  harness = createReactHarness();
  harness.container.style.cssText = 'width:320px;height:600px;overflow-y:auto';
  const dm = (id: string) => chat({ id, kind: 'dm', peer_user_id: id, last_message_at: new Date(base - 10000000).toISOString(), last_message_preview: id });
  const chats = [{ ...groups[0], is_pinned: true }, ...groups.slice(1, 8), { ...groups[8], marked_unread: true }, dm('first'), dm('second')];
  publishSidebarChatView({ focusedChatId: null, groups: [], oneList: true });
  try {
    await render(chats);
    await until('initial chat rows', () => mounted().includes('first'));
    const dialog = createReactHarness();
    let restore!: ReturnType<typeof useRecordRestore>;
    const ArchiveDialog = () => {
      restore = useRecordRestore();
      return null;
    };
    try {
      await dialog.render(createNode(ArchiveDialog));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      await act(async () => { restore({ sessionId: 's1', agentUserId: 'first' }); });
      await until('first row rises with dialog still open', () => mounted()[2] === 'first');
      const flash = harness.container.querySelector('[data-chat-row="first"]')?.closest('[data-restored-agent]');
      expect(flash?.classList.contains('msg-src-flash')).toBe(true);
      expect(getComputedStyle(flash!).animationDuration).toBe('1.5s');
      await act(async () => {
        vi.advanceTimersByTime(500);
        restore({ sessionId: 's2', agentUserId: 'second' });
      });
      await until('second row rises before closing', () => mounted()[2] === 'second');
      expect(mounted().slice(0, 5)).toEqual(['g-0', 'g-8', 'second', 'first', 'g-1']);
      expect(harness.container.querySelectorAll('[data-restored-agent]')).toHaveLength(2);
    } finally {
      dialog.cleanup({ keepReads: true });
    }
    expect(harness.container.querySelectorAll('[data-restored-agent]')).toHaveLength(2);
    expect(mounted().slice(0, 5)).toEqual(['g-0', 'g-8', 'second', 'first', 'g-1']);
    await act(async () => { vi.advanceTimersByTime(999); });
    expect(harness.container.querySelectorAll('[data-restored-agent]')).toHaveLength(2);
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(harness.container.querySelectorAll('[data-restored-agent]')).toHaveLength(1);
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(harness.container.querySelectorAll('[data-restored-agent]')).toHaveLength(0);
    vi.useRealTimers();
    await render(chats.map(row => row.id === 'g-4' ? { ...row, last_message_at: new Date(Date.now() + 1000).toISOString() } : row));
    await until('new activity above restored', () => mounted()[2] === 'g-4');
    expect(mounted().slice(3, 5)).toEqual(['second', 'first']);
  } finally {
    vi.useRealTimers();
    await act(async () => { publishSidebarChatView({ focusedChatId: null, groups: [] }); });
  }
});
