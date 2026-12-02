import { createEffect, createMemo } from 'solid-js';
import type { ChatRootProps } from '../ChatRoot';
import type { ChatContext } from '../chat-context';
import type { ChatCaches } from '../core/caches';
import { collectSubagentRoster } from '../lib/subagent-roster';
import type { ChatMessage, TranscriptTurn } from '../model';
import type { ChatState } from '../state/chat-state';
import { withContinuedActiveTurn } from '../state/conversation-segments';
import { isDeliveredFromAgent, type UnitsView } from '../state/flatten';
import { latestVisibleTurnId, pendingPromptLanded, projectPendingMessages, type PendingMessageProjectionCache } from '../state/pending-prompt';
import { segmentCtxFor } from '../state/segment-ctx';
import { isEmptyAgentTurn } from '../state/turn-fold';

/** Normalize the state prop so all computations follow the current model. */
export function chatStateAccessor(props: Pick<ChatRootProps, 'state'>): () => ChatState {
  return typeof props.state === 'function' ? props.state : () => props.state as ChatState;
}

export function createTranscriptProjection(state: () => ChatState, context: () => ChatContext) {
  const pendingMessageCache: PendingMessageProjectionCache = new WeakMap();
  const projectedInputs = createMemo(() => {
    const current = state();
    const projected = projectPendingMessages(current.transcript.state.committedTurns, current.transcript.state.activeTurnSnapshot,
      current.session.state.pendingMessages, pendingMessageCache);
    // Running continuations render with the previous turn (#2587).
    return context().theme.layout.agentConversation ? withContinuedActiveTurn(projected) : projected;
  });
  const projectedCommitted = createMemo(() => projectedInputs().committed, undefined,
    { equals: (a, b) => a.length === b.length && a.every((turn, index) => turn === b[index]) });
  return { projectedInputs, projectedCommitted };
}

export function createViewportSegmenter(state: () => ChatState, context: () => ChatContext, caches: () => ChatCaches,
  projectedCommitted: () => readonly TranscriptTurn[]) {
  const latestTurnId = createMemo(() => latestVisibleTurnId(state().transcript.state.activeTurnSnapshot,
    state().transcript.state.committedTurns, state().session.state.pendingPrompt, state().session.state.pendingMessages));
  // Only an empty acknowledgement depends on being latest. Use a stable non-matching id in the other cases so the
  // committed tier stays put on pending input. Undefined would fall back to the committed tail.
  const committedLatestTurnId = createMemo(() => {
    const id = latestTurnId();
    return projectedCommitted().some(turn => turn.id === id && isEmptyAgentTurn(turn)) ? id : '';
  });
  const segmentCtx = (active = false) => segmentCtxFor(context(), state(), caches(), active,
    active ? latestTurnId() : committedLatestTurnId());
  return { latestTurnId, segmentCtx };
}

export function watchPendingPromptLanding(state: () => ChatState): void {
  let previousTurns = state().transcript.state.committedTurns;
  createEffect(() => {
    const current = state();
    const pending = current.session.state.pendingPrompt;
    const committed = current.transcript.state.committedTurns;
    const hasActiveTurn = current.transcript.state.activeTurnSnapshot !== null;
    if (pending && (pending.delivery
      ? pendingPromptLanded(pending, [...committed, ...(current.transcript.state.activeTurnSnapshot ? [current.transcript.state.activeTurnSnapshot] : [])])
      : hasActiveTurn || (!pending.held && committed !== previousTurns))) {
      current.session.setPendingPrompt(null);
    }
    previousTurns = committed;
  });
}

/**
 * The only row with a final reply footer is the settled transcript's last assistant message.
 * Runtime generation and the live subagent roster both have to be quiet. A later process row or
 * user message leaves the transcript without a final reply, while day labels and background rows are skipped.
 */
export function finalReplyItemId(state: () => ChatState, units: () => UnitsView): string | null {
  const current = state();
  if (current.session.state.generating) return null;
  if (current.transcript.state.activeTurnSnapshot !== null) return null;
  if (collectSubagentRoster(current.transcript.state.committedTurns, null, '').length > 0) return null;
  const rendered = units();
  for (let i = rendered.length - 1; i >= 0; i--) {
    const unit = rendered.at(i);
    if (!unit || unit.kind === 'day-separator' || unit.kind === 'background-tasks') continue;
    if (unit.kind !== 'message') return null;
    const message = unit.data as ChatMessage;
    return message.role === 'assistant' && !message.hookNotice ? unit.itemId : null;
  }
  return null;
}

export function findLastUserMessageId(turns: readonly TranscriptTurn[]): string | null {
  for (let turnIndex = turns.length - 1; turnIndex >= 0; turnIndex--) {
    const turn = turns[turnIndex];
    for (let itemIndex = turn.items.length - 1; itemIndex >= 0; itemIndex--) {
      const item = turn.items[itemIndex];
      // Agent deliveries are not reader input and cannot take the latest reader's pin.
      if (item.kind === 'message' && item.role === 'user' && !isDeliveredFromAgent(item)) return item.id;
    }
  }
  return null;
}

function latestActiveUserMessageId(active: TranscriptTurn): string | null {
  for (let i = active.items.length - 1; i >= 0; i--) {
    const item = active.items[i];
    if (item && item.kind === 'message' && item.role === 'user' && !isDeliveredFromAgent(item)) return item.id;
  }
  return null;
}

export function lastUserUnitIndex(state: () => ChatState, firstUnitIndexOf: (id: string) => number): number {
  const transcript = state().transcript.state;
  const active = transcript.activeTurnSnapshot;
  let target = active ? latestActiveUserMessageId(active) : state().session.state.pendingPrompt?.id ?? null;
  if (target === null) target = findLastUserMessageId(transcript.committedTurns);
  return target === null ? -1 : firstUnitIndexOf(target);
}

export function activeTranscriptItemIds(state: () => ChatState): Set<string> {
  const active = state().transcript.state.activeTurnSnapshot;
  const ids = new Set(active?.items.map(item => item.id) ?? []);
  const pendingPrompt = state().session.state.pendingPrompt;
  if (pendingPrompt) ids.add(pendingPrompt.id);
  return ids;
}
