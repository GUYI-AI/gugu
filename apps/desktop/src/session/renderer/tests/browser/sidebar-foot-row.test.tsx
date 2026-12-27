/**
 * The foot's row at its fullest — my avatar, the organization's entry, the update button, 已安排, 会话历史 and the bell —
 * fits the narrowest sidebar (SIDEBAR_MIN_WIDTH_PX): no control is drawn over another, at that width or at one saved
 * narrower than it.
 */
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { MeHost } from '@/components/me/MeMenu';
import { installShellSlots } from '@/lib/shellSlots';
import { UI_EVENTS } from '@/lib/uiEvents';
import { writeInterface } from '@/lib/workspace/workspace';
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
// An organization account: its edition puts the organization's entry at the foot.
vi.mock('@gugu/edition/renderer', async (original) => {
  const { edition } = await original<typeof import('@gugu/edition/renderer')>();
  const menu = { label: 'Credits', balance: '0', note: null, openUsage: () => {}, entry: { label: 'Organization', open: () => {} } };
  return { edition: { ...edition, me: { ...edition.me, useMenu: () => menu } } };
});

// A desktop build that updates itself: the update button joins the row.
vi.mock('@/platform', async (original) => {
  const { platform } = await original<typeof import('@/platform')>();
  return { platform: { ...platform, capabilities: { ...platform.capabilities, appUpdates: true } } };
});

installShellSlots();
const WIDTH = 'gugu.taskpage.sidebarWidth';
let harness: ReturnType<typeof createReactHarness>;
beforeEach(async () => { await page.viewport(1200, 800); harness = createReactHarness(); });
afterEach(() => { harness.cleanup(); writeInterface(WIDTH, SIDEBAR_DEFAULT_WIDTH_PX); });

it.each([
  ['the minimum', SIDEBAR_MIN_WIDTH_PX],
  ['a width saved under the minimum', 160],
])('at %s every control of the fullest foot row has its own place', async (_, saved) => {
  const auth = { id: 'me', nickname: 'A long name' };
  // The width is kept per account: sign in, then save it, then draw the sidebar that reads it.
  await renderWithAppProviders(harness, null, { auth });
  writeInterface(WIDTH, saved);
  await renderWithAppProviders(harness,
    <div className="gugu-skin emlight" style={{ position: 'fixed', inset: 0 }}>
      <SessionLocalizationProvider><WorkspaceLayoutContextProvider>
        <WorkspaceLayout leftSidebar={<div data-region="left-sidebar" className="relative flex h-full flex-col justify-end"><SidebarOneListFoot /></div>}
          mainContent={<WorkspaceContentLayout titlebarSlot={null} mainPanel={null} />} />
      </WorkspaceLayoutContextProvider></SessionLocalizationProvider>
      <MeHost onTabChange={() => {}} pendingContactsCount={0} />
    </div>, { auth });
  harness.container.querySelector('[data-notification-slot]')!.innerHTML = '<button style="width:32px;height:32px">🔔</button>';
  const foot = harness.container.querySelector<HTMLElement>('[data-sidebar-foot]')!;
  // My menu is drawn into the slot after the foot is; its update button listens from then on.
  await vi.waitFor(() => expect(foot.querySelector('[data-testid="sidebar-organization"]')).not.toBeNull());
  await act(async () => {
    window.dispatchEvent(new CustomEvent(UI_EVENTS.updateStatus, { detail: { status: 'downloaded', updateInfo: { version: '99.0.0' }, revision: 1 } }));
  });
  await vi.waitFor(() => expect(foot.querySelectorAll('button')).toHaveLength(6));

  const row = foot.getBoundingClientRect();
  expect(Math.round(row.width)).toBe(SIDEBAR_MIN_WIDTH_PX);
  // What is drawn of each, in row order: my avatar's face (it does not shrink with its button), then every other button.
  const [trigger, ...others] = [...foot.querySelectorAll<HTMLElement>('button')];
  const drawn = [trigger.querySelector<HTMLElement>(':scope > .relative')!, ...others].map((element) => element.getBoundingClientRect())
    .sort((a, b) => a.left - b.left);
  const places = drawn.map((box) => `${Math.round(box.left)}–${Math.round(box.right)}`).join(' ');
  expect(drawn.every((box, i) => i === 0 || box.left >= drawn[i - 1].right - 0.5), `side by side (${places})`).toBe(true);
  expect(drawn[0].left, places).toBeGreaterThanOrEqual(row.left);
  expect(drawn.at(-1)!.right, places).toBeLessThanOrEqual(row.right);
});
