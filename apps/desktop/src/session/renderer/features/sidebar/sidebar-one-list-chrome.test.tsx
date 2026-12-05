// @vitest-environment jsdom
// GUYI-AI/gugu#2548 the head and the top of the sidebar as one list: which controls show and which existing action each runs.
import { act, useSyncExternalStore, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOCAL_SESSION_ENGINE_LABEL } from '@shared/core/session-import/session-import';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let version = 0;
  return {
    open: true,
    /** The sidebar's open/close progress the following elements are written for (1 = expanded). */
    progress: 1,
    view: 'home',
    locale: 'zh-CN',
    toggleLeft: (() => {}) as () => void,
    navigate: (() => {}) as (view: string) => void,
    back: (() => {}) as (canGoBack: boolean) => void,
    canGoBack: true,
    dispatch: (() => true) as (id: string) => boolean,
    request: (() => {}) as (action: string) => void,
    /** `interface.sidebarIntro` as read (undefined = settings not read yet). */
    intro: 'collapse' as string | undefined,
    update: (() => {}) as (partial: { sidebarIntro?: string }) => void,
    notificationsOpen: false,
    touring: false,
    /** What the bubble's Root was handed (the popover itself is replaced below). */
    onOpenChange: undefined as undefined | ((open: boolean, details: unknown) => void),
    /** A change to the layout, the settings or the bell, seen by the mounted head (as the real hooks would). */
    emit() {
      version += 1;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    version: () => version,
  };
});
state.toggleLeft = vi.fn();
state.navigate = vi.fn();
state.back = vi.fn();
state.dispatch = vi.fn(() => true);
state.request = vi.fn();
// The stored value moves with the write, as the settings cache does (optimistically).
state.update = vi.fn((partial: { sidebarIntro?: string }) => {
  if (partial.sidebarIntro) state.intro = partial.sidebarIntro;
  state.emit();
});
vi.mock('@renderer/localization/use-session-messages', () => ({
  useSessionMessages: () => ({
    locale: state.locale,
    translate: (key: string, values?: Record<string, unknown>) => (values ? `${key} ${JSON.stringify(values)}` : key),
  }),
}));
vi.mock('@renderer/features/settings/use-app-settings-key', () => ({
  useAppSettingsKey: (key: string) => {
    useSyncExternalStore(state.subscribe, state.version);
    const read = (value: unknown) => value === undefined ? { state: 'unknown' as const } : { state: 'value' as const, value: { value, defaults: value, overrides: {} }, stale: false, error: null };
    return key === 'interface'
      ? { settings: read(state.intro === undefined ? undefined : { sidebarIntro: state.intro }), update: state.update }
      : { settings: read(undefined) };
  },
}));
vi.mock('@renderer/lib/hooks/useKeyboardShortcuts', () => ({ getEffectiveHotkey: (id: string) => (id === 'app.toggleLeftSidebar' ? 'Mod+Shift+S' : null), useShortcutOverrides: () => ({}) }));
vi.mock('@renderer/lib/ui/shortcut-format', () => ({ formatHotkeyText: (hotkey: string) => `[${hotkey}]` }));
vi.mock('@renderer/lib/layout/layout-provider', async () => {
  const { useLayoutEffect, useRef } = await import('react');
  return {
  SIDEBAR_RAIL_PX: 68,
  sidebarRailTextOpacity: (progress: number) => Math.min(1, Math.max(0, 2 * progress - 1)),
  useSidebarProgressFollow: (follow: (element: HTMLElement, progress: number, railLayout: boolean) => void) => {
    const ref = useRef<HTMLElement | null>(null);
    useSyncExternalStore(state.subscribe, state.version);
    useLayoutEffect(() => {
      if (ref.current) follow(ref.current, state.progress, !state.open && state.progress === 0);
    });
    return ref;
  },
  useWorkspaceLayoutContext: () => {
    useSyncExternalStore(state.subscribe, state.version);
    return { isLeftOpen: state.open, toggleLeft: state.toggleLeft };
  },
  // Landed on the rail: collapsed with the progress at its end.
  useLeftRailLayout: () => {
    useSyncExternalStore(state.subscribe, state.version);
    return !state.open && state.progress === 0;
  },
};
});
// The task page's own back (the back button, Mod+[, the window's ←).
vi.mock('@renderer/lib/components/nav-buttons', () => ({ navigateBack: state.back }));
vi.mock('@renderer/lib/stores/app-state', () => ({ appState: { history: { get canGoBack() { return state.canGoBack; } } } }));
// Modules app-state's construction loads read the singleton through app-state-ref: route it to the stand-in above.
vi.mock('@renderer/lib/stores/app-state-ref', async () => ({ appState: (await import('@renderer/lib/stores/app-state')).appState, bindAppState: () => {} }));
// jsdom has no IntersectionObserver: the head counts as on screen whenever the bubble asks.
vi.mock('@/components/chat/useConversationVisibility', async () => {
  const { useRef } = await import('react');
  return { useConversationVisibility: (requested: boolean) => ({ ref: useRef(null), shown: requested }) };
});
vi.mock('@renderer/lib/layout/navigation-provider', () => ({
  useNavigate: () => ({ navigate: state.navigate }),
  useWorkspaceSlots: () => ({ currentView: state.view, pageView: state.view }),
  isCurrentView: (current: string, target: string) => current === target,
}));
vi.mock('@renderer/lib/commands/registry', () => ({ commandRegistry: { dispatch: state.dispatch } }));
// The group itself (新建空白项目 / 使用现有文件夹 / 使用远程文件夹) is the old sidebar's, tested where it lives.
vi.mock('@/lib/sidebarChatsBridge', () => ({
  requestShellChatAction: state.request,
  useSidebarNotificationsOpen: () => {
    useSyncExternalStore(state.subscribe, state.version);
    return state.notificationsOpen;
  },
  useProductTourOnScreen: () => {
    useSyncExternalStore(state.subscribe, state.version);
    return state.touring;
  },
}));
// The tooltip's text and side are what matter here; Base UI draws it only on hover.
vi.mock('@/components/ui/Tooltip', () => ({
  Hint: ({ label, side, children }: { label: string; side?: string; children: ReactElement }) => <span data-hint={label} data-hint-side={side}>{children}</span>,
}));
// The search box as it is, tested where it lives (it opens the search panel).
vi.mock('./sidebar-search-trigger', () => ({ SidebarSearchTrigger: () => <button type="button" data-testid="sidebar-search-trigger" /> }));
// The intro's card is the feature tour's (TourBubble, drawn for real); its popover owns floating geometry, which jsdom
// does not lay out: the positioner says which element it is anchored on instead, and the root hands over its dismissals.
vi.mock('@/components/ui/Popover', () => {
  const resolve = (anchor: unknown) => (typeof anchor === 'function' ? (anchor as () => Element | null)() : (anchor as Element | null));
  return {
    Popover: {
      Root: ({ children, onOpenChange }: { children: ReactElement; onOpenChange?: (open: boolean, details: unknown) => void }) => {
        state.onOpenChange = onOpenChange;
        return children;
      },
      Portal: ({ children }: { children: ReactElement }) => children,
      Positioner: ({ children, anchor, side, align }: { children: ReactElement; anchor: unknown; side: string; align: string }) => (
        <div data-anchor={resolve(anchor)?.getAttribute('data-testid') ?? ''} data-side={side} data-align={align}>{children}</div>
      ),
      Popup: ({ children, ...props }: { children: ReactElement; role?: string; 'data-testid'?: string }) => (
        <section role={props.role} data-testid={props['data-testid']}>{children}</section>
      ),
      Arrow: () => <i data-testid="intro-arrow" />,
    },
  };
});

const { SidebarOneListFoot, SidebarOneListHead, SidebarOneListTop, followTopRow } = await import('./sidebar-one-list-chrome');
/** The sidebar's chrome as LeftSidebar stacks it: the head (its band and the fold row), the foot (the list between is not needed). */
function Chrome({ innerShownFor }: { innerShownFor?: string }) {
  return (
    <div data-region="left-sidebar">
      <SidebarOneListHead innerShownFor={innerShownFor} />
      <SidebarOneListFoot />
    </div>
  );
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  state.open = true;
  state.progress = 1;
  state.view = 'home';
  state.locale = 'zh-CN';
  state.canGoBack = true;
  state.intro = 'collapse';
  state.notificationsOpen = false;
  state.touring = false;
  state.onOpenChange = undefined;
  for (const fn of [state.toggleLeft, state.navigate, state.back, state.dispatch, state.request, state.update]) vi.mocked(fn).mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const render = (node: ReactElement) => act(async () => root.render(node));
const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const click = (element: HTMLElement) => act(async () => { element.click(); await Promise.resolve(); });
/** A change seen by the mounted head: the sidebar collapsing, the bell's panel opening. */
const change = (apply: () => void) => act(async () => { apply(); state.emit(); });

describe('the top: 创建智能体 and the 「+」 menu', () => {
  it('a fold reads the row\'s width once, ❌ in every frame (each read laid the page out again mid-frame)', () => {
    const row = document.createElement('div');
    const plus = row.appendChild(document.createElement('button'));
    let reads = 0;
    Object.defineProperty(row, 'clientWidth', { get: () => { reads += 1; return 260; } });
    Object.defineProperty(plus, 'offsetWidth', { get: () => 32 });
    // From 260 − 12 − 32 to 68 − 18 − 32: 198 to travel, with the fold from its first frame (@@@onto-rail).
    followTopRow(row, 1, false);
    expect(plus.style.transform).toBe('');
    followTopRow(row, 0.9, false);
    expect(Number(/translate\((-?[\d.]+)px/.exec(plus.style.transform)?.[1])).toBeCloseTo(-19.8);
    for (const progress of [0.6, 0.4, 0.3, 0.2, 0.1, 0]) followTopRow(row, progress, false);
    expect(plus.style.transform).toBe('translate(-198px, 0px)');
    expect(reads).toBe(1);
    followTopRow(row, 0, true);
    expect(plus.style.transform).toBe('');
    // The next fold reads again (the list may have been resized in between).
    for (const progress of [1, 0.2]) followTopRow(row, progress, false);
    expect(reads).toBe(2);
  });

  it('创建智能体 runs what 新建任务 runs (the caller hands it handleNewSession)', async () => {
    const create = vi.fn();
    await render(<SidebarOneListTop collapsed={false} onCreateAgent={create} />);
    const button = q('sidebar-create-agent')!;
    expect(button.textContent).toBe('sidebar.createAgent');
    expect(button.dataset.variant).toBe('primary');
    await click(button);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('the 「+」 menu holds 新建群聊, 添加联系人, in that order, each the existing action', async () => {
    await render(<SidebarOneListTop collapsed={false} onCreateAgent={vi.fn()} />);
    await click(q('sidebar-create-menu')!);
    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect(items.map((item) => item.textContent)).toEqual(['sidebar.newGroupChat', 'sidebar.addContact']);

    await click(q('sidebar-create-create-group')!);
    expect(state.request).toHaveBeenLastCalledWith('create-group');
    await click(q('sidebar-create-menu')!);
    await click(q('sidebar-create-add-contact')!);
    expect(state.request).toHaveBeenLastCalledWith('add-contact');
    expect(state.request).toHaveBeenCalledTimes(2);
  });

  it('a picked item ❌ hands the focus back to the 「+」 (its dialog has taken it: 新建群聊 → the name field); Esc still does', async () => {
    await render(<SidebarOneListTop collapsed={false} onCreateAgent={vi.fn()} />);
    const plus = q('sidebar-create-menu')!;
    const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    await click(plus);
    await click(q('sidebar-create-create-group')!);
    await settle();
    expect(q('sidebar-create-create-group')).toBeNull();
    expect(document.activeElement).not.toBe(plus);

    await click(plus);
    const item = q('sidebar-create-create-group')!;
    await act(async () => { item.focus(); item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    await settle();
    expect(q('sidebar-create-create-group')).toBeNull();
    expect(document.activeElement).toBe(plus);
  });

  it('collapsing keeps the top row\'s layout until it lands on the rail and fades 创建智能体 with the progress, ❌ a jump at the start', async () => {
    await render(<SidebarOneListTop collapsed={false} onCreateAgent={vi.fn()} />);
    const top = document.querySelector<HTMLElement>('[data-sidebar-one-list-top]')!;
    // 12px gutter and a 4px gap expanded, 20px and no gap on the rail: the 「+」 lands on x = 36. In between the row keeps
    // the expanded layout (the 「+」 slides by a transform of the laid-out row, which jsdom has none of).
    expect(top.style.paddingInline).toBe('12px');
    expect(top.style.gap).toBe('4px');
    expect(q('sidebar-create-agent')!.style.opacity).toBe('1');
    await change(() => (state.progress = 0.5));
    expect(top.style.paddingInline).toBe('12px');
    expect(top.style.gap).toBe('4px');
    expect(q('sidebar-create-agent')!.style.opacity).toBe('0');
    expect(top.className).not.toMatch(/\b(px-3|pl-5|gap-1)\b/);
    const button = q('sidebar-create-agent')!;
    expect(button.className).toMatch(/\bflex-1\b/);
    expect(button.classList.contains('hidden')).toBe(false);
    expect(button.style.paddingInline).toBe('0px');
    expect(button.hasAttribute('inert')).toBe(false);
    await change(() => { state.open = false; state.progress = 0; });
    expect(top.style.paddingInline).toBe('18px');
    expect(top.style.gap).toBe('0px');
  });

  it('collapsed (the rail): the 「+」 stays, 创建智能体 is inert (its width already 0) and leads the 「+」 menu instead', async () => {
    const create = vi.fn();
    await render(<SidebarOneListTop collapsed onCreateAgent={create} />);
    expect(q('sidebar-create-agent')!.hasAttribute('inert')).toBe(true);
    await click(q('sidebar-create-menu')!);
    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect(items.map((item) => item.textContent)).toEqual(['sidebar.createAgent', 'sidebar.newGroupChat', 'sidebar.addContact']);
    await click(q('sidebar-create-create-agent')!);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('expanded, the 「+」 menu does not repeat 创建智能体 (the button is right there)', async () => {
    await render(<SidebarOneListTop collapsed={false} onCreateAgent={vi.fn()} />);
    await click(q('sidebar-create-menu')!);
    expect(q('sidebar-create-create-agent')).toBeNull();
  });
});

describe('the sidebar head', () => {
  it('collapse: chevrons only, the tooltip says what it does with the shortcut, and it runs the collapse action', async () => {
    await render(<SidebarOneListHead />);
    const fold = q('sidebar-fold')!;
    expect(fold.textContent).toBe('');
    expect(fold.getAttribute('aria-label')).toBe('sidebar.collapseSidebar');
    const hint = fold.closest<HTMLElement>('[data-hint]')!;
    expect(hint.dataset.hint).toBe('sidebar.collapseSidebar ([Mod+Shift+S])');
    // The row is the window's top band: its tooltips open below it.
    expect(hint.dataset.hintSide).toBe('bottom');
    await click(fold);
    expect(state.toggleLeft).toHaveBeenCalledTimes(1);
  });

  it('open: 「«」 ends the search field\'s row, 已安排 · 会话历史 · the bell are in the foot after my avatar', async () => {
    await render(<Chrome />);
    const head = document.querySelector<HTMLElement>('[data-sidebar-head]')!;
    // The window's drag band, as tall as the window's controls need (--sidebar-head-height); it holds no control.
    expect(head.hasAttribute('data-sidebar-space')).toBe(true);
    expect(head.className).toMatch(/!h-\(--sidebar-head-height\)/);
    expect(head.children).toHaveLength(0);
    const row = document.querySelector('[data-sidebar-rail-row]')!;
    expect(row.contains(q('sidebar-search-trigger'))).toBe(true);
    expect(row.contains(q('sidebar-fold'))).toBe(true);
    const foot = document.querySelector<HTMLElement>('[data-sidebar-foot]')!;
    const order = [foot.querySelector('[data-me-slot]')!, q('sidebar-scheduled')!, q('sidebar-session-history')!, foot.querySelector('[data-notification-slot="toggle"]')!];
    const all = [...foot.querySelectorAll('*')];
    const positions = order.map((control) => all.indexOf(control));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(foot.querySelector<HTMLElement>('[data-me-slot]')!.dataset.meSlot).toBe('open');
    expect(q('sidebar-session-history')!.closest<HTMLElement>('[data-hint]')!.dataset.hintSide).toBe('top');
  });

  it('collapsing to the rail: the fold button is not left in the faded search field\'s element (it showed invisible on the rail)', async () => {
    await render(<Chrome />);
    // Halfway the search field has faded out (followNames writes its opacity inline)…
    await change(() => (state.progress = 0.5));
    // …then the rail lands: the fold button must sit in an element of its own, not in the field's faded one.
    await change(() => { state.open = false; state.progress = 0; });
    const faded: Element[] = [];
    for (let e: Element | null = q('sidebar-fold'); e; e = e.parentElement) if ((e as HTMLElement).style?.opacity === '0') faded.push(e);
    expect(faded, 'the rail\'s fold button inherited the field\'s opacity 0').toHaveLength(0);
  });

  it('on the rail: 「»」 in the row under the head, no search, 已安排 or 会话历史; the foot is the bell above my avatar', async () => {
    state.open = false;
    state.progress = 0;
    await render(<Chrome />);
    const head = document.querySelector<HTMLElement>('[data-sidebar-head]')!;
    expect(head.children).toHaveLength(0);
    expect(document.querySelector('[data-sidebar-rail-row]')!.contains(q('sidebar-fold'))).toBe(true);
    expect(q('sidebar-fold')!.closest<HTMLElement>('[data-hint]')!.dataset.hint).toBe('sidebar.expandSidebar ([Mod+Shift+S])');
    for (const testId of ['sidebar-search-trigger', 'sidebar-scheduled', 'sidebar-session-history']) expect(q(testId)).toBeNull();
    const foot = document.querySelector<HTMLElement>('[data-sidebar-foot]')!;
    expect(foot.className).toMatch(/\bflex-col-reverse\b/);
    expect(foot.querySelector<HTMLElement>('[data-me-slot]')!.dataset.meSlot).toBe('rail');
    expect(foot.querySelector('[data-notification-slot="toggle"]')).not.toBeNull();
  });

  it('opens the existing Scheduled page and marks its button as current', async () => {
    await render(<Chrome />);
    const scheduled = q('sidebar-scheduled')!;
    expect(scheduled.getAttribute('aria-label')).toBe('sidebar.scheduled');
    expect(scheduled.closest<HTMLElement>('[data-hint]')!.dataset.hint).toBe('sidebar.scheduled');
    expect(scheduled.hasAttribute('aria-current')).toBe(false);
    await click(scheduled);
    expect(state.navigate).toHaveBeenCalledWith('automations');
    state.view = 'automations';
    await render(<Chrome key="on-scheduled" />);
    expect(q('sidebar-scheduled')!.getAttribute('aria-current')).toBe('page');
    expect(q('sidebar-scheduled')!.dataset.on).toBe('true');
  });

  it('会话历史 toggles: opens the existing 会话历史 page, lit while shown; clicked again it goes back to the view before', async () => {
    await render(<Chrome />);
    const history = q('sidebar-session-history')!;
    expect(history.closest<HTMLElement>('[data-hint]')!.dataset.hint).toBe('sidebar.sessionHistory');
    expect(history.dataset.on).toBeUndefined();
    expect(history.getAttribute('aria-pressed')).toBe('false');
    await click(history);
    expect(state.navigate).toHaveBeenCalledWith('session-history');
    expect(state.back).not.toHaveBeenCalled();
    state.view = 'session-history';
    // The head is an observer (memoised); the slots hook re-renders it in the app, a new key does here.
    await render(<Chrome key="on-history" />);
    const lit = q('sidebar-session-history')!;
    expect(lit.dataset.on).toBe('true');
    expect(lit.getAttribute('aria-pressed')).toBe('true');
    await click(lit);
    expect(state.back).toHaveBeenCalledWith(true);
    expect(state.navigate).toHaveBeenCalledTimes(1);
  });
});

describe('C9: the two-step intro, 侧栏可以收起来 → 会话历史, in the feature tour\'s card', () => {
  const bubble = () => document.querySelector<HTMLElement>('[data-testid^="sidebar-intro-"][role="dialog"]');
  const anchorOf = (card: HTMLElement) => card.closest<HTMLElement>('[data-anchor]')!.dataset.anchor;
  const placementOf = (card: HTMLElement) => {
    const { side, align } = card.closest<HTMLElement>('[data-anchor]')!.dataset;
    return { side, align };
  };
  const tools = (locale: string) =>
    locale === 'zh-CN'
      ? Object.values(LOCAL_SESSION_ENGINE_LABEL).join('、')
      : new Intl.ListFormat(locale, { type: 'disjunction' }).format(Object.values(LOCAL_SESSION_ENGINE_LABEL));
  const details = (reason: string) => ({ reason, cancel: vi.fn(), allowPropagation: vi.fn() });

  it('does not show before a group or a project is opened', async () => {
    await render(<Chrome />);
    expect(bubble()).toBeNull();
  });

  it('opening one while expanded brings up step 1 on the collapse button: 1 / 2, the shortcut, 跳过 and 下一步, no 上一步', async () => {
    await render(<Chrome innerShownFor="g1" />);
    const card = bubble()!;
    expect(card.dataset.testid).toBe('sidebar-intro-collapse');
    expect(anchorOf(card)).toBe('sidebar-fold');
    // Under the top row (❌ over the button it explains), ending at 「«」 at the row's end.
    expect(placementOf(card)).toEqual({ side: 'bottom', align: 'end' });
    expect(card.querySelector('.product-tour-kicker')!.textContent).toBe('1 / 2');
    expect(card.querySelector('h2')!.textContent).toBe('sidebar.introCollapseTitle');
    expect(card.querySelector('p')!.textContent).toBe('sidebar.introCollapseBody {"shortcut":"[Mod+Shift+S]"}');
    expect(q('sidebar-intro-skip')!.dataset.variant).toBe('ghost');
    expect(q('sidebar-intro-next')!.dataset.variant).toBe('primary');
    expect(q('sidebar-intro-previous')).toBeNull();
    expect(q('sidebar-intro-open-history')).toBeNull();
    expect(state.update).not.toHaveBeenCalled();
  });

  it('下一步 moves to step 2 on the 会话历史 button and stores it: 2 / 2, the tools named, 上一步 · 打开看看 · 完成', async () => {
    await render(<Chrome innerShownFor="g1" />);
    await click(q('sidebar-intro-next')!);
    expect(state.update).toHaveBeenLastCalledWith({ sidebarIntro: 'history' });
    const card = bubble()!;
    expect(card.dataset.testid).toBe('sidebar-intro-history');
    expect(anchorOf(card)).toBe('sidebar-session-history');
    // 会话历史 is in the foot: above it, running on from it.
    expect(placementOf(card)).toEqual({ side: 'top', align: 'start' });
    expect(card.querySelector('.product-tour-kicker')!.textContent).toBe('2 / 2');
    expect(card.querySelector('h2')!.textContent).toBe('sidebar.introHistoryTitle');
    expect(card.querySelector('p')!.textContent).toBe(`sidebar.introHistoryBody ${JSON.stringify({ tools: tools('zh-CN') })}`);
    expect(q('sidebar-intro-skip')).toBeNull();
    const buttons = [...card.querySelectorAll<HTMLElement>('footer button')].map((button) => button.dataset.testid);
    expect(buttons).toEqual(['sidebar-intro-previous', 'sidebar-intro-open-history', 'sidebar-intro-next']);
    expect(q('sidebar-intro-next')!.dataset.variant).toBe('primary');
  });

  it('the tools are the import list\'s engines, as an English list in English', async () => {
    state.locale = 'en-US';
    state.intro = 'history';
    await render(<Chrome innerShownFor="g1" />);
    expect(bubble()!.querySelector('p')!.textContent).toBe(`sidebar.introHistoryBody ${JSON.stringify({ tools: tools('en-US') })}`);
    expect(bubble()!.querySelector('p')!.textContent).not.toContain('、');
  });

  it('上一步 goes back to step 1 and stores that', async () => {
    state.intro = 'history';
    await render(<Chrome innerShownFor="g1" />);
    await click(q('sidebar-intro-previous')!);
    expect(state.update).toHaveBeenLastCalledWith({ sidebarIntro: 'collapse' });
    expect(anchorOf(bubble()!)).toBe('sidebar-fold');
  });

  it('跳过 ends it for good and stores that; it does not come up again', async () => {
    await render(<Chrome innerShownFor="g1" />);
    await click(q('sidebar-intro-skip')!);
    expect(state.update).toHaveBeenLastCalledWith({ sidebarIntro: 'ended' });
    expect(bubble()).toBeNull();
    await render(<Chrome innerShownFor="g2" />);
    expect(bubble()).toBeNull();
    expect(state.toggleLeft).not.toHaveBeenCalled();
  });

  it('完成 ends it', async () => {
    state.intro = 'history';
    await render(<Chrome innerShownFor="g1" />);
    await click(q('sidebar-intro-next')!);
    expect(state.update).toHaveBeenLastCalledWith({ sidebarIntro: 'ended' });
    expect(bubble()).toBeNull();
    expect(state.navigate).not.toHaveBeenCalled();
  });

  it('打开看看 opens 会话历史 the way the head button does, then ends it', async () => {
    state.intro = 'history';
    await render(<Chrome innerShownFor="g1" />);
    await click(q('sidebar-intro-open-history')!);
    expect(state.navigate).toHaveBeenCalledWith('session-history');
    expect(state.update).toHaveBeenLastCalledWith({ sidebarIntro: 'ended' });
    expect(bubble()).toBeNull();
  });

  it('打开看看 on 会话历史 already: nothing to open (❌ the button\'s toggle back), it ends', async () => {
    state.intro = 'history';
    state.view = 'session-history';
    await render(<Chrome innerShownFor="g1" />);
    await click(q('sidebar-intro-open-history')!);
    expect(state.navigate).not.toHaveBeenCalled();
    expect(state.back).not.toHaveBeenCalled();
    expect(state.update).toHaveBeenLastCalledWith({ sidebarIntro: 'ended' });
  });

  it('Escape ends it, and still reaches what it was meant for', async () => {
    await render(<Chrome innerShownFor="g1" />);
    const escape = details('escape-key');
    await act(async () => state.onOpenChange!(false, escape));
    expect(state.update).toHaveBeenLastCalledWith({ sidebarIntro: 'ended' });
    expect(escape.allowPropagation).toHaveBeenCalled();
    expect(bubble()).toBeNull();
  });

  it('a click elsewhere neither closes it nor is swallowed by it', async () => {
    await render(<Chrome innerShownFor="g1" />);
    for (const reason of ['outside-press', 'focus-out']) {
      const dismissal = details(reason);
      await act(async () => state.onOpenChange!(false, dismissal));
      expect(dismissal.cancel).toHaveBeenCalled();
      expect(dismissal.allowPropagation).toHaveBeenCalled();
    }
    expect(bubble()).not.toBeNull();
    expect(state.update).not.toHaveBeenCalled();
  });

  it('collapsing while step 1 shows is step 1 learned: the rail hides 会话历史, so step 2 waits for the sidebar to expand', async () => {
    await render(<Chrome innerShownFor="g1" />);
    await change(() => (state.open = false));
    expect(state.update).toHaveBeenLastCalledWith({ sidebarIntro: 'history' });
    expect(bubble()).toBeNull();
    // Expanded again: step 2 on 会话历史, with 上一步 (step 2 is only ever drawn expanded).
    await change(() => (state.open = true));
    const card = bubble()!;
    expect(card.dataset.testid).toBe('sidebar-intro-history');
    expect(anchorOf(card)).toBe('sidebar-session-history');
    expect(q('sidebar-intro-previous')).not.toBeNull();
    expect(state.update).toHaveBeenCalledTimes(1);
  });

  it('collapsing on step 2 hides it (not ended), and it comes back on 会话历史 once expanded', async () => {
    state.intro = 'history';
    await render(<Chrome innerShownFor="g1" />);
    expect(bubble()!.dataset.testid).toBe('sidebar-intro-history');
    await change(() => (state.open = false));
    expect(bubble()).toBeNull();
    await change(() => (state.open = true));
    expect(bubble()!.dataset.testid).toBe('sidebar-intro-history');
    expect(state.update).not.toHaveBeenCalled();
  });

  it('a collapse before it ever came up: it comes up at step 2', async () => {
    await render(<Chrome />);
    await change(() => (state.open = false));
    expect(state.update).toHaveBeenLastCalledWith({ sidebarIntro: 'history' });
    expect(bubble()).toBeNull();
    await change(() => (state.open = true));
    await render(<Chrome innerShownFor="g1" />);
    expect(bubble()!.dataset.testid).toBe('sidebar-intro-history');
  });

  it('opened while collapsed it waits, and comes up once the sidebar expands', async () => {
    state.open = false;
    await render(<Chrome innerShownFor="g1" />);
    expect(bubble()).toBeNull();
    await change(() => (state.open = true));
    expect(bubble()!.dataset.testid).toBe('sidebar-intro-collapse');
  });

  it('never shows once stored as ended, nor before the settings are read (and writes nothing then)', async () => {
    state.intro = 'ended';
    await render(<Chrome innerShownFor="g1" />);
    expect(bubble()).toBeNull();
    state.intro = undefined;
    await render(<Chrome key="unread" innerShownFor="g1" />);
    expect(bubble()).toBeNull();
    await change(() => (state.open = false));
    expect(state.update).not.toHaveBeenCalled();
  });

  it('steps aside while the bell\'s panel replaces the list, and comes back where it was (hidden, not ended)', async () => {
    await render(<Chrome innerShownFor="g1" />);
    await change(() => (state.notificationsOpen = true));
    expect(bubble()).toBeNull();
    await change(() => (state.notificationsOpen = false));
    expect(bubble()!.dataset.testid).toBe('sidebar-intro-collapse');
    expect(state.update).not.toHaveBeenCalled();
  });

  it('steps aside while the feature tour is on screen (❌ two bubbles at once), and comes back where it was', async () => {
    state.touring = true;
    await render(<Chrome innerShownFor="g1" />);
    expect(bubble()).toBeNull();
    await change(() => (state.touring = false));
    expect(bubble()!.dataset.testid).toBe('sidebar-intro-collapse');
    await change(() => (state.touring = true));
    expect(bubble()).toBeNull();
    expect(state.update).not.toHaveBeenCalled();
  });
});
