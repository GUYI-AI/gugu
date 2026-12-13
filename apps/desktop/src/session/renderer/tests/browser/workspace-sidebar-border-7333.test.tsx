import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { LeftSidebar } from '@renderer/features/sidebar/left-sidebar';
import { WorkspaceLayout } from '@renderer/lib/layout/workspace-layout';
import { WorkspaceLayoutContextProvider } from '@renderer/lib/layout/layout-provider';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import '@/styles/tokens.css';
import '@renderer/index.css';

// Keep both real layout layers: the production sidebar adds its own border beneath
// WorkspaceLayout. Replace only data/services and list contents unrelated to that edge.
vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }));
vi.mock('@renderer/features/sessions/stores/session-agent-bindings', () => ({ sessionAgentBindings: { start: () => {} } }));
vi.mock('@renderer/features/remote-hosts/remote-hosts-store', () => ({ remoteHostsStore: { start: () => {} } }));
vi.mock('@/lib/shellIdentity', async (original) => ({ ...(await original<object>()), useShellIdentity: () => null }));
vi.mock('@renderer/features/settings/use-app-settings-key', async () => { const { fakeAppSettings } = await import('../../../../../../../tests/support/appSettingsDouble'); return { useAppSettingsKey: () => fakeAppSettings({}) } });
vi.mock('@renderer/lib/layout/navigation-provider', () => ({ useNavigate: () => ({ navigate: () => {} }), useWorkspaceSlots: () => ({ currentView: 'home', pageView: 'home' }), isCurrentView: (current: string, view: string) => current === view, useParams: () => ({ params: {}, setParams: () => {} }) }));
vi.mock('@renderer/lib/stores/app-state', () => ({ appState: { history: { canGoBack: false }, projects: { projects: new Map(), ensureMounted: vi.fn() }, navigation: { currentViewId: 'home', viewParamsStore: {} } }, sidebarStore: { joinedGroups: [], setRetiredAssistantId: () => {}, setAssistantHomeProjectId: () => {}, setAgentNameOnHoverEnabled: () => {} } }));
// Modules app-state's construction loads read the singleton through app-state-ref: route it to the stand-in above.
vi.mock('@renderer/lib/stores/app-state-ref', async () => {
  const actual = await import('@renderer/lib/stores/app-state');
  return { appState: actual.appState, sidebarStore: actual.sidebarStore, bindAppState: () => {} };
});
vi.mock('@renderer/features/sidebar/session-keyboard-nav', () => ({ sessionKeyboardNav: { cursor: null, syncCursorFromPointer: () => {} } }));
vi.mock('@renderer/features/sidebar/sidebar-one-list', () => ({ SidebarOneList: () => null }));
vi.mock('@renderer/features/sidebar/sidebar-one-list-empty', () => ({ SidebarOneListEmpty: () => null }));
vi.mock('@renderer/features/sidebar/inner-sidebar', async () => {
  const { observable } = await import('mobx');
  return { innerSidebarChat: observable.box(null, { deep: false }) };
});
vi.mock('@renderer/features/sidebar/sidebar-search-trigger', () => ({ SidebarSearchTrigger: () => null }));
vi.mock('@renderer/features/sidebar/sidebar-space', () => ({ SidebarSpace: () => null }));
vi.mock('@renderer/lib/components/titlebar/shell-titlebar', () => ({ ShellSidebarToggle: () => null }));
vi.mock('@renderer/lib/components/nav-buttons', () => ({ navigateBack: () => {} }));
vi.mock('@/hooks/useNativeConversationChat', () => ({ useNativeConversationChat: () => null }));

let harness: ReturnType<typeof createReactHarness>;
afterEach(() => {
  harness?.cleanup();
  localStorage.removeItem('gugu.taskpage.sidebarWidth');
  delete document.documentElement.dataset.windowMaterial;
  delete document.documentElement.dataset.theme;
});

it('the actual project sidebar has no full-height border behind the inset reading surface, while its resize target remains', async () => {
  await page.viewport(1000, 700);
  localStorage.removeItem('gugu.taskpage.sidebarWidth');
  document.documentElement.dataset.theme = 'light';
  document.documentElement.dataset.windowMaterial = 'opaque';
  harness = createReactHarness();
  await harness.render(<div className="gugu-skin emlight" style={{ position: 'fixed', inset: 0 }}>
    <SessionLocalizationProvider><WorkspaceLayoutContextProvider>
      <WorkspaceLayout leftSidebar={<LeftSidebar />} mainContent={<div>reading surface</div>} />
    </WorkspaceLayoutContextProvider></SessionLocalizationProvider>
  </div>);
  const sidebar = harness.container.querySelector<HTMLElement>('[data-region="left-sidebar"]')!;
  const surface = harness.container.querySelector<HTMLElement>('[data-workspace-content-surface]')!;
  expect(sidebar, 'the real inner sidebar must be present').not.toBeNull();
  expect(sidebar.getBoundingClientRect().height).toBe(700);
  expect(sidebar.getBoundingClientRect().width).toBe(236);
  expect(getComputedStyle(sidebar).borderInlineEndWidth).toBe('0px');
  expect(surface.getBoundingClientRect().top - sidebar.getBoundingClientRect().top).toBe(5);
  expect(sidebar.getBoundingClientRect().bottom - surface.getBoundingClientRect().bottom).toBe(5);
  const resize = harness.container.querySelector<HTMLElement>('[data-panel-resize-handle]')!;
  expect(resize.getAttribute('role')).toBe('separator');
  const target = resize.getBoundingClientRect();
  expect(target.width).toBe(16);
  expect(resize.tabIndex).toBe(0);

  await userEvent.hover(resize);
  const tint = resize.querySelector<HTMLElement>('[data-panel-resize-indicator]')!;
  await expect.poll(() => getComputedStyle(tint).opacity).toBe('1');
  const strip = tint.getBoundingClientRect();
  expect(strip.width).toBe(4);
  expect(strip.left + strip.width / 2).toBeCloseTo(sidebar.getBoundingClientRect().right);
  for (const x of [target.left + 1, target.right - 1]) {
    expect(document.elementFromPoint(x, target.top + target.height / 2)).toBe(resize);
  }
  // The list keeps its own last pixels: its scrollbar is drawn there, and a drag on it scrolls the list.
  const edge = sidebar.getBoundingClientRect().right;
  for (const x of [edge - 3.5, edge - 1]) expect(sidebar.contains(document.elementFromPoint(x, target.top + target.height / 2))).toBe(true);
  expect(target.left).toBeCloseTo(edge);
});
