/**
 * Pure geometry for ChatRoot's write phase: the overscanned row range, which rows have a size, which mounted rows stay
 * mounted, and whether an item's rows intersect the viewport.
 *
 * Extracted from ChatRoot.tsx. Each function reads only its arguments (the virtualizer and the units view are passed
 * in by ChatRoot) and writes nothing: no signals, no DOM, no component state.
 */
import type { Virtualizer } from '@session-chat/core/virtualizer';
import type { UnitsView } from '@session-chat/state/flatten';

// Symmetric overscan used when idle or velocity unknown
const OVERSCAN_BASE = 12;
// Leading buffer in the direction of scroll; trailing buffer behind it
const OVERSCAN_LEADING = 20;
const OVERSCAN_TRAILING = 8;

/**
 * The inclusive row range to render around the viewport at `scrollTop` (canvas coordinates, top padding `padTop`
 * included), with a direction-aware asymmetric overscan: a larger buffer ahead of a scroll (`velocity` > 0 is down).
 */
export function overscanRange(
  virt: Pick<Virtualizer, 'range'>,
  scrollTop: number,
  viewHeight: number,
  velocity: number,
  padTop: number
): { start: number; end: number } {
  let before: number;
  let after: number;
  if (velocity > 0) {
    before = OVERSCAN_TRAILING;
    after = OVERSCAN_LEADING;
  } else if (velocity < 0) {
    before = OVERSCAN_LEADING;
    after = OVERSCAN_TRAILING;
  } else {
    before = OVERSCAN_BASE;
    after = OVERSCAN_BASE;
  }
  return virt.range(Math.max(0, scrollTop - padTop), viewHeight, before, after);
}

/** The rows in [start, end] (inclusive) that have a size: a zero-height row is left out of the visible set. */
export function sizedRows(virt: Pick<Virtualizer, 'size'>, start: number, end: number): number[] {
  const arr: number[] = [];
  for (let i = start; i <= end; i++) if (virt.size(i) > 0) arr.push(i);
  return arr;
}

/** `next` plus the rows mounted now that still name a sized unit — a set that mounts without unmounting. */
export function keepMounted(
  current: readonly number[],
  next: readonly number[],
  unitCount: number,
  virt: Pick<Virtualizer, 'size'>
): number[] {
  const n = unitCount;
  const all = new Set(next);
  for (const i of current) if (i < n && virt.size(i) > 0) all.add(i);
  return [...all].sort((a, b) => a - b);
}

/**
 * Returns true if the item whose first unit is at `idx` (that unit and the consecutive units of the same item)
 * intersects the scroll viewport [st, st+vh]; `pt` is the canvas top padding. No unit at `idx` counts as visible.
 */
export function itemBlockInView(
  us: UnitsView,
  idx: number,
  virt: Pick<Virtualizer, 'size' | 'top'>,
  st: number,
  vh: number,
  pt: number
): boolean {
  const itemId = us.at(idx)?.itemId;
  if (!itemId) return true;
  let height = 0;
  for (let ui = idx; ui < us.length; ui++) {
    const u = us.at(ui);
    if (!u || u.itemId !== itemId) break;
    height += virt.size(ui);
  }
  const top = virt.top(idx) + pt;
  const bottom = top + height;
  // Visible if the block intersects the viewport [st, st+vh].
  return top < st + vh && bottom > st;
}
