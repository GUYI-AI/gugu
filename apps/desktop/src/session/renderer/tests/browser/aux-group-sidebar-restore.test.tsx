import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { commands, page } from 'vitest/browser';
import type { ReactNode } from 'react';
import { TRAFFIC_LIGHT_POSITION } from '@shared/window-chrome-native';
import { AuxConversationPage } from '@renderer/app/aux-conversation-page';
import type { AuxWindow } from '@renderer/app/aux-windows';
import { ScreenFrame } from '@renderer/app/screen-frame';
import { screenLayout } from '@renderer/app/screen-layout';
import { installSessionTabViews } from '@renderer/features/sessions/session-tab-views';
import { ScreenHomeColumn } from '@renderer/features/sidebar/home-column';
import { sidebarFolds } from '@renderer/features/sidebar/sidebar-folds';
import { WorkspaceLayoutContextProvider } from '@renderer/lib/layout/layout-provider';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import { ChatSlotHost } from '@/components/ChatSlotHost';
import { i18n } from '@/i18n';
import { publishChatSummaries } from '@/lib/chatSummariesBridge';
import '@/i18n/registerMessagingCatalog';
import '@/i18n/registerMainCatalog';
import '@/styles/tokens.css';
import '@/components/sessionpage/EmdashSessionFrame.css';
import '@renderer/index.css';
import { chat, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { untilStable } from '../../../../../../../tests/support/awaitCondition';

vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://127.0.0.1:9', getSupabaseAnonKey: () => 'test-anon-key' }));
vi.mock('@/store/devicesContext', async (original) => ({ ...(await original<object>()), useDevicesStore: () => ({ devices: [] }) }));
vi.mock('@/hooks/useAgentDisplayStatus', async (original) => ({ ...(await original<object>()), useAgentDisplayStatuses: () => ({}) }));
vi.mock('@/components/AddFriendSearch', () => ({ AddFriendSearch: () => null }));

const group = chat({ id: 'fixture-restore-group', kind: 'group', name: 'Design review group', avatar: null });
const topic = chat({ id: 'fixture-restore-topic', kind: 'topic', name: 'Independent topic', source_chat_id: group.id, avatar: null });
const groupEntry = { kind: 'chat', chatId: group.id } as const;
let harness: ReturnType<typeof createReactHarness>;

beforeEach(async () => {
  await page.viewport(1120, 700);
  await i18n.changeLanguage('en-US');
  installSessionTabViews();
  publishChatSummaries([group, topic]);
});
afterEach(() => {
  harness?.cleanup();
  screenLayout.replaceWith(null);
  sidebarFolds.clear();
  publishChatSummaries([]);
  delete document.documentElement.dataset.platform;
  delete document.documentElement.dataset.theme;
});

function detached(entry: AuxWindow['entry'], content = entry) {
  return <AuxConversationPage window={{ id: 'fixture-aux', entry, content, handle: null, drawn: true }} />;
}

async function mount(body: ReactNode, platform: string, theme: string) {
  document.documentElement.dataset.platform = platform;
  document.documentElement.dataset.theme = theme;
  harness = createReactHarness();
  harness.container.className = `gugu-skin ${theme === 'dark' ? 'emdark' : 'emlight'}`;
  harness.container.style.cssText = 'position:absolute;top:0;left:0;width:1040px;height:640px;display:flex;flex-direction:column;background:var(--bg)';
  await renderWithAppProviders(harness,
    <SessionLocalizationProvider><WorkspaceLayoutContextProvider>
      {body}<ChatSlotHost />
    </WorkspaceLayoutContextProvider></SessionLocalizationProvider>,
    { contacts: {}, chat: { chats: [group, topic] } });
}

const collapse = () => page.getByRole('button', { name: 'Collapse inner sidebar', exact: true });
const expand = () => page.getByRole('button', { name: 'Expand inner sidebar', exact: true });
const frame = () => harness.container.getBoundingClientRect();
const leftWithinFrame = (element: Element) => element.getBoundingClientRect().left - frame().left;

async function capture(name: string) {
  if (!import.meta.env.VITE_AUX_GROUP_SIDEBAR_EVIDENCE) return;
  await commands.parkPointer();
  await page.screenshot({ element: harness.container, path: `__screenshots__/aux-group-sidebar/${name}.png` });
}

function expectExpandedSidebar() {
  expect(collapse().element().closest('[data-inner-head-actions]')).not.toBeNull();
  expect(expand().query()).toBeNull();
}

function expectMacRestore() {
  const button = expand().element();
  const box = button.getBoundingClientRect();
  // Electron draws the dot, not Chromium. The design gives its 12px diameter; our reference is the native inset.
  const centerX = box.left + box.width / 2;
  const centerY = box.top + box.height / 2;
  expect.soft(centerX - frame().left).toBeCloseTo(TRAFFIC_LIGHT_POSITION.x + 6);
  expect.soft(box.top - frame().top).toBeCloseTo(36);
  expect.soft(box.width).toBe(28);
  expect.soft(document.elementFromPoint(centerX, centerY)?.closest('button')).toBe(button);
  expect.soft(getComputedStyle(button.parentElement!).getPropertyValue('-webkit-app-region')).toBe('no-drag');
}

it.each([
  ['group', 'light', groupEntry],
  ['group', 'dark', groupEntry],
  ['topic', 'light', { kind: 'chat', chatId: topic.id }],
  ['topic', 'dark', { kind: 'chat', chatId: topic.id }],
] as const)('aligns the collapsed Mac %s window with the close dot (%s)', async (kind, theme, entry) => {
  await mount(detached(entry), 'mac', theme);
  await expect.element(collapse()).toBeVisible();
  expectExpandedSidebar();
  await capture(`${theme}-aux-${kind}-expanded`);
  await collapse().click();
  await expect.element(expand()).toBeVisible();
  expectMacRestore();
  await capture(`${theme}-aux-${kind}-collapsed`);
  await expand().click();
  await expect.element(collapse()).toBeVisible();
  expectExpandedSidebar();
});

it.each(['light', 'dark'])('keeps the original main-window restore lane (%s)', async (theme) => {
  screenLayout.restore({ layout: { pane: 'fixture-main' }, blocks: { 'fixture-main': groupEntry }, focused: 'fixture-main', entry: `chat:${group.id}` });
  await mount(<ScreenHomeColumn><ScreenFrame /></ScreenHomeColumn>, 'mac', theme);
  await expect.element(collapse()).toBeVisible();
  await untilStable('the open sidebar is placed', () => leftWithinFrame(collapse().element()));
  await capture(`${theme}-main-expanded`);
  await collapse().click();
  await expect.element(expand()).toBeVisible();
  await expect.poll(() => leftWithinFrame(expand().element())).toBe(8);
  expect(expand().element().closest('[data-shell-restore-lane]')).not.toBeNull();
  await capture(`${theme}-main-collapsed`);
  await expand().click();
  await expect.element(collapse()).toBeVisible();
});

it.each(['win', 'linux', 'other'])('keeps the restore button in the top-left corner on %s, where the system draws the title bar', async (platform) => {
  await mount(detached(groupEntry), platform, 'light');
  await collapse().click();
  await expect.element(expand()).toBeVisible();
  const box = expand().element().getBoundingClientRect();
  expect(box.left - frame().left).toBe(0);
  expect(box.top - frame().top).toBe(4);
});
