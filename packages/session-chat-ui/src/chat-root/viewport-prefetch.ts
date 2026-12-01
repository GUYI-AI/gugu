import { createEffect } from 'solid-js';
import type { UnitsView } from '../state/flatten';

// Measure more rows in the expected scroll direction, while leaving the last 3 ms of the idle slice to the browser.
const PREFETCH_AHEAD = 40;
const PREFETCH_BEHIND = 20;
const PREFETCH_MIN_REMAINING_MS = 3;

type PrefetchRange = { start: number; end: number };
type PrefetchReads = {
  viewShown: () => boolean;
  visibleRange: Readonly<PrefetchRange>;
  units: () => UnitsView;
  measureUnitAt: (index: number) => void;
  requestFrame: () => void;
};

function measureIdleSlice(deps: PrefetchReads, pending: PrefetchRange, deadline: IdleDeadline): boolean {
  const { viewShown, visibleRange, units, measureUnitAt } = deps;
  if (!viewShown()) return false;
  const { start, end } = visibleRange;
  const count = units().length;
  if (count === 0) return false;
  const ahead = Math.min(end + PREFETCH_AHEAD, count - 1);
  const behind = Math.max(start - PREFETCH_BEHIND, 0);
  if (pending.start < 0 || pending.end < 0) {
    pending.start = end + 1;
    pending.end = ahead;
  }
  let measured = 0;
  while (pending.start <= pending.end && deadline.timeRemaining() >= PREFETCH_MIN_REMAINING_MS) {
    measureUnitAt(pending.start);
    measured++;
    pending.start++;
  }
  if (pending.start > pending.end) {
    let cursor = start - 1;
    while (cursor >= behind && deadline.timeRemaining() >= PREFETCH_MIN_REMAINING_MS) {
      measureUnitAt(cursor);
      measured++;
      cursor--;
    }
  }
  return measured > 0 && pending.start <= pending.end;
}

export function createViewportPrefetch(deps: PrefetchReads) {
  let idleId: ReturnType<typeof requestIdleCallback> | null = null;
  const pending: PrefetchRange = { start: -1, end: -1 };
  const runSlice = (deadline: IdleDeadline) => {
    idleId = null;
    if (measureIdleSlice(deps, pending, deadline)) schedulePrefetch();
  };
  const schedulePrefetch = () => {
    if (!deps.viewShown() || idleId !== null) return;
    // Prefetch is optional in older WebKit. The main frame must still commit its rows.
    if (typeof requestIdleCallback !== 'function' || typeof cancelIdleCallback !== 'function') return;
    idleId = requestIdleCallback(runSlice, { timeout: 500 });
  };
  const cancelPrefetch = () => {
    if (idleId !== null) {
      cancelIdleCallback(idleId);
      idleId = null;
    }
  };
  createEffect(() => {
    if (deps.viewShown()) deps.requestFrame();
    else cancelPrefetch();
  });
  return { schedulePrefetch, cancelPrefetch };
}
