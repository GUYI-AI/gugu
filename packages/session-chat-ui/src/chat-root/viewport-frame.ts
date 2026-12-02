import { untrack } from 'solid-js';
import type { ChatRootProps } from '../ChatRoot';
import { SCROLL_END_EPSILON_PX } from '../core/stick-to-bottom';
import type { Virtualizer } from '../core/virtualizer';
import type { ScrollMode } from '../state/chat-state';
import type { UnitsView } from '../state/flatten';
import type { LayoutSnapshot } from '../state/geometry';
import { keepMounted } from './chat-root-geometry';
import type { FrameState } from './frame-state';

const REACH_START_THRESHOLD_PX = 200;
// A page is a number of bytes, not of rows. Ask again after it lands until the reader has three screens above.
const OLDER_PAGE_AHEAD_SCREENS = 3;
// Half a pixel distinguishes actual scroll input from the browser's rounding of a self-write.
const USER_SCROLL_EPSILON = 0.5;
// Remain quiet longer than a frame so projection cannot fight the reader between scroll events.
export const SCROLL_SETTLE_MS = 120;

type FrameReads = {
  frame: FrameState;
  scroller: () => HTMLDivElement | undefined;
  virt: Virtualizer;
  anchor: () => ScrollMode;
  units: () => UnitsView;
  padTop: () => number;
  maxScrollTop: () => number;
  applyAboveCompensation: () => void;
  emitAtBottom: (atBottom: boolean) => void;
};

type ReadPhase = FrameReads & {
  props: Pick<ChatRootProps, 'onReachStart'>;
  viewShown: () => boolean;
  foldHeldOutOfView: () => void;
  pendingBubbleMeasures: Set<string>;
  unitIndexOf: (id: string) => number;
  measureUnitAt: (index: number) => void;
  viewHeight: () => number;
  setScrollVelocity: (delta: number) => void;
  setAnchor: (mode: ScrollMode) => void;
  showOlderPageLoading: (request: void | Promise<unknown>) => void;
  schedulePrefetch: () => void;
};

function captureDrawnScroller(el: HTMLDivElement, frame: FrameState, viewShown: () => boolean): boolean {
  // @@@skipped-scroller: a retained view keeps its old geometry as the model grows. Until drawn again it cannot change intent.
  const wasSkipped = frame.skipped;
  // Older WebViews lack checkVisibility. There, use the presence of a layout box.
  frame.skipped = !viewShown() || !(typeof el.checkVisibility === 'function' ? el.checkVisibility() : el.getClientRects().length > 0);
  if (frame.skipped) return false;
  if (wasSkipped) {
    frame.expectedScrollTop = el.scrollTop;
    frame.needsProject = true;
  }
  return true;
}

function captureScrollDelta(el: HTMLDivElement, scrollTop: number, frame: FrameState, viewHeight: () => number): number {
  // Visibility and projection share stable geometry across the rest of the frame.
  frame.shadowScrollTop = scrollTop;
  frame.shadowViewHeight = viewHeight();
  // @@@clamp-is-not-a-reader: a clamp on shorter content or CSS pixel rounding is a browser write.
  if (scrollTop < frame.expectedScrollTop) {
    const end = el.scrollHeight - el.clientHeight;
    if (frame.expectedScrollTop > end + 0.5 && scrollTop >= end - 1) frame.expectedScrollTop = scrollTop;
  }
  return scrollTop - frame.expectedScrollTop;
}

function advanceSmoothScroll(frame: FrameState, scrollTop: number): boolean {
  const target = frame.smoothScrollTarget;
  if (!frame.smoothScrolling || target === undefined) return false;
  // Animation frames keep the settle window live and update the expected position without deriving reader intent.
  frame.lastUserScrollAt = performance.now();
  frame.expectedScrollTop = scrollTop;
  if (Math.abs(scrollTop - target) < 1) {
    frame.smoothScrollTarget = undefined;
    frame.needsProject = true;
  }
  return true;
}

function recordReaderScroll(deps: ReadPhase, scrollTop: number, userDelta: number): void {
  const { frame, anchor, maxScrollTop, setAnchor, virt, units, padTop, emitAtBottom } = deps;
  if (frame.smoothScrolling) {
    // After a model swap, late animation frames belong to the outgoing model until reader input interrupts them.
    if (Math.abs(userDelta) > USER_SCROLL_EPSILON) {
      frame.expectedScrollTop = scrollTop;
      frame.needsProject = true;
    }
    return;
  }
  if (!(Math.abs(userDelta) > USER_SCROLL_EPSILON)) return;
  frame.activityCollapse = null;
  frame.lastUserScrollAt = performance.now();
  frame.expectedScrollTop = scrollTop;
  const nowAtBottom = userDelta > 0 && maxScrollTop() - scrollTop <= SCROLL_END_EPSILON_PX;
  const previous = anchor();
  if (nowAtBottom) {
    if (previous.kind !== 'tail') setAnchor({ kind: 'tail' });
  } else {
    const padding = padTop();
    const index = virt.findIndex(Math.max(0, scrollTop - padding));
    const unit = units().at(index);
    if (unit) setAnchor({ kind: 'anchor', itemId: unit.itemId, edge: 'top', offset: scrollTop - (virt.top(index) + padding) });
  }
  emitAtBottom(nowAtBottom);
}

function requestOlderPage(deps: ReadPhase, scrollTop: number): void {
  const { frame, units, anchor, virt, props, showOlderPageLoading } = deps;
  const rendered = units();
  const rows = `${rendered.length}\u0000${rendered.at(0)?.id ?? ''}`;
  if (rows !== frame.reachStartRows) {
    frame.reachStartRows = rows;
    frame.reachStartFired = false;
  }
  // @@@older-pages-for-a-reader: following the tail asks for no extra page unless the loaded canvas underfills the viewport.
  const readingUp = anchor().kind !== 'tail' || (rendered.length > 0 && virt.total() <= frame.shadowViewHeight);
  if (readingUp && scrollTop <= Math.max(REACH_START_THRESHOLD_PX, OLDER_PAGE_AHEAD_SCREENS * frame.shadowViewHeight)) {
    if (!frame.reachStartFired) {
      frame.reachStartFired = true;
      showOlderPageLoading(props.onReachStart?.());
    }
  } else {
    frame.reachStartFired = false;
  }
}

export function readViewportFrame(deps: ReadPhase): void {
  const { frame, scroller, viewShown, foldHeldOutOfView, pendingBubbleMeasures, unitIndexOf, measureUnitAt,
    applyAboveCompensation, viewHeight, setScrollVelocity, schedulePrefetch } = deps;
  const el = scroller();
  if (!el || !captureDrawnScroller(el, frame, viewShown)) return;
  foldHeldOutOfView();
  for (const id of pendingBubbleMeasures) {
    const index = unitIndexOf(id);
    if (index >= 0) measureUnitAt(index);
  }
  pendingBubbleMeasures.clear();
  // Translate row height deltas against the previous intent before deciding whether the reader moved.
  applyAboveCompensation();
  const scrollTop = el.scrollTop;
  const userDelta = captureScrollDelta(el, scrollTop, frame, viewHeight);
  setScrollVelocity(userDelta);
  if (advanceSmoothScroll(frame, scrollTop)) {
    schedulePrefetch();
    return;
  }
  recordReaderScroll(deps, scrollTop, userDelta);
  requestOlderPage(deps, scrollTop);
  schedulePrefetch();
}

type WritePhase = FrameReads & {
  props: Pick<ChatRootProps, 'onActiveUserMessageVisibilityChange'>;
  canvas: () => HTMLDivElement | undefined;
  rowEls: ReadonlyMap<number, HTMLDivElement>;
  placeRow: (el: HTMLElement, index: number, top: number) => void;
  visible: () => number[];
  setVisible: (indices: number[]) => void;
  setTotalHeight: (height: number) => void;
  contentH: () => number;
  projectAnchor: (mode: ScrollMode) => void;
  requestFrame: () => void;
  computeVisible: () => number[];
  emitViewportProtection: (indices: readonly number[]) => void;
  computeActiveUserVisible: (scrollTop: number, viewHeight: number, padTop: number) => boolean;
};

function publishTotal(deps: WritePhase): void {
  deps.frame.totalDirty = false;
  deps.setTotalHeight(deps.virt.total());
}

function projectAndCapture(deps: WritePhase): void {
  deps.frame.needsProject = false;
  deps.projectAnchor(deps.anchor());
  const el = deps.scroller();
  if (el) deps.frame.shadowScrollTop = el.scrollTop;
}

function projectAfterSettle(deps: WritePhase): void {
  const { frame } = deps;
  if (!frame.needsProject) return;
  // Coalesce projection into one correction. Keep the frame scheduled during an input gesture so the correction is not lost.
  if (performance.now() - frame.lastUserScrollAt > SCROLL_SETTLE_MS) projectAndCapture(deps);
  else deps.requestFrame();
}

function settleMountedRows(deps: WritePhase): number[] {
  const { frame, anchor, units, virt, visible, setVisible, computeVisible, applyAboveCompensation } = deps;
  let nextVisible = computeVisible();
  // @@@tail-settles-before-paint: project the tail in the frame where its newly mounted rows measure. Keep existing nodes until then.
  const followingTail = anchor().kind === 'tail' && performance.now() - frame.lastUserScrollAt > SCROLL_SETTLE_MS;
  setVisible(followingTail ? keepMounted(untrack(visible), nextVisible, units().length, virt) : nextVisible);
  applyAboveCompensation();
  if (!followingTail) return nextVisible;
  if (frame.totalDirty && frame.needsProject) {
    publishTotal(deps);
    projectAndCapture(deps);
    nextVisible = computeVisible();
  }
  setVisible(nextVisible);
  applyAboveCompensation();
  return nextVisible;
}

// The layout commit owns row placement and only writes canvas height when it changes.
function commitLayout(deps: WritePhase, next: LayoutSnapshot, nextVisible: number[]): void {
  const { frame, canvas, setVisible, padTop, rowEls, placeRow, virt } = deps;
  const previous = frame.lastLayout;
  if (!previous || previous.canvasHeight !== next.canvasHeight) {
    const el = canvas();
    if (el) el.style.height = `${next.canvasHeight}px`;
  }
  setVisible(nextVisible);
  const padding = padTop();
  for (const index of nextVisible) {
    const el = rowEls.get(index);
    if (el) placeRow(el, index, virt.top(index) + padding);
  }
  frame.lastLayout = next;
}

export function writeViewportFrame(deps: WritePhase): boolean {
  const { frame, props, padTop, contentH, emitViewportProtection, emitAtBottom, anchor, maxScrollTop,
    virt, applyAboveCompensation, computeActiveUserVisible } = deps;
  if (frame.skipped) return false;
  if (frame.totalDirty) publishTotal(deps);
  applyAboveCompensation();
  projectAfterSettle(deps);
  const nextVisible = settleMountedRows(deps);
  const padding = padTop();
  const next: LayoutSnapshot = {
    start: nextVisible[0] ?? 0,
    end: nextVisible[nextVisible.length - 1] ?? -1,
    canvasHeight: contentH(),
  };
  commitLayout(deps, next, nextVisible);
  emitViewportProtection(nextVisible);

  emitAtBottom(anchor().kind === 'tail' && maxScrollTop() - frame.shadowScrollTop <= SCROLL_END_EPSILON_PX);
  frame.lastTopUnitIndex = virt.findIndex(Math.max(0, frame.shadowScrollTop - padding));
  if (props.onActiveUserMessageVisibilityChange) {
    const visible = computeActiveUserVisible(frame.shadowScrollTop, frame.shadowViewHeight, padding);
    if (visible !== frame.lastActiveUserVisible) {
      frame.lastActiveUserVisible = visible;
      props.onActiveUserMessageVisibilityChange(visible);
    }
  }
  return false;
}
