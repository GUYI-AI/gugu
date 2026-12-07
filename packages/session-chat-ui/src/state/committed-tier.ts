import type { RenderUnit, SegmentCtx } from '../core/units';
import type { TranscriptTurn } from '../model';
import { appendActivityUnits, preserveActivityIds, trailingActivity, type AgentActivityGroup } from './agent-activity';
import { conversationSpeaker, lastConversationMessage } from './conversation-density';
import { canBeContinued, continuesPreviousTurn } from './conversation-segments';
import { localDayKey } from '../lib/day-boundary';
import { isEmptyAgentTurn, joinsFoldRunAt } from './turn-fold';

/**
 * The committed tier is flattened once and then extended, on the one equation both directions rest on.
 *
 * Write `flat(T)` for a tier flattened from nothing and `flat(T | s)` for one flattened after a tier that ended in the
 * seam `s`. Where `canSplitAt(T, k)` holds,
 *
 *     flat(T) = flat(T[..k)) ⊕ flat(T[k..) | seam(flat(T[..k))))
 *
 * (`⊕` is `appendActivityUnits`). An append reads it left to right: the old tier is the prefix and only the new turns
 * are flattened. A prepend reads it for two tiers that share a suffix: `O` and `P ++ O` split at the same turn have the
 * same right-hand term whenever their prefixes end in the same seam, so that term is taken from the old build as it is.
 */
type Seam = { kind?: string; utterance?: string; dayKey?: string; speaker?: string; activity?: AgentActivityGroup };

/** Everything a tier flattened from nothing hands to the rows flattened after it. */
function seamOf(units: readonly RenderUnit[]): Seam {
  const last = units.at(-1);
  const said = lastConversationMessage(units);
  return { kind: last?.kind, utterance: last?.conversationUtterance, dayKey: announcedDayKey(units),
    speaker: said && conversationSpeaker(said), activity: trailingActivity(units) };
}

/** The calendar day a tier flattened from nothing ends on: the last one it announced. */
export function announcedDayKey(units: readonly RenderUnit[]): string | undefined {
  const day = units.findLast(unit => unit.kind === 'day-separator');
  return day && localDayKey((day.data as { startedAt: number }).startedAt);
}

function sameSeam(a: Seam, b: Seam): boolean {
  return a.kind === b.kind && a.utterance === b.utterance && a.dayKey === b.dayKey && a.speaker === b.speaker
    && JSON.stringify(a.activity) === JSON.stringify(b.activity);
}

/** `turns[index..)` can be flattened on its own after `turns[..index)`: no turn, fold or acknowledgement spans the cut. */
export function canSplitAt(turns: readonly TranscriptTurn[], index: number, ctx: SegmentCtx): boolean {
  const last = turns[index - 1];
  const first = turns[index];
  if (!last || !first) return false;
  // A new turn can move the acknowledgement or join the preceding turn's fold.
  return !isEmptyAgentTurn(last) && !joinsFoldRunAt(turns, index, ctx.foldTurnProcess === true)
    && !(ctx.agentConversation && canBeContinued(last) && continuesPreviousTurn(first, last));
}

/**
 * The units of `next`, which is `old` with older turns in front, from the units `old` was drawn with: `oldUnits` past
 * the first cut are kept as the objects they are, and only the new turns and the old ones before that cut are
 * flattened. `null` when `next` is not such a tier or no cut within one page's distance ends in the seam it had, and
 * the caller flattens the whole tier.
 */
export function prependCommittedUnits(
  old: readonly TranscriptTurn[],
  oldUnits: readonly RenderUnit[],
  next: readonly TranscriptTurn[],
  ctx: SegmentCtx,
  flatten: (turns: readonly TranscriptTurn[]) => RenderUnit[],
): RenderUnit[] | null {
  const added = next.length - old.length;
  if (added <= 0 || old.length === 0 || old.some((turn, index) => next[added + index] !== turn)) return null;
  let cut = 1;
  while (cut <= added && !(canSplitAt(old, cut, ctx) && canSplitAt(next, added + cut, ctx))) cut++;
  if (cut > added || cut >= old.length) return null;
  // What stood before the cut, flattened again: it says where the kept rows start and which seam they were laid after.
  const was = preserveActivityIds(oldUnits, flatten(old.slice(0, cut)));
  if (was.length > oldUnits.length || was.some((unit, index) => unit.id !== oldUnits[index]!.id)) return null;
  const head = preserveActivityIds(oldUnits, flatten(next.slice(0, added + cut)));
  if (!sameSeam(seamOf(was), seamOf(head))) return null;
  return appendActivityUnits(head, oldUnits.slice(was.length));
}
