import { createSignal, untrack } from 'solid-js';
import type { ChatRootProps } from '../ChatRoot';
import type { ScrollToItemOptions } from '../commands';
import { itemScrollTarget } from '../core/scroll-to-item';
import { SCROLL_END_EPSILON_PX } from '../core/stick-to-bottom';
import { unitContainsItem } from '../core/units';
import type { Virtualizer } from '../core/virtualizer';
import type { TranscriptTurn } from '../model';
import type { joinedActivityLanes } from '../state/activity-lanes';
import type { ChatState, ScrollMode } from '../state/chat-state';
import type { UnitsView } from '../state/flatten';
import type { CommittedBuild } from './committed-tier';
import type { FrameState } from './frame-state';

type ScrollGeometry = {
  frame: FrameState;
  scroller: () => HTMLDivElement | undefined;
  state: () => ChatState;
  virt: Virtualizer;
  padTop: () => number;
  padBottom: () => number;
  maxScrollTop: () => number;
};

type IntentGeometry = ScrollGeometry & {
  props: Pick<ChatRootProps, 'stickToBottom'>;
  canvas: () => HTMLDivElement | undefined;
  contentH: () => number;
  viewHeight: () => number;
  unitIndexOf: (id: string, edge: 'top' | 'bottom') => number;
  activityLaneRanges: () => ReturnType<typeof joinedActivityLanes>;
  requestFrame: () => void;
};

// Structural equality avoids serializing on every reader scroll.
export function sameScrollMode(a: ScrollMode, b: ScrollMode): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'anchor' && b.kind === 'anchor') return a.itemId === b.itemId && a.edge === b.edge && a.offset === b.offset;
  return true;
}

export function firstScrollUnitIndex(id: string, committedBuild: () => CommittedBuild | undefined,
  committedUnits: () => CommittedBuild['units'], activeUnits: () => CommittedBuild['units']): number {
  const committedIndex = committedBuild()!.indexById.get(id);
  if (committedIndex !== undefined) return committedIndex;
  const active = untrack(activeUnits);
  const base = committedUnits().length;
  for (let i = 0; i < active.length; i++) {
    if (unitContainsItem(active[i], id)) return base + i;
  }
  return -1;
}

export function scrollItemEdgeIndex(first: number, id: string, edge: 'top' | 'bottom', units: () => UnitsView): number {
  if (first < 0 || edge === 'top') return first;
  // Bottom anchors refer to the whole source item, including every unit.
  const us = units();
  let last = first;
  while (us.at(last + 1)?.itemId === id) last++;
  return last;
}

function keepActivityCollapse(deps: IntentGeometry, mode: Extract<ScrollMode, { kind: 'anchor' }>): void {
  const { frame, activityLaneRanges, state, virt } = deps;
  const collapse = frame.activityCollapse;
  if (!collapse) return;
  // The reader's row holds still through the content-height tween, including its offscreen children.
  const lane = activityLaneRanges().find(lane => lane.id === collapse.id);
  if (!(collapse.model === state() && collapse.itemId === mode.itemId && mode.edge === 'top' && lane)
    || virt.top(lane.end) - virt.top(lane.index + 1) < 0.5) frame.activityCollapse = null;
}

function projectReadingAnchor(deps: IntentGeometry, mode: Extract<ScrollMode, { kind: 'anchor' }>,
  writeScrollTop: (top: number) => void): void {
  const { frame, unitIndexOf, virt, padTop, viewHeight, padBottom, maxScrollTop } = deps;
  const index = unitIndexOf(mode.itemId, mode.edge);
  // Reconciliation can temporarily hide a reading anchor. Only tail intent authorizes following.
  if (!(index >= 0)) return;
  const rowTop = virt.top(index) + padTop();
  const offset = mode.offset;
  keepActivityCollapse(deps, mode);
  const target = mode.edge === 'top' ? rowTop + offset : rowTop + virt.size(index) - viewHeight() + padBottom() + offset;
  const next = Math.max(0, Math.min(target, maxScrollTop()));
  // Compare to the self-write rather than reading the DOM scroll offset in the write phase.
  if (Math.abs(next - frame.expectedScrollTop) < 1) return;
  writeScrollTop(next);
}

export function createViewportIntent(deps: IntentGeometry) {
  const { state, frame, scroller, canvas, contentH, maxScrollTop, requestFrame, props } = deps;
  const [anchor, setAnchorSignal] = createSignal<ScrollMode>(untrack(state).scroll.get(), { equals: sameScrollMode });
  const setAnchor = (mode: ScrollMode) => {
    frame.activityCollapse = null;
    setAnchorSignal(mode);
    state().scroll.set(mode);
  };
  const writeScrollTop = (top: number) => {
    const el = scroller();
    if (!el) return;
    // Flush the new canvas height before writing so the browser cannot clamp against the old one.
    const canvasEl = canvas();
    if (canvasEl) canvasEl.style.height = `${contentH()}px`;
    const clamped = Math.max(0, Math.min(top, maxScrollTop()));
    el.scrollTop = clamped;
    frame.expectedScrollTop = clamped;
    frame.aboveResidue = 0;
    requestFrame();
  };
  const projectAnchor = (mode: ScrollMode) => {
    if (!scroller()) return;
    if (mode.kind === 'anchor') return projectReadingAnchor(deps, mode, writeScrollTop);
    if (props.stickToBottom !== false) writeScrollTop(maxScrollTop());
  };
  return { anchor, setAnchorSignal, setAnchor, writeScrollTop, projectAnchor };
}

export function createItemScrollEpoch(state: () => ChatState) {
  let generation = 0;
  const begin = () => {
    const model = state();
    const current = ++generation;
    return () => current === generation && state() === model;
  };
  const invalidate = () => { generation++; };
  return { begin, invalidate };
}

export function abortViewportSmoothScroll({ frame, scroller }: Pick<ScrollGeometry, 'frame' | 'scroller'>): void {
  // An already queued animation step may still land after the instant self-write.
  if (frame.smoothScrolling) {
    const el = scroller();
    if (el) {
      const at = el.scrollTop;
      el.scrollTop = at;
      frame.expectedScrollTop = el.scrollTop;
    }
  }
  frame.smoothScrollTarget = undefined;
  frame.lastUserScrollAt = 0;
}

type ScrollActions = ScrollGeometry & {
  units: () => UnitsView;
  setAnchor: (mode: ScrollMode) => void;
  writeScrollTop: (top: number) => void;
  itemScrollEpoch: ReturnType<typeof createItemScrollEpoch>;
};

function smoothScroll(el: HTMLDivElement, frame: FrameState, top: number): void {
  frame.smoothScrolling = true;
  frame.smoothScrollTarget = top;
  el.scrollTo({ top, behavior: 'smooth' });
}

export function scrollViewportToTop(deps: ScrollActions, opts?: { behavior?: ScrollBehavior }): void {
  const { frame, scroller, units, padTop, setAnchor, writeScrollTop } = deps;
  const el = scroller();
  if (!el) return;
  const firstUnit = units().at(0);
  if (firstUnit) setAnchor({ kind: 'anchor', itemId: firstUnit.itemId, edge: 'top', offset: -padTop() });
  if (opts?.behavior === 'smooth') smoothScroll(el, frame, 0);
  else writeScrollTop(0);
}

export function scrollViewportToBottom(deps: ScrollActions, opts?: { behavior?: ScrollBehavior }): void {
  const { frame, scroller, maxScrollTop, setAnchor, writeScrollTop } = deps;
  const el = scroller();
  if (!el) return;
  const target = maxScrollTop();
  setAnchor({ kind: 'tail' });
  // A zero-length animation would start a settle window that briefly prevents following a just-sent row.
  if (opts?.behavior === 'smooth' && target - el.scrollTop > SCROLL_END_EPSILON_PX) smoothScroll(el, frame, target);
  else writeScrollTop(target);
}

function measureItemSpan(units: UnitsView, id: string, virt: Virtualizer): { index: number; height: number } | null {
  let index = -1;
  for (let i = 0; i < units.length; i++) {
    if (unitContainsItem(units.at(i), id)) { index = i; break; }
  }
  if (index < 0) return null;
  let height = 0;
  for (let i = index; i < units.length; i++) {
    if (!unitContainsItem(units.at(i), id)) break;
    height += virt.size(i);
  }
  return { index, height };
}

function showProcessStep(el: HTMLDivElement, id: string, ownsScroll: () => boolean): void {
  requestAnimationFrame(() => {
    if (!ownsScroll()) return;
    const step = Array.from(el.querySelectorAll<HTMLElement>('[data-process-step]')).find(node => node.dataset.itemId === id);
    const viewport = step?.closest<HTMLElement>('[data-slot="conversation-process-steps"]');
    if (step && viewport) {
      viewport.scrollTop += step.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
      viewport.dispatchEvent(new Event('scroll'));
    }
  });
}

export function scrollViewportToItem(deps: ScrollActions, id: string, opts?: ScrollToItemOptions): void {
  const { frame, scroller, units, virt, padTop, padBottom, setAnchor, writeScrollTop, itemScrollEpoch } = deps;
  const el = scroller();
  if (!el) return;
  const ownsScroll = itemScrollEpoch.begin();
  const us = units();
  const span = measureItemSpan(us, id, virt);
  if (!span) return;
  const { index, height } = span;

  const align = opts?.align ?? 'start';
  const extraOffset = opts?.offset ?? 0;
  const behavior = opts?.behavior ?? 'auto';
  const computeTarget = () => itemScrollTarget({ rowTop: virt.top(index) + padTop(), rowHeight: height,
    viewportHeight: Math.max(0, el.clientHeight - padBottom()), align, offset: extraOffset });
  const target = computeTarget();
  if (us.at(index)?.children) showProcessStep(el, id, ownsScroll);

  // Preserve the chosen edge when, for example, end alignment follows a composer resize.
  const unit = us.at(index);
  if (unit) {
    const newOffset = target - (virt.top(index) + padTop());
    setAnchor({ kind: 'anchor', itemId: unit.itemId, edge: align === 'end' ? 'bottom' : 'top',
      offset: align === 'end' ? extraOffset : newOffset });
  }
  if (behavior === 'smooth') smoothScroll(el, frame, target);
  else {
    writeScrollTop(target);
    requestAnimationFrame(() => {
      if (!ownsScroll()) return;
      writeScrollTop(computeTarget());
    });
  }
}

// An older page rebuilds the committed tier while retaining the reader's row by identity.
export function prependOlderPage(state: () => ChatState, turns: TranscriptTurn[]): void {
  if (turns.length > 0) state().transcript.history.prepend(turns);
}
