import { createComputed, createSignal, on, onCleanup, untrack } from 'solid-js';
import type { Virtualizer } from '../core/virtualizer';
import type { ChatState, ScrollMode } from '../state/chat-state';
import type { CommittedBuild } from './committed-tier';
import type { FrameState } from './frame-state';

type RebuildPosition = { itemId: string; top: number };
type RebuildInputs = {
  committedBuild: () => CommittedBuild | undefined;
  virt: Virtualizer;
  frame: FrameState;
  anchor: () => ScrollMode;
  setAnchor: (mode: ScrollMode) => void;
  viewHeight: () => number;
  padTop: () => number;
  padBottom: () => number;
  invalidateItemScroll: () => void;
  snapshotInto: (model: ChatState, committed: CommittedBuild['units']) => void;
};

function findSurvivingRow(previous: CommittedBuild, build: CommittedBuild, itemId: string, from: number) {
  let last = from;
  while (previous.units[last + 1]?.itemId === itemId) last++;
  const survives = (index: number) => {
    const id = previous.units[index]?.itemId;
    return id !== undefined && build.indexById.has(id);
  };
  let to = last + 1;
  while (to < previous.units.length && !survives(to)) to++;
  if (to >= previous.units.length) {
    to = from - 1;
    while (to >= 0 && !survives(to)) to--;
    if (to < 0) return;
  }
  return { to, last };
}

// @@@anchor-outlives-its-row: if a rebuild moves away the anchor's row, use the nearest surviving one at the same offset.
function keepReadingAnchor(previous: CommittedBuild, build: CommittedBuild, deps: RebuildInputs): void {
  const { anchor, virt, viewHeight, padBottom, padTop, setAnchor } = deps;
  const mode = untrack(anchor);
  if (mode.kind !== 'anchor' || build.indexById.has(mode.itemId)) return;
  const from = previous.indexById.get(mode.itemId);
  if (from === undefined) return;
  const surviving = findSurvivingRow(previous, build, mode.itemId, from);
  if (!surviving) return;
  const { to, last } = surviving;
  const position = mode.edge === 'top'
    ? virt.top(from) + mode.offset
    : virt.top(last) + virt.size(last) - viewHeight() + padBottom() - padTop() + mode.offset;
  setAnchor({ kind: 'anchor', itemId: previous.units[to]!.itemId, edge: 'top', offset: position - virt.top(to) });
}

function positionBeforeRebuild(previous: CommittedBuild, build: CommittedBuild, deps: RebuildInputs): RebuildPosition | null {
  const { anchor, frame, virt } = deps;
  keepReadingAnchor(previous, build, deps);
  const mode = untrack(anchor);
  let at = mode.kind === 'anchor' && build.indexById.has(mode.itemId) ? previous.indexById.get(mode.itemId) : undefined;
  // A reader at the tail or on the live turn is below every committed row. They move with the last one.
  if (at === undefined) {
    at = previous.units.length - 1;
    while (at >= 0 && !build.indexById.has(previous.units[at]!.itemId)) at--;
  }
  const collapsing = frame.activityCollapse?.model === build.state && mode.kind === 'anchor' && frame.activityCollapse.itemId === mode.itemId;
  return at >= 0 && !collapsing ? { itemId: previous.units[at]!.itemId, top: virt.top(at) } : null;
}

export function watchCommittedRebuild(deps: RebuildInputs): () => RebuildPosition | null {
  const { committedBuild, frame, virt, invalidateItemScroll, snapshotInto } = deps;
  let rebuiltUnder: RebuildPosition | null = null;
  // @@@swap-reseeds-virt: synchronously keep outgoing heights by identity before the count effect seeds new rows.
  createComputed(on(committedBuild, (build, previous) => {
    if (!build) return;
    if (previous?.state === build.state && !build.reseed) return;
    if (previous?.state !== build.state) invalidateItemScroll();
    else rebuiltUnder = positionBeforeRebuild(previous, build, deps);
    if (previous) snapshotInto(previous.state, previous.units);
    virt.setCount(0, () => 0);
    frame.pendingSizeDeltas = [];
  }));
  // @@@rebuild-moves-with-reader: consume this position in count sync, before the next frame reads input.
  return () => {
    const moved = rebuiltUnder;
    rebuiltUnder = null;
    return moved;
  };
}

export function snapshotViewport(target: ChatState, committed: CommittedBuild['units'], virt: Virtualizer, containerWidth: () => number): void {
  // Only committed units survive a remount. The scroll intent is already stored separately on each reader action.
  const width = untrack(containerWidth);
  const entries: Array<[string, number]> = [];
  for (let i = 0; i < committed.length; i++) {
    const unit = committed[i];
    if (unit) entries.push([unit.id, virt.size(i)]);
  }
  target.heightmap.setAll(entries);
  target.heightmap.lastWidth = width;
}

const OLDER_PAGE_LOADING_DELAY_MS = 150;

export function createOlderPageLoading(state: () => ChatState) {
  const [olderPageLoadingFor, setOlderPageLoadingFor] = createSignal<ChatState | null>(null);
  let olderPageRequest: Promise<unknown> | null = null;
  let olderPageTimer: ReturnType<typeof setTimeout> | undefined;
  const showOlderPageLoading = (request: void | Promise<unknown>) => {
    if (!(request instanceof Promise)) return;
    const model = state();
    olderPageRequest = request;
    clearTimeout(olderPageTimer);
    // Brief local reads never show the loading row. A swapped-out model keeps its own request identity.
    olderPageTimer = setTimeout(() => { if (olderPageRequest === request) setOlderPageLoadingFor(model); }, OLDER_PAGE_LOADING_DELAY_MS);
    const settle = () => {
      if (olderPageRequest !== request) return;
      olderPageRequest = null;
      clearTimeout(olderPageTimer);
      setOlderPageLoadingFor(null);
    };
    request.then(settle, settle);
  };
  onCleanup(() => { olderPageRequest = null; clearTimeout(olderPageTimer); });
  return { olderPageLoadingFor, showOlderPageLoading };
}
