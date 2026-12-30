import { showModal } from '@renderer/lib/modal/modal-provider';
import { OwnServerButton } from '@/pages/login/OwnServer';
import { Archive, Clock, Import, Plus, SquarePen, UserRound, Users } from '@/lib/icons';
import { observer } from 'mobx-react-lite';
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useConversationVisibility } from '@/components/chat/useConversationVisibility';
import { NotificationSlot } from '@/components/needsYou/NotificationSlot';
import { Button } from '@/components/ui/Button';
import { IconButton } from '@/components/ui/IconButton';
import { DropdownMenu, MenuItem } from '@/components/ui/Menu';
import { TourBubble } from '@/components/productTour/TourBubble';
import { Hint } from '@/components/ui/Tooltip';
import { MeSlot } from '@/components/me/MeSlot';
import { requestShellChatAction, useTourOnScreen, useSidebarNotificationsOpen } from '@/lib/sidebarChatsBridge';
import { useAppSettingsKey } from '@renderer/features/settings/use-app-settings-key';
import { togglePage } from '@renderer/lib/components/nav-buttons';
import { SIDEBAR_RAIL_PX, sidebarRailTextOpacity, useLeftRailLayout, useSidebarProgressFollow, useWorkspaceLayoutContext } from '@renderer/lib/layout/layout-provider';
import { isCurrentView, useWorkspaceSlots } from '@renderer/lib/layout/navigation-provider';
import { useHotkeyText, useShortcutTitle } from '@renderer/lib/ui/shortcut';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { cn } from '@renderer/utils/utils';
import { LOCAL_SESSION_ENGINE_LABEL } from '@shared/core/session-import/session-import';
import { endSidebarTip, sidebarTipOwed, sidebarTipShown, type SidebarTip } from './sidebar-intro';
import { SidebarSearchTrigger } from './sidebar-search-trigger';
import { SidebarSpace } from './sidebar-space';

/**
 * GUYI-AI/gugu#2548 the head and the top of the sidebar as one list.
 * Composition only: every control is an existing one (Button, IconButton, DropdownMenu + MenuItem, Hint, the bell's slot, the
 * search button) running an existing action. Collapsed, the sidebar is a rail of the list's avatars (SIDEBAR_RAIL_PX wide,
 * every avatar where it was): what has text fades, as do search, 已安排 and 会话历史. The 「+」 sits at the top; the bell and
 * the foot's other controls above my avatar, aligned with the avatars.
 */

/** The 「+」 menu, in order. Each runs the action of the same name that exists today. */
const ONE_LIST_CREATE_MENU = ['create-group', 'add-contact'] as const;
type OneListCreateAction = (typeof ONE_LIST_CREATE_MENU)[number];

function runOneListCreateAction(action: OneListCreateAction): void {
  requestShellChatAction(action);
}

const CREATE_MENU_ICON = { 'create-group': Users, 'add-contact': UserRound } as const;
const CREATE_MENU_LABEL = { 'create-group': 'sidebar.newGroupChat', 'add-contact': 'sidebar.addContact' } as const;
const CREATE_MENU_COMMAND = { 'create-group': 'app.newGroupChat', 'add-contact': 'app.addContact' } as const;

/**
 * @@@onto-rail - the plus and the foot's rail controls ride the sidebar's edge through both layouts.
 *
 * The way is read once per fold, from the row's width and the two layouts' sizes (constants), ❌ from where the control is
 * drawn: an unfold's first write comes before its rows are laid out expanded, and a read in every frame, after the track
 * has written the slots' widths, laid the whole page out again in the middle of each frame.
 */
const railWays = new WeakMap<HTMLElement, { x: number; y: number }>();
function rideOntoRail(control: HTMLElement | null, passed: HTMLElement | null, progress: number, railLayout: boolean, way: (control: HTMLElement) => { x: number; y: number }) {
  if (!control) return 0;
  const rest = railLayout ? 0 : 1 - progress;
  if (rest <= 0) railWays.delete(control);
  else if (!railWays.has(control)) railWays.set(control, way(control));
  const { x, y } = railWays.get(control) ?? { x: 0, y: 0 };
  control.style.transform = rest > 0 ? `translate(${x * rest}px, ${y * rest}px)` : '';
  if (passed) passed.style.clipPath = rest > 0 && x < 0 ? `inset(0 ${-x * rest}px 0 0)` : '';
  return x;
}

const PLUS_PX = 34;
const ACTION_ROW_END_INSET_PX = 4;

export function followTopRow(row: HTMLElement, progress: number, railLayout: boolean) {
  const railInset = (SIDEBAR_RAIL_PX - PLUS_PX) / 2;
  row.style.paddingInline = railLayout ? `${railInset}px` : `var(--sidebar-line) ${ACTION_ROW_END_INSET_PX}px`;
  const plus = row.lastElementChild as HTMLElement | null;
  const actions = plus?.previousElementSibling as HTMLElement | null;
  rideOntoRail(plus, actions, progress, railLayout, () => ({
    x: railInset - (row.clientWidth - ACTION_ROW_END_INSET_PX - PLUS_PX),
    y: 0,
  }));
  if (!actions) return;
  const create = actions.firstElementChild as HTMLElement;
  const search = actions.lastElementChild as HTMLElement;
  const open = railLayout ? 0 : progress;
  // Reveal search once the plus has cleared enough space, then fade in Create Agent.
  // Both use the same progress in reverse when folding.
  const searchOpacity = Math.max(0, Math.min(1, 4 * open - 1));
  const createOpacity = sidebarRailTextOpacity(open);
  search.style.transform = plus?.style.transform ?? '';
  for (const [control, opacity] of [[search, searchOpacity], [create, createOpacity]] as const) {
    control.style.opacity = String(opacity);
    control.toggleAttribute('inert', opacity < 1);
  }
}

/** What the rail hides along with the names: it takes their opacity (sidebarRailTextOpacity), on its own element. */
function followNames(element: HTMLElement, progress: number) {
  element.style.opacity = String(sidebarRailTextOpacity(progress));
}

export function SidebarOneListTop({ collapsed, onCreateAgent }: { collapsed: boolean; onCreateAgent: () => void }) {
  const { translate } = useSessionMessages();
  const shortcutTitle = useShortcutTitle();
  const rowRef = useSidebarProgressFollow<HTMLDivElement>(followTopRow);
  return (
    <div ref={rowRef} className="flex shrink-0 items-center pb-2" data-sidebar-one-list-top="">
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
        <div className="flex min-w-0 flex-1">
          <Button
            variant="primary"
            className="gg-create-agent h-[34px] min-w-0 flex-1 overflow-hidden rounded-[10px]"
            style={{ paddingInline: 0, borderInlineWidth: 0 }}
            onClick={onCreateAgent}
            title={shortcutTitle(translate('sidebar.createAgent'), 'app.newSession')}
            data-testid="sidebar-create-agent"
          >
            <SquarePen className="size-4 shrink-0" />
            <span className="truncate">{translate('sidebar.createAgent')}</span>
          </Button>
        </div>
        <div className="flex shrink-0">
          <SidebarSearchTrigger />
        </div>
      </div>
      <SidebarCreateMenu collapsed={collapsed} onCreateAgent={onCreateAgent} />
    </div>
  );
}

const AgentImportDialog = lazy(() => import('../session-import/agent-import-dialog'));

function SidebarCreateMenu({ collapsed, onCreateAgent }: { collapsed: boolean; onCreateAgent: () => void }) {
  const { translate } = useSessionMessages();
  const hotkeyText = useHotkeyText();
  const [importOpen, setImportOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // Picking an action may open a dialog that takes focus. Escape still returns focus to the trigger.
  const picked = useRef(false);
  const menuLabel = [...(collapsed ? [translate('sidebar.createAgent')] : []), ...ONE_LIST_CREATE_MENU.map((action) => translate(CREATE_MENU_LABEL[action])), translate('sessionImport.agents')].join(' / ');
  return (
    <>
    <DropdownMenu.Root open={menuOpen} modal={false} onOpenChange={(open) => { if (open) picked.current = false; setMenuOpen(open); }}>
      {/* Keep the trigger mounted when the tooltip closes so Escape can restore focus. */}
      <Hint label={menuLabel} side={collapsed ? 'right' : 'bottom'}>
        <DropdownMenu.Trigger
          className="gg-icon-btn gg-ghost window-no-drag-region !size-[34px] !rounded-[10px]"
          data-size="md"
          data-on={menuOpen || undefined}
          aria-label={menuLabel}
          data-testid="sidebar-create-menu"
        >
          <Plus />
        </DropdownMenu.Trigger>
      </Hint>
      <DropdownMenu.Content aria-label={menuLabel} side={collapsed ? 'right' : 'bottom'} align="end" sideOffset={collapsed ? 8 : 4}
        onClick={() => { picked.current = true; }} finalFocus={() => !picked.current}>
        {collapsed && (
          <MenuItem icon={<SquarePen size={15} />} shortcut={hotkeyText('app.newSession')} data-testid="sidebar-create-create-agent" onClick={onCreateAgent}>
            {translate('sidebar.createAgent')}
          </MenuItem>
        )}
        {ONE_LIST_CREATE_MENU.map((action) => {
          const Icon = CREATE_MENU_ICON[action];
          return (
            <MenuItem key={action} icon={<Icon size={15} />} shortcut={hotkeyText(CREATE_MENU_COMMAND[action])} data-testid={`sidebar-create-${action}`} onClick={() => runOneListCreateAction(action)}>
              {translate(CREATE_MENU_LABEL[action])}
            </MenuItem>
          );
        })}
        <MenuItem icon={<Import size={15} />} data-testid="sidebar-import-agents" onClick={() => setImportOpen(true)}>
          {translate('sessionImport.agents')}
        </MenuItem>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
    {importOpen && <Suspense fallback={null}><AgentImportDialog onClose={() => setImportOpen(false)} /></Suspense>}
    </>
  );
}

export const ONE_LIST_ROW_SIZE_PX = 52;

/**
 * C9, the two tips (sidebar-intro). Whether each is still owed is stored in the app settings (`interface`, the store the
 * switch itself lives in) and read from there, written only over a read (the main side parses the whole `interface` group
 * on update); coming up (`up`) is this run's. The first-run hint system holds one line and one button and cannot say this.
 */
function useSidebarTips(expanded: boolean, historyShown: boolean) {
  const { settings: interfaceSettingsReading, update } = useAppSettingsKey('interface');
  const stored = interfaceSettingsReading.state === 'value' ? interfaceSettingsReading.value.value : undefined;
  const [up, setUp] = useState<ReadonlySet<SidebarTip>>(new Set());
  const comeUp = useCallback((tip: SidebarTip) => {
    if (stored && sidebarTipOwed(tip, stored)) setUp((current) => (current.has(tip) ? current : new Set([...current, tip])));
  }, [stored]);
  const end = (tip: SidebarTip) => { if (stored) update(endSidebarTip(tip, stored)); };
  // Collapsed by any route: every one of them ends in the layout's open state going false. (One before the settings are
  // read is not counted; nothing can be written over an unread group.)
  const wasExpanded = useRef(expanded);
  useEffect(() => {
    if (wasExpanded.current && !expanded) comeUp('collapse');
    wasExpanded.current = expanded;
  }, [expanded, comeUp]);
  useEffect(() => {
    if (historyShown) comeUp('history');
  }, [historyShown, comeUp]);

  // The head can be on a hidden retained surface (another place of the shell, a page without the task list): the bubble is
  // portalled, so it asks whether the head is on screen (@@@hint-visibility, an IntersectionObserver).
  const { ref: headRef, shown: onScreen } = useConversationVisibility(up.size > 0);
  const notificationsOpen = useSidebarNotificationsOpen();
  const touring = useTourOnScreen();
  const tip = sidebarTipShown(stored, up, { expanded, historyShown, onScreen, notificationsOpen, touring });
  return { headRef, tip, end };
}

/** 会话历史's importable tools, named as the import list names them (❌ another copy of the list). */
function importableTools(locale: string): string {
  const labels = Object.values(LOCAL_SESSION_ENGINE_LABEL);
  return locale.startsWith('zh') ? labels.join('、') : new Intl.ListFormat(locale, { type: 'disjunction' }).format(labels);
}

/**
 * Reserves the same space above the action row in both sidebar layouts.
 */
export const SidebarOneListHead = observer(function SidebarOneListHead() {
  const { translate, locale } = useSessionMessages();
  const { pageView: currentView } = useWorkspaceSlots();
  const { isLeftOpen } = useWorkspaceLayoutContext();
  const railLayout = useLeftRailLayout();
  const shortcut = useHotkeyText()('app.toggleLeftSidebar');
  const historyShown = isCurrentView(currentView, 'session-history');
  const { headRef, tip, end } = useSidebarTips(isLeftOpen, historyShown);
  const card =
    tip === 'collapse'
      ? {
          title: translate('sidebar.introCollapseTitle'),
          body: shortcut ? translate('sidebar.introCollapseBody', { shortcut }) : translate('sidebar.introCollapseBodyNoShortcut'),
        }
      : tip === 'history'
        ? { title: translate('sidebar.introHistoryTitle'), body: translate('sidebar.introHistoryBody', { tools: importableTools(locale) }) }
        : null;
  return (
    <>
      <SidebarSpace
        ref={headRef}
        controls={0}
        className="relative mt-(--desktop-surface-inset) !h-(--sidebar-head-height)"
        data-sidebar-head=""
      >
        {!railLayout && <div className="gg-own-lane"><OwnServerButton /></div>}
      </SidebarSpace>
      {/* C9 beside the tip's button, in the feature tour's card without its shade: it is contextual and blocks nothing,
          so it takes no focus. The collapse tip points to the draggable edge and the history tip opens above its button. */}
      {tip && card && (
        <TourBubble
          key={`${tip}:${railLayout}`}
          anchor={() => tip === 'collapse'
            ? headRef.current?.closest('[data-workspace-shell]')?.querySelector('[data-sidebar-resize-handle]') ?? null
            : document.querySelector('[data-region="left-sidebar"] [data-testid="sidebar-session-history"]')}
          side={tip === 'history' ? 'top' : 'right'}
          align="start"
          sideOffset={10}
          collisionPadding={8}
          initialFocus={false}
          finalFocus={false}
          onOpenChange={(open, details) => {
            if (open) return;
            if (details.reason === 'escape-key') end(tip);
            details.cancel();
            details.allowPropagation();
          }}
          testId={`sidebar-intro-${tip}`}
          buttonTestIdPrefix="sidebar-intro"
          current={1}
          total={1}
          onSkip={() => end(tip)}
          onNext={() => end(tip)}
          {...card}
        />
      )}
    </>
  );
});

/**
 * My avatar's button at the foot (MeMenu.css .gg-me-trigger): its 40 face + 2 around it, open and on the rail. Its centre
 * is 12 + 2 + 20 = 34 from the sidebar's left and from its bottom in both layouts, the rail's avatar axis, so it does not
 * move or resize where the layout flips; ❌ a size per layout (it jumped there).
 */
const ME_TRIGGER_PX = 44;
/** The foot's paddings and gaps, its md bell and its other buttons (size-7), in pixels. */
const FOOT_TOP_PX = 8;
const FOOT_SIDE_PX = 12;
const FOOT_ROW_GAP_PX = 4;
const FOOT_RAIL_GAP_PX = 8;
const FOOT_BELL_PX = 32;
const FOOT_BUTTON_PX = 28;
/** How far the bell stands into the foot's side padding in the row (its -mr). */
const FOOT_BELL_OUTSET_PX = 6;
/** Where my name starts: past the foot's padding and, in my avatar's button, its padding, my face and the gap (MeMenu.css). */
const ME_NAME_LEFT_PX = FOOT_SIDE_PX + 2 + 40 + 10;
/** 已安排 and 会话历史 together. */
const FOOT_PAGES_PX = 2 * FOOT_BUTTON_PX + FOOT_ROW_GAP_PX;

/**
 * Every control the rail keeps above my avatar rides from its place in the foot row to its place in that column, on the
 * avatars' axis (@@@onto-rail): what the shell draws into MeSlot and marks data-sidebar-foot-rider (the organization's
 * entry, the update button), then the bell, bottom to top. A rider cuts what it passes as that fades: the bell 已安排 and
 * 会话历史, the leftmost of MeSlot's my name, from where it has come to. ❌ A control the
 * rail keeps left out of this: it stands in the row for the whole fold and jumps when the rows take the other layout.
 * My name fades with the names (followNames, on its own element): the shell draws it into MeSlot from its own tree, so it
 * is found here, ❌ left opaque until the flip drops it, and ❌ a custom property on the foot (inherited by everything
 * under it: a restyle of the subtree each frame).
 */
function followFoot(foot: HTMLElement, progress: number, railLayout: boolean) {
  const name = foot.querySelector<HTMLElement>('.gg-me-trigger-name');
  if (name) followNames(name, progress);
  const slotted = [...foot.querySelectorAll<HTMLElement>('[data-me-slot] > [data-sidebar-foot-rider]')];
  const bell = foot.querySelector<HTMLElement>('[data-notification-slot]');
  const riders = [...slotted.map((control) => ({ control, size: FOOT_BUTTON_PX })), ...(bell ? [{ control: bell, size: FOOT_BELL_PX }] : [])];
  // Reserve the riders' rail rows as they rise, keeping the scrolling avatars out of their way.
  const column = riders.reduce((sum, { size }) => sum + size + FOOT_RAIL_GAP_PX, 0);
  foot.style.paddingTop = `${FOOT_TOP_PX + (railLayout ? 0 : column * (1 - progress))}px`;

  // The row's places, from its right end: the bell, 已安排 and 会话历史, then MeSlot's controls behind my avatar's button.
  const bellRight = () => foot.clientWidth - FOOT_SIDE_PX + FOOT_BELL_OUTSET_PX;
  const slotRight = () => bellRight() - FOOT_BELL_PX - FOOT_ROW_GAP_PX - FOOT_PAGES_PX - FOOT_ROW_GAP_PX;
  // Where the next rail row starts, above the foot's bottom.
  let below = ME_TRIGGER_PX + FOOT_RAIL_GAP_PX;
  riders.forEach(({ control, size }, index) => {
    const under = below;
    below += size + FOOT_RAIL_GAP_PX;
    const pages = control === bell ? bell.previousElementSibling : null;
    const passed = pages && !pages.hasAttribute('data-me-slot') ? (pages as HTMLElement) : null;
    const way = rideOntoRail(control, passed, progress, railLayout, () => {
      const after = slotted.length - 1 - index;
      const right = control === bell ? bellRight() : slotRight() - after * (FOOT_BUTTON_PX + FOOT_ROW_GAP_PX);
      return {
        x: SIDEBAR_RAIL_PX / 2 - (right - size / 2),
        // In the row every control is centred on my avatar's button.
        y: -(under + size / 2 - ME_TRIGGER_PX / 2),
      };
    });
    // The leftmost rider in the row comes over my name's end.
    if (index === 0 && control !== bell && name) {
      // Its left edge now: from its rail place, back along the part of the way it has not gone.
      const left = SIDEBAR_RAIL_PX / 2 - size / 2 - way * progress;
      const room = left - FOOT_ROW_GAP_PX - ME_NAME_LEFT_PX;
      name.style.clipPath = !railLayout && progress < 1 ? `inset(0 max(0px, calc(100% - ${room}px)) 0 0)` : '';
    }
  });
}

/** A page opened over the one you are on: lit while it shows, pressed again it returns to that one (togglePage). */
function PageToggle({ viewId, label, testId, children }: { viewId: 'automations'; label: string; testId: string; children: ReactNode }) {
  const shown = isCurrentView(useWorkspaceSlots().pageView, viewId);
  return (
    <Hint label={label} side="top">
      <IconButton size="md" tone="strong" className="!size-7" aria-label={label} aria-pressed={shown} on={shown}
        onClick={() => togglePage(viewId)} data-testid={testId}>
        {children}
      </IconButton>
    </Hint>
  );
}

/**
 * The foot (界面减法 #46 #51): expanded, one row — my own avatar and name (the shell draws it, with its menu, into
 * MeSlot, along with the organization's entry and the update button), then 已安排, 会话历史 and the bell; on the rail all
 * but 已安排 and 会话历史 stack above my avatar, on the avatars' axis. The layout changes where the rows take the rail's (@@@panel-track).
 */
export const SidebarOneListFoot = observer(function SidebarOneListFoot() {
  const { translate } = useSessionMessages();
  const railLayout = useLeftRailLayout();
  const controlsRef = useSidebarProgressFollow<HTMLDivElement>(followNames);
  const footRef = useSidebarProgressFollow<HTMLDivElement>(followFoot);
  return (
    <>
    {/* @@@own-server - the rail has no room at the head's end, so the mark sits above the foot. */}
    {railLayout && <div className="gg-own-rail"><OwnServerButton size="md" /></div>}
    <div
      ref={footRef}
      className={cn('flex shrink-0 px-3 pb-3 pt-2', railLayout ? 'flex-col-reverse items-center gap-2' : 'items-center gap-1 [&>[data-notification-slot]]:-mr-[6px]')}
      data-sidebar-foot=""
    >
      <MeSlot rail={railLayout} />
      {!railLayout && (
        <div ref={controlsRef} className="flex shrink-0 items-center gap-1">
          <PageToggle viewId="automations" label={translate('sidebar.scheduled')} testId="sidebar-scheduled"><Clock /></PageToggle>
          <Hint label={translate('sidebar.sessionHistory')} side="top">
            <IconButton size="md" tone="strong" className="!size-7" aria-label={translate('sidebar.sessionHistory')}
              aria-haspopup="dialog" onClick={() => showModal('archivedAgentsModal', {})} data-testid="sidebar-session-history">
              <Archive />
            </IconButton>
          </Hint>
        </div>
      )}
      <NotificationSlot part="toggle" tone="strong" />
    </div>
    </>
  );
});
