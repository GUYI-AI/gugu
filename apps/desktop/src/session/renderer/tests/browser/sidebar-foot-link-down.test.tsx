/**
 * @@@link-down at the foot of the sidebar: 「未连接」 stands in my name's place where it fits beside the foot's three icons
 * and is not drawn where it does not; the dot on my avatar is there either way, and nothing covers an icon.
 */
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { i18n } from '@/i18n';
import { resetInstallationCapabilitiesForTest } from '@gugu/core/cloud/optionalServices';
import { MeHost } from '@/components/me/MeMenu';
import { link } from '@/lib/connection/link';
import { writeInterface } from '@/lib/session/viewStateTable';
import { installShellSlots } from '@/lib/shellSlots';
import { WorkspaceLayout, WorkspaceContentLayout } from '@renderer/lib/layout/workspace-layout';
import { SIDEBAR_DEFAULT_WIDTH_PX, SIDEBAR_MIN_WIDTH_PX, WorkspaceLayoutContextProvider } from '@renderer/lib/layout/layout-provider';
import { SidebarOneListFoot } from '@renderer/features/sidebar/sidebar-one-list-chrome';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import '@/styles/tokens.css';
import '@/components/sessionpage/EmdashSessionFrame.css';
import '@renderer/index.css';

vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }));
vi.mock('@renderer/lib/components/titlebar/shell-titlebar', async (original) => ({ ...(await original<object>()), ShellSidebarToggle: () => null }));
vi.mock('@renderer/features/settings/use-app-settings-key', () => ({ useAppSettingsKey: () => ({ settings: { state: 'loading' }, update: () => {} }) }));
vi.mock('@renderer/lib/layout/navigation-provider', () => ({ useNavigate: () => ({ navigate: () => {} }), useWorkspaceSlots: () => ({ pageView: 'home' }), isCurrentView: () => false }));

installShellSlots();
const WIDTH = 'gugu.taskpage.sidebarWidth';
let harness: ReturnType<typeof createReactHarness>;
beforeEach(async () => { await page.viewport(1200, 800); harness = createReactHarness(); });
afterEach(async () => { await act(async () => link.os(true)); harness.cleanup(); writeInterface(WIDTH, SIDEBAR_DEFAULT_WIDTH_PX); });

it.each([
  ['zh-CN', SIDEBAR_DEFAULT_WIDTH_PX, true], ['zh-CN', SIDEBAR_MIN_WIDTH_PX, false],
  ['en-US', SIDEBAR_DEFAULT_WIDTH_PX, false], ['en-US', SIDEBAR_MIN_WIDTH_PX, false], ['en-US', 320, true],
])('%s, %i wide: the words drawn %s, whole; no icon covered', async (locale, width, drawn) => {
  await i18n.changeLanguage(locale);
  writeInterface(WIDTH, width);
  await renderWithAppProviders(harness,
    <div className="gugu-skin emlight" style={{ position: 'fixed', inset: 0 }}>
      <SessionLocalizationProvider><WorkspaceLayoutContextProvider>
        <WorkspaceLayout leftSidebar={<div data-region="left-sidebar" className="relative flex h-full flex-col justify-end"><SidebarOneListFoot /></div>}
          mainContent={<WorkspaceContentLayout titlebarSlot={null} mainPanel={null} />} />
      </WorkspaceLayoutContextProvider></SessionLocalizationProvider>
      <MeHost onTabChange={() => {}} pendingContactsCount={0} />
    </div>, { auth: { id: 'me', nickname: '量级被测的长名字' } });
  harness.container.querySelector('[data-notification-slot]')!.innerHTML = '<button style="width:32px;height:32px">🔔</button>';
  const foot = harness.container.querySelector<HTMLElement>('[data-sidebar-foot]')!;
  expect(Math.round(foot.getBoundingClientRect().width)).toBe(width);
  const trigger = foot.querySelector<HTMLElement>('[data-testid="me-menu-trigger"]')!;
  const height = trigger.getBoundingClientRect().height;
  expect(trigger.textContent).toContain('量级被测的长名字');

  await act(async () => link.os(false));
  // Drawn once the link has been down 2 s (@@@shown-down).
  await vi.waitFor(() => expect(foot.querySelector('[data-testid="link-down"]')).not.toBeNull(), { timeout: 3_000 });
  if (import.meta.env.VITE_OWNER_CAPTURE_PHASE) await page.screenshot({ element: foot, path: `__screenshots__/link-down-${locale}-${width}.png` });
  const place = foot.querySelector<HTMLElement>('[data-testid="link-down"]')!;
  const range = document.createRange();
  range.selectNodeContents(place);
  const words = range.getBoundingClientRect(), box = place.getBoundingClientRect();
  expect(trigger.textContent).toBe(locale === 'zh-CN' ? '未连接' : 'Not connected');
  expect(words.top < box.bottom - 1, `words ${words.top}–${words.bottom} in ${box.top}–${box.bottom}`).toBe(drawn);
  if (drawn) expect(words.right).toBeLessThanOrEqual(box.right + 0.5);
  const icons = [...foot.querySelectorAll<HTMLElement>('button')].filter((button) => button !== trigger).map((button) => button.getBoundingClientRect());
  expect(icons).toHaveLength(3);
  for (const icon of icons) expect(trigger.getBoundingClientRect().right).toBeLessThanOrEqual(icon.left + 0.5);
  const dot = trigger.querySelector<HTMLElement>('.relative > [aria-hidden="true"]')!.getBoundingClientRect();
  expect(dot.width).toBe(12);
  expect(trigger.getBoundingClientRect().height).toBe(height);
});

it('the account menu shows credits only where the installation offers billing', async () => {
  await i18n.changeLanguage('en-US');
  resetInstallationCapabilitiesForTest({ release: 'community', capabilities: new Set() });
  // The trigger is drawn into the sidebar foot, as in the app.
  await renderWithAppProviders(harness,
    <div className="gugu-skin emlight" style={{ position: 'fixed', inset: 0 }}>
      <SessionLocalizationProvider><WorkspaceLayoutContextProvider>
        <WorkspaceLayout leftSidebar={<div data-region="left-sidebar" className="relative flex h-full flex-col justify-end"><SidebarOneListFoot /></div>}
          mainContent={<WorkspaceContentLayout titlebarSlot={null} mainPanel={null} />} />
      </WorkspaceLayoutContextProvider></SessionLocalizationProvider>
      <MeHost onTabChange={() => {}} pendingContactsCount={0} />
    </div>, { auth: { id: 'me', nickname: 'community' } });
  await vi.waitFor(() => expect(harness.container.querySelector('[data-testid="me-menu-trigger"]')).not.toBeNull());
  await act(async () => { harness.container.querySelector<HTMLElement>('[data-testid="me-menu-trigger"]')!.click(); });
  await expect.element(page.getByTestId('me-menu')).toBeVisible();
  expect(document.querySelector('[data-testid="sidebar-usage"]')).toBeNull();
  await act(async () => { resetInstallationCapabilitiesForTest({ release: 'official', capabilities: new Set(['billing']) }); });
  await expect.element(page.getByTestId('sidebar-usage')).toBeVisible();
});
