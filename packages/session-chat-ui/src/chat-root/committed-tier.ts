import { SEGMENTERS, UNIT_REGISTRY } from '../components/engine/unit-registry';
import { unitItemIds, type SegmentCtx } from '../core/units';
import type { TranscriptTurn } from '../model';
import { appendActivityUnits, preserveActivityIds, trailingActivity } from '../state/agent-activity';
import type { ChatState } from '../state/chat-state';
import { canBeContinued, continuesPreviousTurn } from '../state/conversation-segments';
import { flattenTier, lastConversationMessage, trailingDayKey } from '../state/flatten';
import { isEmptyAgentTurn, joinsFoldRunAt } from '../state/turn-fold';

/**
 * `units` is the committed prefix. `indexById` points to the first unit for each
 * item. The active tier uses `dayKey` to avoid repeating the day separator.
 * `reseed` marks a rebuild that moved numeric slots so measured heights can be kept by identity.
 */
export type CommittedBuild = {
  state: ChatState;
  source: readonly TranscriptTurn[];
  folds: Record<string, boolean>;
  publicationFailures?: ReadonlySet<string>;
  units: ReturnType<typeof flattenTier>;
  indexById: ReadonlyMap<string, number>;
  dayKey: string | undefined;
  reseed: boolean;
};

function canAppendCommitted(
  previous: CommittedBuild,
  next: readonly TranscriptTurn[],
  ctx: SegmentCtx,
  folds: CommittedBuild['folds'],
): boolean {
  const old = previous.source;
  return ctx.nativePublicationFailures === previous.publicationFailures && folds === previous.folds
    && next.length > old.length
    && (old.length === 0 || next[old.length - 1] === old[old.length - 1])
    // The previous acknowledgement stops being the latest when another turn arrives.
    && (old.length === 0 || !isEmptyAgentTurn(old[old.length - 1]))
    // An appended turn that joins the last fold or continues the last turn must rebuild the whole tier.
    && !joinsFoldRunAt(next, old.length, ctx.foldTurnProcess === true)
    && !(ctx.agentConversation && old.length > 0 && next[old.length] !== undefined
      && canBeContinued(old[old.length - 1]!) && continuesPreviousTurn(next[old.length]!, old[old.length - 1]));
}

function indexCommittedUnits(units: CommittedBuild['units'], indexById: Map<string, number>, base = 0): void {
  for (let i = 0; i < units.length; i++) {
    const unit = units[i];
    if (unit) for (const id of unitItemIds(unit)) {
      if (!indexById.has(id)) indexById.set(id, base + i);
    }
  }
}

function appendCommittedTier(
  state: ChatState,
  next: readonly TranscriptTurn[],
  ctx: SegmentCtx,
  folds: CommittedBuild['folds'],
  previous: CommittedBuild,
): CommittedBuild {
  const tail = next.slice(previous.source.length);
  const previousUnits = previous.units;
  const previousKind = previousUnits.length > 0 ? previousUnits[previousUnits.length - 1].kind : undefined;
  const newUnits = flattenTier(tail, ctx, SEGMENTERS, UNIT_REGISTRY, previousKind,
    previous.dayKey, lastConversationMessage(previousUnits), trailingActivity(previousUnits), previousUnits.at(-1));
  const indexById = new Map(previous.indexById);
  indexCommittedUnits(newUnits, indexById, previousUnits.length);
  return {
    state, source: next, folds, publicationFailures: ctx.nativePublicationFailures, units: appendActivityUnits(previousUnits, newUnits), indexById,
    dayKey: trailingDayKey(tail, previous.dayKey, ctx.latestTurnId), reseed: false,
  };
}

export function buildCommittedTier(
  state: ChatState,
  next: readonly TranscriptTurn[],
  ctx: SegmentCtx,
  folds: CommittedBuild['folds'],
  previous: CommittedBuild | undefined,
): CommittedBuild {
  // A model swap (view.setModel) starts from an empty incremental cache.
  const prev = previous && previous.state === state ? previous : undefined;
  if (prev && canAppendCommitted(prev, next, ctx, folds)) return appendCommittedTier(state, next, ctx, folds, prev);

  // Falling back covers seed, swap, prepend, structural changes, or an append joining the previous fold run.
  const previousUnits = prev?.units ?? [];
  const units = preserveActivityIds(previousUnits, flattenTier(next, ctx, SEGMENTERS, UNIT_REGISTRY));
  const indexById = new Map<string, number>();
  indexCommittedUnits(units, indexById);
  return {
    state, source: next, folds, publicationFailures: ctx.nativePublicationFailures, units, indexById,
    dayKey: trailingDayKey(next, undefined, ctx.latestTurnId),
    // Folding, prepending and tail replacement can all move units between numeric slots.
    reseed: previousUnits.some((unit, index) => units[index]?.id !== unit.id),
  };
}
