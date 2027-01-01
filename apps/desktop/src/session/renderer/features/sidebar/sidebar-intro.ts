/**
 * GUYI-AI/gugu#2548 C9, the sidebar's tip. The rule only; the bubble is the head's (sidebar-one-list-chrome), drawn as
 * the feature tour's card (TourBubble). It comes up the first time the thing it explains is actually used (群引导定稿,
 * 开发管理 12-05), not when the inner sidebar first appears:
 *
 * - `collapse` — 侧栏可以收起, on the fold button: the first time the sidebar goes from expanded to collapsed, by any route
 *   (its button, the shortcut, 消息 clicked again, a drag, zen mode).
 *
 * - Coming up belongs to this run; whether the tip is still owed is stored in the app settings (`interface.sidebarIntro`),
 *   so one left unfinished comes up again the next time.
 * - A tip ends for good on 完成 and Escape.
 * - Never on the phone: the head is the task page's sidebar, and the task renderer is desktop-only
 *   (docs/design/ui-visual-spec.md §2, check-ui-visual-spec).
 */

/** As read from `interface`. */
type SidebarTipStored = { sidebarIntro: 'collapse' | 'history' | 'ended' };

export function sidebarTipOwed(stored: SidebarTipStored): boolean {
  return stored.sidebarIntro === 'collapse';
}

/**
 * Whether the tip is drawn. Only while it is up, owed and can be seen: the head on screen (the task page or its sidebar can
 * be a hidden retained surface), the list not swapped for the bell's panel, and no tour on screen (two bubbles at once).
 * Hidden that way it is not ended.
 * `stored` undefined = the settings are not read yet: not drawn (❌ flash a bubble the user already ended).
 */
export function sidebarTipShown(
  stored: SidebarTipStored | undefined,
  up: boolean,
  view: { onScreen: boolean; notificationsOpen: boolean; touring: boolean }
): boolean {
  if (stored === undefined || !view.onScreen || view.notificationsOpen || view.touring) return false;
  return up && sidebarTipOwed(stored);
}
