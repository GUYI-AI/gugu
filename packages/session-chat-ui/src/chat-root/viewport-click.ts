import type { Virtualizer } from '../core/virtualizer';
import type { joinedActivityLanes } from '../state/activity-lanes';
import type { ChatState, ScrollMode } from '../state/chat-state';
import type { UnitsView } from '../state/flatten';
import type { FrameState } from './frame-state';

type ViewportClick = {
  state: () => ChatState;
  viewState: () => ChatState['viewState'];
  expandedUserId: () => string | null;
  setExpandedUserId: (id: string | null) => void;
  unitIndexOf: (id: string) => number;
  activityLaneRanges: () => ReturnType<typeof joinedActivityLanes>;
  units: () => UnitsView;
  scroller: () => HTMLDivElement | undefined;
  virt: Virtualizer;
  padTop: () => number;
  viewHeight: () => number;
  padBottom: () => number;
  userTopGap: number;
  abortSmoothScroll: () => void;
  setAnchor: (mode: ScrollMode) => void;
  frame: FrameState;
};

function handleUserCardClick(target: HTMLElement, deps: ViewportClick): boolean {
  const { viewState, expandedUserId, setExpandedUserId } = deps;
  const expand = target.closest('[data-expand-user-card]') as HTMLElement | null;
  if (expand?.dataset.expandUserCard) {
    if (expand.dataset.conversationBubbleKey) viewState().setCollapsed(expand.dataset.conversationBubbleKey, true);
    else setExpandedUserId(expand.dataset.expandUserCard);
    return true;
  }
  const userCard = target.closest('[data-user-card]') as HTMLElement | null;
  if (!userCard?.dataset.userCard) return false;
  if (userCard.dataset.conversationBubbleKey) {
    if (userCard.dataset.userCardExpandable === 'true') viewState().setCollapsed(userCard.dataset.conversationBubbleKey, true);
    return true;
  }
  const id = userCard.dataset.userCard;
  if (expandedUserId() !== id) setExpandedUserId(id);
  return true;
}

function pinActivityWhileClosing(deps: ViewportClick, activity: ReturnType<typeof joinedActivityLanes>[number], id: string): void {
  const { units, scroller, virt, padTop, userTopGap, viewHeight, padBottom, abortSmoothScroll, setAnchor, state, frame } = deps;
  const next = units().at(activity.end);
  const el = scroller();
  if (!el) {
    setAnchor({ kind: 'anchor', itemId: id, edge: 'top', offset: -userTopGap });
    return;
  }
  const height = virt.top(activity.end) - virt.top(activity.index + 1);
  const following = next ? el.scrollTop - virt.top(activity.end) - padTop() : null;
  // Keep a visible conclusion in place. When it is off screen, pin the header the reader clicked.
  const headerOffset = el.scrollTop - virt.top(activity.index) - padTop();
  const [itemId, offset] = following !== null && -following >= userTopGap && -following < viewHeight() - padBottom()
    ? [next!.itemId, following]
    : [units().at(activity.index)?.itemId ?? id, headerOffset];
  abortSmoothScroll();
  setAnchor({ kind: 'anchor', itemId, edge: 'top', offset });
  if (height > 0 && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) frame.activityCollapse = { model: state(), id, itemId };
}

function toggleRow(target: HTMLElement, id: string, deps: ViewportClick): void {
  const { unitIndexOf, activityLaneRanges, viewState, scroller, virt, padTop, setAnchor } = deps;
  // A switch may carry a namespaced id (outcome detail or discarded). The row supplies its own anchor in that case.
  const anchorId = target.dataset.collapseAnchor ?? id;
  const index = unitIndexOf(anchorId);
  const activity = activityLaneRanges().find(lane => lane.index === index);
  if (activity && viewState().isCollapsed(id)) {
    pinActivityWhileClosing(deps, activity, id);
    viewState().toggleCollapsed(id);
    return;
  }
  if (index >= 0) {
    const el = scroller();
    if (el) {
      const offset = el.scrollTop - (virt.top(index) + padTop());
      setAnchor({ kind: 'anchor', itemId: anchorId, edge: 'top', offset });
    }
  }
  viewState().toggleCollapsed(id);
}

export function handleViewportClick(event: Event, deps: ViewportClick): void {
  const target = event.target as HTMLElement;
  if (handleUserCardClick(target, deps)) return;
  const collapse = target.closest('[data-collapse-id]') as HTMLElement | null;
  if (collapse?.dataset.collapseId) {
    toggleRow(collapse, collapse.dataset.collapseId, deps);
    return;
  }
  if (deps.expandedUserId() !== null) deps.setExpandedUserId(null);
}
