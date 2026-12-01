import { createComputed, createEffect, createMemo, on, onCleanup, untrack } from 'solid-js';
import type { ChatContext } from '../chat-context';
import { createActivityGeometry } from '../components/engine/activity-geometry';
import { CONVERSATION_PREVIEW_MAX_H } from '../components/engine/row-metrics';
import type { TweenRegistry } from '../components/engine/tween-registry';
import { UNIT_REGISTRY } from '../components/engine/unit-registry';
import { conversationBubbleKey } from '../components/rows/message/conversation-body';
import type { MeasureCtx } from '../core/define';
import { unitReservedHeight, type RenderUnit } from '../core/units';
import type { Virtualizer } from '../core/virtualizer';
import type { ChatMessage, TranscriptTurn } from '../model';
import { latestViewerInput, resetActivityOnInput } from '../state/activity-boundary';
import type { joinedActivityLanes } from '../state/activity-lanes';
import type { ChatState } from '../state/chat-state';
import type { UnitsView } from '../state/flatten';
import { activeTurnWithInputs, type projectPendingMessages } from '../state/pending-prompt';
import type { FrameState } from './frame-state';

type ActivityView = {
  frame: FrameState;
  scroller: () => HTMLDivElement | undefined;
  units: () => UnitsView;
  virt: Virtualizer;
  unitIndexOf: (id: string) => number;
  padTop: () => number;
  viewHeight: () => number;
  viewState: () => ChatState['viewState'];
  latestConversationMessageId: () => string | null;
  pendingBubbleMeasures: Set<string>;
};

function baseBubbleItemId(id: string): string {
  return id.replace(/:batch-\d+$/, '');
}

function bubbleUnitIndex(id: string, { units, unitIndexOf }: ActivityView): number {
  const us = units();
  let index = unitIndexOf(baseBubbleItemId(id));
  // The first unit holding the item can be a sticky lane around the actual bubble.
  while (index >= 0 && index < us.length && !(us.at(index)!.kind === 'message' && (us.at(index)!.data as ChatMessage).id === id)) index++;
  return index < us.length ? index : -1;
}

function unitInView(index: number, { scroller, frame, virt, padTop, viewHeight }: ActivityView): boolean {
  const el = scroller();
  if (!el || frame.skipped || index < 0) return false;
  const top = virt.top(index) + padTop(), scrollTop = el.scrollTop;
  return top < scrollTop + viewHeight() && top + virt.size(index) > scrollTop;
}

function bubbleToHold(id: string, deps: ActivityView): string | undefined {
  const index = bubbleUnitIndex(id, deps);
  const item = index >= 0 ? deps.units().at(index)!.data as ChatMessage : undefined;
  const key = item && conversationBubbleKey(item);
  if (key && !deps.viewState().isCollapsed(key) && deps.virt.size(index) > CONVERSATION_PREVIEW_MAX_H && unitInView(index, deps)) return key;
}

export function watchHeldBubble(deps: ActivityView): () => void {
  const { latestConversationMessageId, viewState, pendingBubbleMeasures } = deps;
  // @@@fold-out-of-view: hold the former newest bubble while the reader can see it. The fold lands off screen.
  let heldOpen: { key: string; bubbleId: string } | null = null;
  const foldHeld = () => {
    if (!heldOpen) return;
    viewState().setCollapsed(heldOpen.key, false);
    pendingBubbleMeasures.add(baseBubbleItemId(heldOpen.bubbleId));
    heldOpen = null;
  };
  // A computed keeps the hold in place before rows can render a folded frame.
  createComputed(on(latestConversationMessageId, (next, previous) => {
    if (!previous || previous === next) return;
    untrack(() => {
      const key = bubbleToHold(previous, deps);
      if (key) {
        foldHeld();
        viewState().setCollapsed(key, true);
        heldOpen = { key, bubbleId: previous };
        return;
      }
      pendingBubbleMeasures.add(baseBubbleItemId(previous));
    });
  }));
  return () => { if (heldOpen && !unitInView(bubbleUnitIndex(heldOpen.bubbleId, deps), deps)) foldHeld(); };
}

type ActivityGeometryInputs = {
  virt: Virtualizer;
  tweenRegistry: TweenRegistry;
  onHeightChanged: (index: number, delta: number) => void;
  state: () => ChatState;
  units: () => UnitsView;
  activityLaneRanges: () => ReturnType<typeof joinedActivityLanes>;
  viewState: () => ChatState['viewState'];
  estimateContext: () => MeasureCtx;
};

function estimateLaneUnit(unit: RenderUnit, estimateContext: () => MeasureCtx): number {
  const def = UNIT_REGISTRY[unit.kind];
  const ctx = estimateContext();
  ctx.width = Math.max(0, ctx.width - 2 * (unit.chrome?.insetX ?? 0));
  return unitReservedHeight(unit, def?.estimate?.(unit.data, ctx, def.vars ?? {}) ?? 80);
}

export function watchActivityGeometry(deps: ActivityGeometryInputs) {
  const { virt, tweenRegistry, onHeightChanged, state, units, activityLaneRanges, viewState, estimateContext } = deps;
  const geometry = createActivityGeometry(virt, tweenRegistry, onHeightChanged);
  onCleanup(() => geometry.dispose());
  createEffect(() => {
    const rendered = units(), ranges = activityLaneRanges(), current = state();
    const open = new Map(ranges.map(range => [range.id, viewState().isCollapsed(range.id)]));
    untrack(() => geometry.sync(current, rendered, ranges, id => open.get(id) ?? false,
      unit => estimateLaneUnit(unit, estimateContext)));
  });
  return geometry;
}

type ActivityBoundaryInputs = {
  context: () => ChatContext;
  state: () => ChatState;
  theme: () => ChatContext['theme'];
  projectedCommitted: () => readonly TranscriptTurn[];
  projectedInputs: () => ReturnType<typeof projectPendingMessages>;
  viewState: () => ChatState['viewState'];
  frame: FrameState;
  requestFrame: () => void;
};

export function watchActivityInput(deps: ActivityBoundaryInputs): void {
  const { context, state, theme, projectedCommitted, projectedInputs, viewState, frame, requestFrame } = deps;
  const committedViewerInput = createMemo(() => latestViewerInput(projectedCommitted(), context().selfIdentity()?.userId));
  createEffect(() => {
    if (!theme().layout.agentConversation) return;
    const inputs = projectedInputs();
    const turn = activeTurnWithInputs(inputs.active, state().session.state.pendingPrompt, inputs.waiting, state().transcript.state.committedTurns);
    const input = turn ? latestViewerInput([turn], context().selfIdentity()?.userId, committedViewerInput()) : committedViewerInput();
    untrack(() => {
      if (resetActivityOnInput(state(), input, viewState())) {
        // Received or reconciled input may reset folds. The host's send selects its scroll intent separately.
        frame.needsProject = true;
        requestFrame();
      }
    });
  });
}

export function hoveredConversationUtterance(target: EventTarget | null, outer: HTMLElement | undefined): string | undefined {
  return target instanceof Element && outer?.contains(target)
    ? target.closest<HTMLElement>('[data-conversation-utterance]')?.dataset.conversationUtterance : undefined;
}
