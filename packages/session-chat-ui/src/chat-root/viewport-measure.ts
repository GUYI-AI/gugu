import { createEffect, untrack } from 'solid-js';
import type { ChatContext } from '../chat-context';
import { UNIT_REGISTRY } from '../components/engine/unit-registry';
import type { MeasureCtx } from '../core/define';
import { genericEstimate } from '../core/layout/generic-estimate';
import { unitReservedHeight, type RenderUnit } from '../core/units';
import type { Virtualizer } from '../core/virtualizer';
import type { ChatItem } from '../model';
import type { ChatState, ScrollMode } from '../state/chat-state';
import type { UnitsView } from '../state/flatten';
import type { CommittedBuild } from './committed-tier';
import type { FrameState } from './frame-state';

type ColumnReads = {
  widthProbe: () => HTMLDivElement | undefined;
  virt: Virtualizer;
  containerWidth: () => number;
  setContainerWidth: (width: number) => void;
  anchor: () => ScrollMode;
  setAnchor: (mode: ScrollMode) => void;
  unitIndexOf: (id: string, edge: 'top' | 'bottom') => number;
  measureUnitAt: (index: number) => void;
};

// @@@width-keeps-the-reading-spot: a different width can rewrap the anchor row. Keep the same share of that row.
function setContentColumnWidth(width: number, deps: ColumnReads): void {
  const { virt, containerWidth, setContainerWidth, anchor, setAnchor, unitIndexOf, measureUnitAt } = deps;
  if (width === containerWidth()) return;
  const mode = anchor();
  const index = mode.kind === 'anchor' && mode.edge === 'top' ? unitIndexOf(mode.itemId, mode.edge) : -1;
  if (mode.kind !== 'anchor' || index < 0) return void setContainerWidth(width);
  const before = virt.size(index);
  setContainerWidth(width);
  measureUnitAt(index);
  if (before > 0 && virt.size(index) !== before) setAnchor({ ...mode, offset: (mode.offset * virt.size(index)) / before });
}

export function updateViewportColumn(deps: ColumnReads, boxWidth?: number): void {
  // Use ResizeObserver's box when present to avoid another layout after an earlier observer remeasured rows.
  const width = boxWidth ?? deps.widthProbe()?.getBoundingClientRect().width ?? 0;
  if (width > 0) setContentColumnWidth(width, deps);
}

type UnitMeasurement = {
  viewShown: () => boolean;
  units: () => UnitsView;
  viewState: () => ChatState['viewState'];
  measureContext: (insetX?: number) => MeasureCtx;
  virt: Virtualizer;
  onHeightChanged: (index: number, delta: number) => void;
};

export function measureViewportUnit(deps: UnitMeasurement, index: number): void {
  const { viewShown, units, viewState, measureContext, virt, onHeightChanged } = deps;
  if (!viewShown()) return;
  const unit = units().at(index);
  if (!unit) return;
  // Folded activity owns zero height (or the closing tween). Prefetch must not restore its full height.
  if (unit.activityFold && !viewState().isCollapsed(unit.activityFold)) return;
  const unitDef = UNIT_REGISTRY[unit.kind];
  if (!unitDef) return;
  const ctx = measureContext(unit.chrome?.insetX ?? 0);
  const contentH = unitDef.measure(unit.data, ctx, unitDef.vars ?? {});
  const delta = virt.setSize(index, unitReservedHeight(unit, contentH));
  if (delta !== 0) onHeightChanged(index, delta);
}

type VirtualizerCountReads = {
  units: () => UnitsView;
  theme: () => ChatContext['theme'];
  estimateContext: () => MeasureCtx;
  state: () => ChatState;
  tweenHeight: (id: string) => number | undefined;
  viewState: () => ChatState['viewState'];
  committedUnits: () => CommittedBuild['units'];
  committedBuild: () => CommittedBuild | undefined;
  virt: Virtualizer;
  refreshTotal: () => void;
  consumeRebuildPosition: () => { itemId: string; top: number } | null;
  frame: FrameState;
  shiftScrollBy: (delta: number) => void;
};
type SizedSlots = { committedLength: number; activeIds: (string | undefined)[] };

function estimateInitialHeight(deps: VirtualizerCountReads, state: ChatState, hasSnapshot: boolean,
  context: MeasureCtx, unit: RenderUnit | undefined): number {
  if (!unit) return 60;
  // Mounted measurement, then the saved height, then the cheap estimate.
  const live = deps.tweenHeight(unit.id);
  if (live !== undefined) return live;
  if (unit.activityFold && !deps.viewState().isCollapsed(unit.activityFold)) return 0;
  if (hasSnapshot) {
    const snapped = state.heightmap.get(unit.id);
    if (snapped !== undefined) return snapped;
  }
  const unitDef = UNIT_REGISTRY[unit.kind];
  const unitCtx = { ...context, width: Math.max(0, context.width - 2 * (unit.chrome?.insetX ?? 0)) };
  const contentH = unitDef?.estimate?.(unit.data, unitCtx, unitDef.vars ?? {})
    ?? genericEstimate(unit.data as unknown as ChatItem, unitCtx);
  return unitReservedHeight(unit, contentH);
}

function syncSizedSlots(deps: VirtualizerCountReads, slots: SizedSlots, units: UnitsView,
  seed: (index: number) => number): void {
  const { virt, committedUnits } = deps;
  const committedLength = committedUnits().length;
  // @@@sizes-follow-units: a moved active row cannot inherit the old occupant's size. Committed moves already reseed.
  for (let i = Math.min(slots.committedLength, committedLength); i < Math.min(virt.count, units.length); i++) {
    const before = i >= slots.committedLength ? slots.activeIds[i - slots.committedLength] : undefined;
    if (units.at(i)?.id !== before) virt.setSize(i, seed(i));
  }
  virt.setCount(units.length, seed);
  slots.committedLength = committedLength;
  slots.activeIds = [];
  for (let i = committedLength; i < units.length; i++) slots.activeIds.push(units.at(i)?.id);
}

export function watchVirtualizerCount(deps: VirtualizerCountReads): void {
  const { units, theme, estimateContext, state, refreshTotal, consumeRebuildPosition, committedBuild,
    frame, shiftScrollBy, virt } = deps;
  const slots: SizedSlots = { committedLength: 0, activeIds: [] };
  createEffect(() => {
    const rendered = units();
    theme();
    untrack(() => {
      const context = estimateContext();
      const current = state();
      const hasSnapshot = current.heightmap.lastWidth > 0;
      syncSizedSlots(deps, slots, rendered, index => estimateInitialHeight(deps, current, hasSnapshot, context, rendered.at(index)));
      refreshTotal();
      const moved = consumeRebuildPosition();
      const now = moved ? committedBuild()!.indexById.get(moved.itemId) : undefined;
      // A skipped scroller preserves its frozen offset; its next drawn frame projects the surviving anchor.
      if (moved && now !== undefined && !frame.skipped) shiftScrollBy(virt.top(now) - moved.top);
      frame.needsProject = true;
    });
  });
}
