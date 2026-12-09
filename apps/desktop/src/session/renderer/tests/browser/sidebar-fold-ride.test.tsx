/**
 * @@@onto-rail — the controls the sidebar keeps on its rail (the bell) ride a fold from its first
 * frame to its last, either way: in every frame each is one element, fully opaque and inside the list's drawn edge, moving
 * one way toward where it lands, and the landing (where the rows take the other layout) moves none of them.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { WorkspaceLayout, WorkspaceContentLayout } from '@renderer/lib/layout/workspace-layout';
import { SIDEBAR_MIN_WIDTH_PX, SIDEBAR_RAIL_PX, WorkspaceLayoutContextProvider, useWorkspaceLayoutContext } from '@renderer/lib/layout/layout-provider';
import { SidebarOneListFoot, SidebarOneListHead, SidebarOneListTop } from '@renderer/features/sidebar/sidebar-one-list-chrome';
import { SidebarConversationFilters } from '@renderer/features/sidebar/sidebar-conversation-filters';
import { useSidebarFilters } from '@/lib/sidebarChatsBridge';
import { sidebarFolds } from '@renderer/features/sidebar/sidebar-folds';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import '@/styles/tokens.css';
import '@/components/sessionpage/EmdashSessionFrame.css';
import '@/components/me/MeMenu.css';
import '@renderer/index.css';

vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }));
vi.mock('@renderer/lib/components/titlebar/shell-titlebar', async (original) => ({ ...(await original<object>()), ShellSidebarToggle: () => null }));
vi.mock('@renderer/features/settings/use-app-settings-key', () => ({ useAppSettingsKey: () => ({ settings: { state: 'loading' }, update: () => {} }) }));
vi.mock('@renderer/lib/layout/navigation-provider', () => ({ useNavigate: () => ({ navigate: () => {} }), useWorkspaceSlots: () => ({ pageView: 'home' }), isCurrentView: () => false }));
vi.mock('@renderer/lib/stores/app-state', () => ({ appState: { history: { canGoBack: false } } }));
vi.mock('@renderer/lib/components/nav-buttons', () => ({ navigateBack: () => {} }));
vi.mock('@renderer/features/sidebar/sidebar-search-trigger', () => ({ SidebarSearchTrigger: () => <button type="button" style={{ flexShrink: 0, width: 34, height: 34 }}>Search</button> }));

let harness: ReturnType<typeof createReactHarness>;
beforeEach(async () => { await page.viewport(1200, 800); localStorage.removeItem('gugu.taskpage.sidebarWidth'); });
afterEach(() => { harness?.cleanup(); sidebarFolds.clear(); });

function TestToggle() {
  const { toggleLeft } = useWorkspaceLayoutContext();
  return <button data-testid="test-toggle-sidebar" onClick={toggleLeft}>Toggle sidebar</button>;
}

function Column() {
  const { isLeftOpen } = useWorkspaceLayoutContext();
  return (
    <div data-region="left-sidebar" className="relative flex h-full flex-col">
      <SidebarOneListHead />
      <div className="flex min-h-0 flex-1 flex-col"><SidebarOneListTop collapsed={!isLeftOpen} onCreateAgent={() => {}} /></div>
      <SidebarOneListFoot />
    </div>
  );
}

/** What the account shell draws into the foot's slots: my avatar's button (MeMenu) and the bell (an md IconButton). */
function fillShellSlots(root: HTMLElement) {
  const bell = root.querySelector<HTMLElement>('[data-notification-slot]')!;
  bell.innerHTML = '<button class="gg-icon-btn" data-size="md" data-testid="notification-toggle" style="width:32px;height:32px">🔔</button>';
  // 36 + 4 around it, open and on the rail (MeMenu.css).
  const me = root.querySelector<HTMLElement>('[data-me-slot]')!;
  me.innerHTML = '<div data-fake-me="" style="height:44px;width:44px"></div>';
}

const CONTROLS = { plus: '[data-testid="sidebar-create-menu"]', bell: '[data-testid="notification-toggle"]' } as const;
type Name = keyof typeof CONTROLS;
interface Sample { x: number; y: number; opacity: number; inside: boolean; node: number }

/** How opaque an element is drawn: its own opacity times every ancestor's. */
function drawnOpacity(element: Element | null): number {
  let opacity = 1;
  for (let at = element; at; at = at.parentElement) opacity *= Number(getComputedStyle(at).opacity);
  return opacity;
}

const nodeIds = new WeakMap<Element, number>();
let nextNode = 1;
const nodeId = (element: Element) => { if (!nodeIds.has(element)) nodeIds.set(element, nextNode++); return nodeIds.get(element)!; };

function sample(shell: HTMLElement): { edge: number; controls: Record<Name, Sample | null> } {
  const slot = shell.querySelector<HTMLElement>('[data-panel-slot]')!.getBoundingClientRect();
  const controls = {} as Record<Name, Sample | null>;
  for (const name of Object.keys(CONTROLS) as Name[]) {
    const element = shell.querySelector<HTMLElement>(CONTROLS[name]);
    if (!element) { controls[name] = null; continue; }
    const box = element.getBoundingClientRect();
    controls[name] = { x: box.left - slot.left, y: box.top - slot.top, opacity: drawnOpacity(element), inside: box.right <= slot.right + 0.5 && box.left >= slot.left - 0.5, node: nodeId(element) };
  }
  return { edge: slot.width, controls };
}

/**
 * From the click until the list's edge has been still for 10 frames, each read as it is drawn: in a resize observer of the
 * list's slot made after the layout's own (observers run in the order they were made), so after the followers have been
 * written for that frame and before anything a later task would change (a render scheduled by the flip of the rows'
 * layout, if it were not flushed in the same task).
 */
async function foldFrames(shell: HTMLElement) {
  const before = sample(shell);
  const started = performance.now();
  const frames: (ReturnType<typeof sample> & { t: number })[] = [];
  const drawn = new ResizeObserver(() => frames.push({ ...sample(shell), t: Math.round(performance.now() - started) }));
  drawn.observe(shell.querySelector<HTMLElement>('[data-panel-slot]')!);
  await new Promise(requestAnimationFrame);
  frames.length = 0;
  await userEvent.click(shell.querySelector<HTMLElement>('[data-testid="test-toggle-sidebar"]')!);
  let still = 0, last = before.edge;
  while (still < 10) {
    await new Promise(requestAnimationFrame);
    const edge = shell.querySelector<HTMLElement>('[data-panel-slot]')!.getBoundingClientRect().width;
    still = Math.abs(edge - last) < 0.01 ? still + 1 : 0;
    last = edge;
  }
  drawn.disconnect();
  // A frame after the last resize: what the landing left once every render has run.
  frames.push({ ...sample(shell), t: Math.round(performance.now() - started) });
  return { before, frames };
}

it('the plus and bell ride a fold from the first frame, either way, and land without a jump', async () => {
  harness = createReactHarness();
  await harness.render(
    <div className="gugu-skin emlight" style={{ position: 'fixed', inset: 0 }}>
      <SessionLocalizationProvider><WorkspaceLayoutContextProvider>
        <WorkspaceLayout leftSidebar={<Column />} mainContent={<WorkspaceContentLayout titlebarSlot={null} mainPanel={<TestToggle />} />} />
      </WorkspaceLayoutContextProvider></SessionLocalizationProvider>
    </div>
  );
  const shell = harness.container.querySelector<HTMLElement>('[data-workspace-shell]')!;
  fillShellSlots(shell);
  const folds = [];
  for (const direction of ['collapse', 'expand'] as const) folds.push({ direction, ...(await foldFrames(shell)) });
  for (const { direction, before, frames } of folds) {
    for (const name of Object.keys(CONTROLS) as Name[]) {
      const seen = [before.controls[name], ...frames.map((frame) => frame.controls[name])];
      expect(seen.every(Boolean), `${direction} ${name}: there in every frame`).toBe(true);
      const at = seen as Sample[];
      expect(new Set(at.map((s) => s.node)).size, `${direction} ${name}: one element the whole way`).toBe(1);
      expect(at.every((s) => s.opacity > 0.99), `${direction} ${name}: opaque in every frame (${at.map((s) => s.opacity.toFixed(2)).join(',')})`).toBe(true);
      expect(at.every((s) => s.inside), `${direction} ${name}: inside the list's edge in every frame`).toBe(true);
      // One way: each frame's step goes the way of the whole move, and the frame where the rows take the other layout is no
      // bigger a step than its neighbours (no jump at the landing).
      const xs = at.map((s) => s.x);
      const way = Math.sign(xs.at(-1)! - xs[0]);
      expect(xs.every((x, i) => i === 0 || (x - xs[i - 1]) * way >= -0.5), `${direction} ${name}: x moves one way (${xs.map(Math.round).join(',')})`).toBe(true);
      expect(frames.findIndex((frame) => Math.abs(frame.controls[name]!.x - before.controls[name]!.x) > 0.5), `${direction} ${name}: moves in the first frames`).toBeLessThan(3);
    }
  }
});

function FilterProbe() {
  const filters = useSidebarFilters();
  return <output data-testid="sidebar-filter-state">{JSON.stringify(filters)}</output>;
}

it('opens the Messages menu and restores its default label when all filters are cleared', async () => {
  harness = createReactHarness();
  await harness.render(<SessionLocalizationProvider><SidebarConversationFilters /><FilterProbe /></SessionLocalizationProvider>);
  const state = () => JSON.parse(page.getByTestId('sidebar-filter-state').element().textContent!);
  const messages = page.getByRole('button', { name: /^(Messages|消息)$/ });
  const trigger = page.getByRole('button', { name: /^(Conversation filters|会话筛选)$/ });
  const option = (name: RegExp) => page.getByRole('menuitemcheckbox', { name });
  const remove = (name: string) => page.getByRole('button', { name: new RegExp(`(?:Remove|取消).*(?:${name})`) });
  expect(state()).toEqual([]);
  expect(page.getByRole('button').elements()).toHaveLength(1);
  await messages.getByText(/^(Messages|消息)$/).hover();
  await option(/@Me|@我/).click();
  await expect.element(messages).not.toBeInTheDocument();
  await expect.element(trigger).toBeVisible();
  await expect.element(remove('@Me|@我')).toBeVisible();
  await option(/Unread|未读/).click();
  await expect.element(remove('Unread|未读')).toBeVisible();
  await option(/Group chats|群聊/).click();
  await option(/Agent chats|Agent 单聊/).click();
  expect(state()).toEqual(['mentions', 'unread', 'group', 'agent']);
  await userEvent.keyboard('{Escape}');
  await remove('Group chats|群聊').click();
  await remove('Agent chats|Agent 单聊').click();
  await remove('Unread|未读').click();
  await remove('@Me|@我').click();
  expect(state()).toEqual([]);
  expect(page.getByRole('button').elements()).toHaveLength(1);
  await expect.element(messages).toBeVisible();
  await messages.getByText(/^(Messages|消息)$/).click();
  await expect.element(option(/Unread|未读/)).toBeVisible();
});

it('never paints the filter chips while their row is shorter than its intrinsic height', async () => {
  harness = createReactHarness();
  let layout!: ReturnType<typeof useWorkspaceLayoutContext>;
  function Probe() {
    layout = useWorkspaceLayoutContext();
    return null;
  }
  await harness.render(
    <div className="gugu-skin emlight" style={{ position: 'fixed', inset: 0 }}>
      <SessionLocalizationProvider><WorkspaceLayoutContextProvider>
        <WorkspaceLayout leftSidebar={<SidebarConversationFilters />} mainContent={<Probe />} />
      </WorkspaceLayoutContextProvider></SessionLocalizationProvider>
    </div>
  );
  const filters = harness.container.querySelector<HTMLElement>('[data-sidebar-filters]')!;
  const controls = filters.firstElementChild!.firstElementChild!;
  const clippedWhileVisible: number[] = [];
  const frames = [0, 0.001, 0.499, 0.5, 0.501, ...Array.from({ length: 101 }, (_, index) => index / 100), 0.999, 1].sort((a, b) => a - b);
  for (const progress of [...frames, ...frames.toReversed()]) {
    layout.dragLeftEdge(SIDEBAR_RAIL_PX + progress * (SIDEBAR_MIN_WIDTH_PX - SIDEBAR_RAIL_PX), SIDEBAR_MIN_WIDTH_PX);
    const rowHeight = filters.getBoundingClientRect().height;
    const fullHeight = controls.getBoundingClientRect().height;
    const opacity = Number(getComputedStyle(filters).opacity);
    if (rowHeight < fullHeight - 0.1 && opacity > 0) clippedWhileVisible.push(progress);
  }
  expect(clippedWhileVisible).toEqual([]);
});
