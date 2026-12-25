/**
 * GUYI-AI/gugu#2548 C9, the sidebar's two tips. The rule only; the bubble is the head's (sidebar-one-list-chrome), drawn as
 * the feature tour's card (TourBubble). Each comes up the first time the thing it explains is actually used (群引导定稿,
 * 开发管理 12-05), not when the inner sidebar first appears:
 *
 * - `collapse` — 侧栏可以收起, on the fold button: the first time the sidebar goes from expanded to collapsed, by any route
 *   (its button, the shortcut, 消息 clicked again, a drag, zen mode).
 * - `history` — 智能体历史, on the 会话历史 button: the first time 会话历史 is opened. The rail hides that button (proposal
 *   v1), so it shows once the sidebar is expanded.
 *
 * - Coming up belongs to this run; whether a tip is still owed is stored in the app settings (`interface.sidebarIntro`
 *   for `collapse`, `interface.sidebarHistoryTipSeen` for `history`), so one left unfinished comes up again the next time.
 * - A tip ends for good on 完成 and Escape.
 * - Never on the phone: the head is the task page's sidebar, and the task renderer is desktop-only
 *   (docs/design/ui-visual-spec.md §2, check-ui-visual-spec).
 */
const SIDEBAR_TIPS = ['collapse', 'history'] as const;
export type SidebarTip = (typeof SIDEBAR_TIPS)[number];

/** As read from `interface`. */
type SidebarTipsStored = { sidebarIntro: 'collapse' | 'history' | 'ended'; sidebarHistoryTipSeen: boolean };

/**
 * `sidebarIntro` is the old two-step intro's place: `collapse` = its first step not reached, `history` = past it, `ended` =
 * both seen. So `collapse` is owed only there, and `history` is owed until its own flag is set or the old intro ended.
 */
export function sidebarTipOwed(tip: SidebarTip, stored: SidebarTipsStored): boolean {
  return tip === 'collapse' ? stored.sidebarIntro === 'collapse' : stored.sidebarIntro !== 'ended' && !stored.sidebarHistoryTipSeen;
}

/** What ending `tip` writes. */
export function endSidebarTip(tip: SidebarTip, stored: SidebarTipsStored): Partial<SidebarTipsStored> {
  if (tip === 'collapse') return { sidebarIntro: sidebarTipOwed('history', stored) ? 'history' : 'ended' };
  return stored.sidebarIntro === 'collapse' ? { sidebarHistoryTipSeen: true } : { sidebarIntro: 'ended', sidebarHistoryTipSeen: true };
}

/**
 * The tip drawn, or null. Drawn only while it is up, owed and can be seen: the head on screen (the task page or its sidebar
 * can be a hidden retained surface), the list not swapped for the bell's panel, and no tour on screen (two bubbles at
 * once); `history` also needs the sidebar expanded and 会话历史 still the open page (on another page it would cover what
 * is there). Hidden that way it is not ended.
 * `stored` undefined = the settings are not read yet: not drawn (❌ flash a bubble the user already ended).
 */
export function sidebarTipShown(
  stored: SidebarTipsStored | undefined,
  up: ReadonlySet<SidebarTip>,
  view: { expanded: boolean; historyShown: boolean; onScreen: boolean; notificationsOpen: boolean; touring: boolean }
): SidebarTip | null {
  if (stored === undefined || !view.onScreen || view.notificationsOpen || view.touring) return null;
  if (up.has('collapse') && sidebarTipOwed('collapse', stored)) return 'collapse';
  if (up.has('history') && sidebarTipOwed('history', stored) && view.expanded && view.historyShown) return 'history';
  return null;
}
