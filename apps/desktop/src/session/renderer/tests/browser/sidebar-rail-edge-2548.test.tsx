// GUYI-AI/gugu#2548: the one-list sidebar collapsed to its rail (界面减法: the window's leftmost column, no icon rail beside
// it): the rail is painted over its whole occupied width in one colour, the reading surface starts right at its edge, and
// that edge is the same one the expanded sidebar has. The fold button is in the top band when expanded,
// and on the avatars' axis under the macOS traffic lights when collapsed.
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { LeftSidebar } from '@renderer/features/sidebar/left-sidebar';
import { WorkspaceLayout } from '@renderer/lib/layout/workspace-layout';
import { SIDEBAR_RAIL_PX, WorkspaceLayoutContextProvider, useWorkspaceLayoutContext } from '@renderer/lib/layout/layout-provider';
import { sidebarFolds } from '@renderer/features/sidebar/sidebar-folds';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import '@/styles/tokens.css';
import '@/components/sessionpage/EmdashSessionFrame.css';
import '@/components/Sidebar.css';
import '@renderer/index.css';

// Real layout layers and stylesheets; data, services and the list's rows (drawn by the shell) replaced.
vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }));
vi.mock('@renderer/features/sessions/stores/session-agent-bindings', () => ({ sessionAgentBindings: { start: () => {}, bindingFor: () => undefined } }));
vi.mock('@renderer/features/remote-hosts/remote-hosts-store', () => ({ remoteHostsStore: { start: () => {} } }));
vi.mock('@/lib/shellIdentity', async (original) => ({ ...(await original<object>()), useShellIdentity: () => null }));
vi.mock('@renderer/features/settings/use-app-settings-key', async () => { const { fakeAppSettings } = await import('../../../../../../../tests/support/appSettingsDouble'); return { useAppSettingsKey: (key: string) => fakeAppSettings(key === 'interface' ? { sidebarIntro: 'ended' } : {}) } });
vi.mock('@renderer/lib/layout/navigation-provider', () => ({ useNavigate: () => ({ navigate: () => {} }), useWorkspaceSlots: () => ({ currentView: 'session-history', pageView: 'session-history' }), isCurrentView: (current: string, view: string) => current === view, useParams: () => ({ params: {}, setParams: () => {} }) }));
vi.mock('@renderer/lib/stores/app-state', () => ({ appState: { history: { canGoBack: false }, projects: { projects: new Map(), ensureMounted: vi.fn() }, navigation: { currentViewId: 'session-history', viewParamsStore: {}, revalidate: () => {} } }, sidebarStore: { joinedGroups: [], setRetiredAssistantId: () => {}, setAssistantHomeProjectId: () => {}, setAgentNameOnHoverEnabled: () => {} } }));
// Modules app-state's construction loads read the singleton through app-state-ref: route it to the stand-in above.
vi.mock('@renderer/lib/stores/app-state-ref', async () => {
  const actual = await import('@renderer/lib/stores/app-state');
  return { appState: actual.appState, sidebarStore: actual.sidebarStore, bindAppState: () => {} };
});
vi.mock('@renderer/features/sidebar/session-keyboard-nav', () => ({ sessionKeyboardNav: { cursor: null, syncCursorFromPointer: () => {} } }));
// One stand-in row with a 40px avatar where the list's first row draws it, for the avatar case only (rowsDouble.avatar).
const rowsDouble = vi.hoisted(() => ({ avatar: false }));
vi.mock('@renderer/features/sidebar/sidebar-one-list', () => ({ SidebarOneList: () => (rowsDouble.avatar
  ? <div className="gg-list-row"><span data-testid="row-avatar" style={{ display: 'block', width: 40, height: 40, borderRadius: 20, background: '#a66' }} /></div>
  : null) }));
vi.mock('@renderer/features/sidebar/sidebar-one-list-empty', () => ({ SidebarOneListEmpty: () => null }));
vi.mock('@renderer/features/sidebar/inner-sidebar', async () => {
  const { observable } = await import('mobx');
  return { innerSidebarChat: observable.box(null, { deep: false }) };
});
vi.mock('@renderer/features/global-search/search-session', () => ({ openGlobalSearch: () => {} }));
vi.mock('@renderer/lib/components/titlebar/shell-titlebar', () => ({ ShellSidebarToggle: () => null }));
vi.mock('@renderer/lib/components/nav-buttons', () => ({ navigateBack: () => {} }));
vi.mock('@/hooks/useNativeConversationChat', () => ({ useNativeConversationChat: () => null }));

let harness: ReturnType<typeof createReactHarness>;
afterEach(() => {
  harness?.cleanup();
  sidebarFolds.clear(); // a fold is stored state: it must not be the next test's start
  delete document.documentElement.dataset.windowMaterial;
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.platform;
});

/** The colour on screen at a point: the first non-transparent background from the topmost element up. */
function paintedAt(x: number, y: number): string {
  for (let element: Element | null = document.elementFromPoint(x, y); element; element = element.parentElement) {
    const color = getComputedStyle(element).backgroundColor;
    if (color !== 'rgba(0, 0, 0, 0)' && color !== 'transparent') return color;
  }
  return 'none';
}

const surfaceEdge = (surface: HTMLElement) => {
  const style = getComputedStyle(surface);
  return { radius: style.borderTopLeftRadius, shadow: style.boxShadow, margin: style.marginLeft, border: style.borderLeftWidth };
};

function TestToggle() {
  const { toggleLeft } = useWorkspaceLayoutContext();
  return <button data-testid="test-toggle-sidebar" onClick={toggleLeft}>Toggle sidebar</button>;
}

function dragSidebarEdge(offset: number, delta: number, whileDragging?: () => void, release: 'pointerup' | 'pointermove' | 'move-after-lost-capture' = 'pointerup') {
  const handle = document.querySelector<HTMLElement>('[data-sidebar-resize-handle]')!;
  const box = handle.getBoundingClientRect();
  const start = box.left + box.width / 2 + offset;
  const y = box.top + box.height / 2;
  expect(document.elementFromPoint(start, y)).toBe(handle);
  const dispatch = (type: string, clientX: number, buttons: number, target: EventTarget = handle) => target.dispatchEvent(new PointerEvent(type, {
    bubbles: true, pointerId: 1, pointerType: 'mouse', button: 0, buttons, clientX, clientY: y,
  }));
  dispatch('pointerdown', start, 1);
  if (release === 'move-after-lost-capture') {
    dispatch('pointermove', start + 16, 1);
    dispatch('lostpointercapture', start + 16, 0);
    dispatch('pointermove', start + delta, 1, document.body);
  } else {
    dispatch('pointermove', start + delta, 1);
  }
  whileDragging?.();
  if (release === 'pointermove') dispatch('pointermove', start, 0, document.body);
  else dispatch('pointerup', start + delta, 0, document.body);
}

it('collapsed, the rail is one colour over its whole width and meets the surface with the expanded edge', async () => {
  await page.viewport(1000, 700);
  document.documentElement.dataset.theme = 'light';
  document.documentElement.dataset.windowMaterial = 'opaque';
  // The macOS window: its traffic lights sit at the top-left, over the list's top band.
  document.documentElement.dataset.platform = 'mac';
  harness = createReactHarness();
  // MainLayout's desktop shell: the workspace that paints --shell-bg (layouts/MainLayout.tsx).
  await harness.render(
    <div data-desktop-shell="" data-gugu-shell-phase="active" style={{ display: 'flex', width: '100vw', height: '100vh', background: 'var(--shell-bg)' }}>
      <div style={{ flex: 1, minWidth: 0, position: 'relative', overflow: 'hidden', display: 'flex', borderRadius: 'var(--radius-page)', background: 'var(--shell-bg)' }}>
        <div className="gg-session-frame">
          <div className="gg-session-frame-host">
            <div className="gugu-skin emlight" style={{ height: '100%' }}>
              <SessionLocalizationProvider>
                <WorkspaceLayoutContextProvider>
                  <WorkspaceLayout leftSidebar={<LeftSidebar />} mainContent={<div className="h-full bg-background"><TestToggle /></div>} />
                </WorkspaceLayoutContextProvider>
              </SessionLocalizationProvider>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
  const aside = document.querySelector<HTMLElement>('[data-workspace-left-panel]')!;
  const surface = document.querySelector<HTMLElement>('[data-workspace-content-surface]')!;
  const expandedEdge = surfaceEdge(surface);
  const scheduled = document.querySelector<HTMLElement>('[data-testid="sidebar-scheduled"]')!;
  const history = document.querySelector<HTMLElement>('[data-testid="sidebar-session-history"]')!;
  const search = document.querySelector<HTMLElement>('[data-testid="sidebar-search-trigger"]')!;
  const lights = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--titlebar-traffic-lights-width'));
  expect(lights, 'the mac tokens must be present').toBeGreaterThan(0);
  const inset = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--desktop-surface-inset'));
  expect(inset, 'the desktop shell tokens must be present').toBeGreaterThan(0);
  const panel = aside.getBoundingClientRect();
  const searchBox = search.getBoundingClientRect();
  const createBox = aside.querySelector('[data-testid="sidebar-create-agent"]')!.getBoundingClientRect();
  const plusBox = aside.querySelector('[data-testid="sidebar-create-menu"]')!.getBoundingClientRect();
  expect(createBox.right).toBeLessThan(searchBox.left);
  expect(searchBox.right).toBeCloseTo(plusBox.left);
  expect(searchBox.top + searchBox.height / 2).toBeCloseTo(plusBox.top + plusBox.height / 2);
  expect(document.querySelector('[data-testid="sidebar-fold"]')).toBeNull();
  expect(document.querySelector('[data-sidebar-resize-handle]')!.getBoundingClientRect().width).toBe(16);
  expect(history.getBoundingClientRect().left - scheduled.getBoundingClientRect().right).toBe(4);
  const foot = document.querySelector<HTMLElement>('[data-sidebar-foot]')!;
  expect(foot.contains(history)).toBe(true);
  expect(document.querySelector('[data-region="sidebar-scroll"]')!.getBoundingClientRect().bottom).toBeLessThanOrEqual(foot.getBoundingClientRect().top);

  const filters = aside.querySelector<HTMLElement>('[data-sidebar-filters]')!;
  const scroll = aside.querySelector<HTMLElement>('[data-region="sidebar-scroll"]')!;
  const openFilterHeight = filters.getBoundingClientRect().height;
  const openListTop = scroll.getBoundingClientRect().top;
  dragSidebarEdge(-6, 120 - panel.width, () => {
    const height = filters.getBoundingClientRect().height;
    expect(height).toBeGreaterThan(0);
    expect(height).toBeLessThan(openFilterHeight);
    expect(Number(filters.style.opacity)).toBeLessThan(1);
    expect(openListTop - scroll.getBoundingClientRect().top).toBeCloseTo(openFilterHeight - height);
  }, 'pointermove');
  // Wait for the rail's animation to land as well as its expanded-only controls to leave.
  await expect.poll(() => aside.getBoundingClientRect().width, { timeout: 3000 }).toBe(SIDEBAR_RAIL_PX);
  expect(search.closest('[inert]')).not.toBeNull();
  expect(search.parentElement!.style.opacity).toBe('0');
  for (const testId of ['sidebar-scheduled', 'sidebar-session-history']) expect(document.querySelector(`[data-testid="${testId}"]`)).toBeNull();

  const rail = aside.getBoundingClientRect();
  expect(rail.width).toBeGreaterThan(lights);
  await expect.poll(() => aside.querySelector('[data-sidebar-filters]')).toBeNull();
  expect(openListTop - scroll.getBoundingClientRect().top).toBeCloseTo(openFilterHeight);
  const railPlus = aside.querySelector('[data-testid="sidebar-create-menu"]')!.getBoundingClientRect();
  expect(railPlus.left + railPlus.width / 2).toBeCloseTo(rail.left + rail.width / 2);
  expect(railPlus.top).toBeCloseTo(plusBox.top);
  expect(railPlus.bottom).toBeLessThanOrEqual(scroll.getBoundingClientRect().top);

  for (const layer of [aside.closest('[data-panel-slot]')!, document.querySelector('[data-region="left-sidebar"]')!]) {
    const box = layer.getBoundingClientRect();
    expect([box.left, box.width]).toEqual([rail.left, rail.width]);
  }
  expect(surface.getBoundingClientRect().left).toBe(rail.right);
  const y = rail.top + rail.height / 2;
  // The rail's own colour from its left edge to the last pixel before the surface: no band of another colour.
  const railColor = paintedAt(rail.left + 4, y);
  for (const x of [rail.left + 34, rail.right - 12, rail.right - 3]) expect(paintedAt(x, y)).toBe(railColor);
  expect(surfaceEdge(surface)).toEqual(expandedEdge);
  dragSidebarEdge(6, 150, undefined, 'move-after-lost-capture');
  await expect.poll(() => aside.getBoundingClientRect().width, { timeout: 3000 }).toBeGreaterThan(200);
  await expect.poll(() => aside.querySelector('[data-sidebar-filters]')).not.toBeNull();

  const handle = document.querySelector<HTMLElement>('[data-sidebar-resize-handle]')!;
  handle.focus();
  await userEvent.keyboard('{Enter}');
  await expect.poll(() => aside.getBoundingClientRect().width).toBe(SIDEBAR_RAIL_PX);
  expect(document.activeElement).toBe(handle);
  await userEvent.keyboard('{Enter}');
  await expect.poll(() => aside.getBoundingClientRect().width).toBeGreaterThan(200);
});

// A fold moves the names, the head's buttons and the top row each frame. A custom property written for that on the sidebar's
// layer is inherited by every element under it, so the whole list restyled each frame (~37k elements with the rows mounted),
// read or not. Each moving element gets its own style instead, and the names fade as one mask on the scroll box.
it('a fold writes no custom property and swaps no class: the names fade as one mask on the scroll box', async () => {
  await page.viewport(1000, 700);
  harness = createReactHarness();
  await harness.render(
    <SessionLocalizationProvider>
      <WorkspaceLayoutContextProvider>
        <WorkspaceLayout leftSidebar={<LeftSidebar />} mainContent={<div className="h-full"><TestToggle /></div>} />
      </WorkspaceLayoutContextProvider>
    </SessionLocalizationProvider>
  );
  const aside = document.querySelector<HTMLElement>('[data-workspace-left-panel]')!;
  const scroll = document.querySelector<HTMLElement>('[data-region="sidebar-scroll"]')!;
  expect(scroll.style.maskImage).toBe('');
  const written: string[] = [];
  const masks: string[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      const style = (record.target as HTMLElement).style;
      for (let index = 0; index < style.length; index++) if (style[index].startsWith('--')) written.push(style[index]);
      if (record.target === scroll && scroll.style.maskImage) masks.push(scroll.style.maskImage);
    }
  });
  observer.observe(aside, { subtree: true, attributes: true, attributeFilter: ['style'] });
  const sidebar = document.querySelector<HTMLElement>('[data-region="left-sidebar"]')!;
  const listClasses = sidebar.className;
  // A row's trailing slot as ChatListPanel draws it (the rows themselves are stubbed here): the muted bell; the count is on
  // the avatar (AvatarUnread), not here.
  const trailing = document.createElement('span');
  trailing.className = 'gg-list-row-trailing';
  trailing.innerHTML = '<span class="gg-chat-row-muted">bell</span><span>other</span>';
  scroll.append(trailing);
  document.querySelector<HTMLElement>('[data-testid="test-toggle-sidebar"]')!.click();
  await expect.poll(() => aside.getBoundingClientRect().width, { timeout: 3000 }).toBe(SIDEBAR_RAIL_PX);
  observer.disconnect();
  expect([...new Set(written)]).toEqual([]);
  // The rail is the attribute alone under fixed rules: a class swap there restyled every row (rules ending in `*`, and an
  // inherited pointer-events on every row body).
  await expect.poll(() => sidebar.hasAttribute('data-sidebar-rail'), { timeout: 1000 }).toBe(true);
  expect(sidebar.className).toBe(listClasses);
  // The rule ends in the bell's own class; ❌ by tag (a span rule restyled every span in the rows).
  const [bell, other] = [...trailing.children].map((child) => getComputedStyle(child).display);
  expect([bell, other]).toEqual(['none', 'block']);
  // The avatars' column stays; right of it the names' opacity, 0 on the rail.
  expect(masks.length).toBeGreaterThan(2);
  expect(scroll.style.maskImage).toMatch(/^linear-gradient\(to right, black 64px, color-mix\(in srgb, black 0(?:\.0+)?%, transparent\) 64px\)/);
  expect(getComputedStyle(document.querySelector('[data-testid="sidebar-create-agent"]')!.closest('[inert]')!).opacity).toBe('0');
  document.querySelector<HTMLElement>('[data-testid="test-toggle-sidebar"]')!.click();
  await expect.poll(() => aside.getBoundingClientRect().width, { timeout: 3000 }).toBeGreaterThan(200);
  await expect.poll(() => scroll.style.maskImage, { timeout: 3000 }).toBe('');
});

// The rows move left through the fold (the gutter 14 → 8). The names' mask edge moves with them: had it stayed at the open
// layout's 70, the first pixels of every name sat left of it, at full opacity, beside the avatars until the rail landed.
it('through a fold the names\' mask edge moves with the rows, so no name shows left of it', async () => {
  await page.viewport(1000, 700);
  harness = createReactHarness();
  await harness.render(
    <SessionLocalizationProvider>
      <WorkspaceLayoutContextProvider>
        <WorkspaceLayout leftSidebar={<LeftSidebar />} mainContent={<div className="h-full"><TestToggle /></div>} />
      </WorkspaceLayoutContextProvider>
    </SessionLocalizationProvider>
  );
  const aside = document.querySelector<HTMLElement>('[data-workspace-left-panel]')!;
  const scroll = document.querySelector<HTMLElement>('[data-region="sidebar-scroll"]')!;
  const rows = scroll.firstElementChild as HTMLElement;
  const sidebar = document.querySelector<HTMLElement>('[data-region="left-sidebar"]')!;
  // Each frame as painted: where the mask turns to the names' opacity, and how far the rows are moved left. The elements
  // are this render's; the next frame is cancelled before the test returns, so no sample runs after the sidebar unmounts.
  const frames: { edge: number; shift: number; rail: boolean }[] = [];
  let pending = 0;
  const sample = () => {
    const edge = /^linear-gradient\(to right, black ([\d.]+)px/.exec(scroll.style.maskImage)?.[1];
    const shift = /translateX\((-?[\d.]+)px/.exec(rows.style.transform)?.[1];
    if (edge !== undefined) frames.push({ edge: Number(edge), shift: Number(shift ?? 0), rail: sidebar.hasAttribute('data-sidebar-rail') });
    pending = requestAnimationFrame(sample);
  };
  pending = requestAnimationFrame(sample);
  try {
    document.querySelector<HTMLElement>('[data-testid="test-toggle-sidebar"]')!.click();
    await expect.poll(() => aside.getBoundingClientRect().width, { timeout: 3000 }).toBe(SIDEBAR_RAIL_PX);
    await expect.poll(() => frames.some((sampled) => sampled.rail), { timeout: 1000 }).toBe(true);
  } finally {
    cancelAnimationFrame(pending);
  }
  const moving = frames.filter((frame) => !frame.rail && frame.shift < -0.1);
  expect(moving.length, 'frames with the rows moved left').toBeGreaterThan(2);
  // The names start 70px in (gutter 14 + padding 6 + avatar 40 + gap 10), moved right by the rows' shift.
  for (const frame of moving) expect(frame.edge).toBeCloseTo(70 + frame.shift, 1);
  for (const frame of frames.filter((frame) => frame.rail)) expect(frame.edge).toBe(64);
});

it('through a fold the first row\'s avatar is never clipped: in every frame its visible box is its own box', async () => {
  rowsDouble.avatar = true;
  try {
    await page.viewport(1000, 700);
    harness = createReactHarness();
    // The window's height, as the app gives it: the list's scroll box fills what is under the top rows.
    harness.container.style.height = '700px';
    await harness.render(
      <SessionLocalizationProvider>
        <WorkspaceLayoutContextProvider>
          <WorkspaceLayout leftSidebar={<LeftSidebar />} mainContent={<div className="h-full"><TestToggle /></div>} />
        </WorkspaceLayoutContextProvider>
      </SessionLocalizationProvider>
    );
    const aside = document.querySelector<HTMLElement>('[data-workspace-left-panel]')!;
    const scroll = document.querySelector<HTMLElement>('[data-region="sidebar-scroll"]')!;
    const avatar = document.querySelector<HTMLElement>('[data-testid="row-avatar"]')!;
    const sidebar = document.querySelector<HTMLElement>('[data-region="left-sidebar"]')!;
    // Each frame as painted: the avatar's box cut by the scroll box (it clips: overflow) and by the names' mask edge.
    const frames: { width: number; height: number; own: { width: number; height: number }; moving: boolean }[] = [];
    let pending = 0;
    const sample = () => {
      const a = avatar.getBoundingClientRect(), box = scroll.getBoundingClientRect();
      const edge = /^linear-gradient\(to right, black ([\d.]+)px/.exec(scroll.style.maskImage)?.[1];
      const right = Math.min(a.right, box.right, edge === undefined ? Infinity : box.left + Number(edge));
      frames.push({ width: right - Math.max(a.left, box.left), height: Math.min(a.bottom, box.bottom) - Math.max(a.top, box.top),
        own: { width: a.width, height: a.height }, moving: edge !== undefined && !sidebar.hasAttribute('data-sidebar-rail') });
      pending = requestAnimationFrame(sample);
    };
    pending = requestAnimationFrame(sample);
    try {
      document.querySelector<HTMLElement>('[data-testid="test-toggle-sidebar"]')!.click();
      await expect.poll(() => aside.getBoundingClientRect().width, { timeout: 3000 }).toBe(SIDEBAR_RAIL_PX);
    } finally {
      cancelAnimationFrame(pending);
    }
    expect(scroll.getBoundingClientRect().height, 'the scroll box has a height').toBeGreaterThan(200);
    expect(frames.filter((frame) => frame.moving).length, 'frames through the fold').toBeGreaterThan(2);
    for (const [i, frame] of frames.entries()) {
      expect(frame.width, `frame ${i}: visible width`).toBeCloseTo(frame.own.width, 1);
      expect(frame.height, `frame ${i}: visible height`).toBeCloseTo(frame.own.height, 1);
    }
  } finally {
    rowsDouble.avatar = false;
  }
});

it('the rail flips in the frame the list\'s layer takes the rail\'s width, both ways: one paint, ❌ a re-render after it', async () => {
  await page.viewport(1000, 700);
  harness = createReactHarness();
  await harness.render(
    <SessionLocalizationProvider>
      <WorkspaceLayoutContextProvider>
        <WorkspaceLayout leftSidebar={<LeftSidebar />} mainContent={<div className="h-full"><TestToggle /></div>} />
      </WorkspaceLayoutContextProvider>
    </SessionLocalizationProvider>
  );
  const slot = document.querySelector<HTMLElement>('[data-panel-slot="list"]')!;
  // The size the list is laid out at (panel-track writes it on the content box, the list's layer fills that).
  const content = document.querySelector<HTMLElement>('[data-workspace-left-panel]')!.parentElement!;
  const sidebar = document.querySelector<HTMLElement>('[data-region="left-sidebar"]')!;
  // One mutation batch is one task: the frame loop's writes land together, a React commit lands in a batch of its own.
  const batches: { width: string; rail: boolean; flipped: boolean }[] = [];
  const observer = new MutationObserver((records) => batches.push({
    width: content.style.width,
    rail: sidebar.hasAttribute('data-sidebar-rail'),
    flipped: records.some((record) => record.attributeName === 'data-sidebar-rail'),
  }));
  observer.observe(slot, { subtree: true, attributes: true, attributeFilter: ['style', 'data-sidebar-rail'] });
  for (const [direction, rail] of [['collapse', true], ['expand', false]] as const) {
    batches.length = 0;
    document.querySelector<HTMLElement>('[data-testid="test-toggle-sidebar"]')!.click();
    await expect.poll(() => sidebar.hasAttribute('data-sidebar-rail'), { timeout: 3000 }).toBe(rail);
    await new Promise(requestAnimationFrame);
    const flip = batches.findIndex((batch) => batch.flipped);
    const narrow = batches.findIndex((batch) => (batch.width === `${SIDEBAR_RAIL_PX}px`) === rail);
    expect(flip, `${direction}: ${batches.map((batch) => `${batch.width}${batch.rail ? ' rail' : ''}`).join(' | ')}`).toBe(narrow);
  }
  observer.disconnect();
});

// The bell is in the foot in both states (界面减法 #46): one bell, on the avatars' axis on the rail, above my avatar. Its list
// pops beside it (NeedsYouHost), so the rail needs no room for it.
it('collapsed, the bell is in the rail\'s foot above my avatar', async () => {
  await page.viewport(1000, 700);
  document.documentElement.dataset.theme = 'light';
  harness = createReactHarness();
  await harness.render(
    <div data-desktop-shell="" style={{ display: 'flex', width: '100vw', height: '100vh' }}>
      <div className="gugu-skin emlight" style={{ flex: 1, height: '100%' }}>
        <SessionLocalizationProvider>
          <WorkspaceLayoutContextProvider>
            <WorkspaceLayout leftSidebar={<LeftSidebar />} mainContent={<div className="h-full bg-background"><TestToggle /></div>} />
          </WorkspaceLayoutContextProvider>
        </SessionLocalizationProvider>
      </div>
    </div>
  );
  const aside = document.querySelector<HTMLElement>('[data-workspace-left-panel]')!;
  const fold = document.querySelector<HTMLElement>('[data-testid="test-toggle-sidebar"]')!;
  const bells = () => [...document.querySelectorAll<HTMLElement>('[data-notification-slot="toggle"]')];
  const foot = document.querySelector<HTMLElement>('[data-sidebar-foot]')!;
  expect(bells()).toHaveLength(1);
  expect(foot.contains(bells()[0])).toBe(true);

  fold.click();
  await expect.poll(() => aside.getBoundingClientRect().width, { timeout: 3000 }).toBe(SIDEBAR_RAIL_PX);
  expect(bells()).toHaveLength(1);
  const panel = aside.getBoundingClientRect();
  await expect.poll(() => foot.querySelector<HTMLElement>('[data-me-slot]')!.dataset.meSlot).toBe('rail');
  expect(bells()[0].getBoundingClientRect().bottom).toBeLessThanOrEqual(foot.querySelector<HTMLElement>('[data-me-slot]')!.getBoundingClientRect().top);
  await expect.poll(() => Math.round(bells()[0].getBoundingClientRect().left + bells()[0].getBoundingClientRect().width / 2 - panel.left)).toBe(SIDEBAR_RAIL_PX / 2);

});
