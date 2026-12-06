/**
 * @@@sidebar-row-metrics — an agent row's left inset in the group sidebar, the one place it is set: 8px in from the list
 * body, 16 more per level of sub-agents. The face's cell is the first thing in every row, and a row with sub-agents shows
 * its chevron in that same cell (@@@face-is-the-twisty, sidebar-session-row), so a row with sub-agents and one without
 * start their faces and names in the same column, ❌ a chevron lane that pushes one of them right.
 */
const SIDEBAR_ROW_INSET_PX = 8;

const SIDEBAR_ROW_DEPTH_STEP_PX = 16;

/** The row's own left padding. */
export function sidebarRowInsetPx(depth = 0): number {
  return SIDEBAR_ROW_INSET_PX + depth * SIDEBAR_ROW_DEPTH_STEP_PX;
}
