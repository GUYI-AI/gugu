/**
 * @@@topic-rows-window 真 Chromium 里一个群有 1000 个话题:内层侧栏只挂可见那一窗的行(第一层在话题视口里,All 在这一列的滚动条里),
 * 打开它和打开 5 个话题的群挂一样多的行;导航到很靠下的话题,它照样被滚进视口。1000 行全挂时打开这个群要一个 560 ms 的长任务。
 */
import { act, useCallback } from 'react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { GROW_CAP } from '@gugu/session-ui/react/growing-list';
import { chat, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { i18n } from '@/i18n';
import '@/i18n/registerMessagingCatalog';
import '@/i18n/registerMainCatalog';
import '@/styles/tokens.css';
import '@renderer/index.css';
import { innerSidebarTopicsSlotKey, setInnerSidebarTopicsAll } from '@/lib/innerSidebarBridge';
import { publishSidebarChatView } from '@/lib/sidebarChatsBridge';
import { readShellSlots } from '@/lib/shellSlots';
import { InnerModuleStack } from '@renderer/features/sidebar/inner-sidebar-parts';
import { TopicViewport } from '@renderer/features/sidebar/topic-viewport';

vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }));
vi.mock('@/store/devicesContext', async (original) => ({ ...(await original<object>()), useDevicesStore: () => ({ devices: [] }) }));
vi.mock('@/hooks/useAgentDisplayStatus', async (original) => ({ ...(await original<object>()), useAgentDisplayStatuses: () => ({}) }));
vi.mock('@/hooks/useTopics', async (original) => ({ ...(await original<object>()), useTopicsOfChat: () => ({ topics: [] }) }));

const { ChatListSlotHost } = await import('@/components/ChatListSlotHost');
await import('@renderer/lib/stores/app-state');

const COUNT = 1000;
const key = innerSidebarTopicsSlotKey('grp-1', 'b');
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const chats = [
  chat({ id: 'grp-1', kind: 'group', name: 'Planning', avatar: null, last_message_at: minutesAgo(0) }),
  // Newest first: t-0 is the most recent, t-999 the oldest.
  ...Array.from({ length: COUNT }, (_, index) => chat({ id: `t-${index}`, kind: 'topic', name: `Topic ${index}`, source_chat_id: 'grp-1', last_message_at: minutesAgo(index + 1) })),
];

function Column({ all }: { all: boolean }) {
  const slot = useCallback((element: HTMLDivElement | null) => readShellSlots()?.setSlot(key, element), []);
  return (
    <div data-region="inner-sidebar" style={{ height: 600, width: 260, display: 'flex', flexDirection: 'column' }}>
      <InnerModuleStack open={all ? 'topics' : null} modules={[
        { id: 'topics', node: <section data-inner-sidebar-section="topics">
          <header style={{ height: 29 }}>Topics</header>
          <TopicViewport all={all} total={COUNT} label="Resize topics">
            <div ref={slot} data-region="inner-sidebar-topics" className="min-h-0" />
          </TopicViewport>
        </section> },
        { id: 'agents', node: <section data-inner-sidebar-section="agents">Agents</section> },
      ]} />
    </div>
  );
}

let harness: ReturnType<typeof createReactHarness>;
beforeAll(async () => { await i18n.changeLanguage('en-US'); });
afterEach(() => {
  act(() => readShellSlots()?.setSlot(key, null));
  act(() => setInnerSidebarTopicsAll(null));
  publishSidebarChatView({ focusedChatId: null, groups: [] });
  harness?.cleanup();
});

const mounted = () => document.querySelectorAll('[data-inner-sidebar-topics="grp-1"] [data-topic-row]').length;
const render = (all: boolean) => renderWithAppProviders(harness, <><ChatListSlotHost /><Column all={all} /></>, { chat: { chats } });

it('a group with 1000 topics mounts only the rows around the topic viewport, and a far topic still scrolls into view', async () => {
  await page.viewport(1000, 800);
  harness = createReactHarness();
  await render(false);
  await until('the first rows rendered', () => document.querySelector('[data-topic-row="t-0"]') !== null);
  const viewport = document.querySelector<HTMLElement>('[data-topic-viewport]')!;
  expect(viewport.scrollHeight, 'the viewport still scrolls through every topic').toBeGreaterThanOrEqual(COUNT * 32);
  expect(mounted(), 'only a window of the 1000 rows is mounted on open').toBeLessThan(100);
  // Idle growth never mounts more than the window's cap.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect(mounted()).toBeLessThanOrEqual(GROW_CAP);

  // Opening the oldest topic (from the chat list or a link) brings its row into the viewport.
  await act(async () => publishSidebarChatView({ focusedChatId: 't-990', groups: [] }));
  await until('the far topic is in view', () => {
    const row = document.querySelector('[data-topic-row="t-990"]')?.closest('[role="listitem"]');
    if (!row) return false;
    const item = row.getBoundingClientRect(), frame = viewport.getBoundingClientRect();
    return item.top >= frame.top - 0.5 && item.bottom <= frame.bottom + 0.5;
  });
  expect(document.querySelector('[data-topic-row="t-990"]')!.getAttribute('aria-current')).toBe('page');
});

it('All spreads the 1000 topics in the column scroller, still mounting only a window', async () => {
  await page.viewport(1000, 800);
  harness = createReactHarness();
  await act(async () => setInnerSidebarTopicsAll('grp-1'));
  await render(true);
  await until('the first rows rendered', () => document.querySelector('[data-topic-row="t-0"]') !== null);
  const scroller = document.querySelector<HTMLElement>('[data-region="inner-sidebar-scroll"]')!;
  expect(scroller.scrollHeight).toBeGreaterThanOrEqual(COUNT * 32);
  expect(mounted(), 'only a window of the 1000 rows is mounted').toBeLessThan(100);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect(mounted()).toBeLessThanOrEqual(GROW_CAP);
  scroller.scrollTop = scroller.scrollHeight;
  await until('the last topic is mounted at the bottom', () => document.querySelector('[data-topic-row="t-999"]') !== null);
});
