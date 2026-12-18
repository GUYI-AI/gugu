import { foldDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import type { TranscriptItem, TranscriptTurn } from '../acp/models/turns/turn';

/**
 * A journal turn as the timeline keeps it while it is not drawn: what places and matches it, without what is only shown.
 * Kept: the turn's own fields (id, times, outcome) but its terminals and foreground, and each item's identity (`ownIds`, `coveredBy`, `turnAnchor`), the
 * person's words (echoes of sent messages, `withoutRanInserts`), a delivery folded to its opening tags, which carry every
 * id an echo is matched by (`deliverySourceIds`). Dropped: tool input and output, the agent's words, its
 * thinking, pictures. On a real journal (431 sessions, 496 MB) this keeps 6.9%, tool output being nearly all the rest.
 * A drawn journal turn is read back whole from its line (`SessionRecordSource.readCommitted`). A v2 line holds content
 * whole wherever the record lacks it (a fill, the base of a session with no readable transcript), so v2 lines can be as
 * large as v1's were: this is how any journal line is held, not a v1 leftover.
 */
export function journalSkeleton(turn: TranscriptTurn): TranscriptTurn {
  const { terminals: _terminals, foreground: _foreground, ...kept } = turn;
  return { ...kept, items: turn.items.map(skeletonItem) };
}

const KEPT = ['kind', 'id', 'seq', 'role', 'toolCallId', 'compactionId', '_meta', 'revertAnchor', 'status', 'at'] as const;

function skeletonItem(item: TranscriptItem): TranscriptItem {
  const out: Record<string, unknown> = {};
  for (const key of KEPT) if (key in item) out[key] = (item as Record<string, unknown>)[key];
  if (item.kind === 'message' || item.kind === 'thinking') out.text = item.kind === 'message' && item.role === 'user' ? foldDeliveryEnvelope(item.text, 0) ?? item.text : '';
  if (item.kind === 'tool-group') out.children = (item.children as TranscriptItem[]).map(skeletonItem);
  return out as TranscriptItem;
}
