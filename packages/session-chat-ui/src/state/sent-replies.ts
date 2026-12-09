import type { TranscriptTurn } from '@session-chat/model';
import { withSentReplies, type ReplyOptions } from '@gugu/session-core/session-record/sent-replies';
export { withSentReplies, sentMessagesOf } from '@gugu/session-core/session-record/sent-replies';

const settledReplies = [new WeakMap<TranscriptTurn, TranscriptTurn>(), new WeakMap<TranscriptTurn, TranscriptTurn>()] as const;

/** History replaces committed turns. Cache by identity to avoid rereading every loaded turn's receipts on rebuild. */
export function withSettledSentReplies(turn: TranscriptTurn, options: ReplyOptions = {}): TranscriptTurn {
  const cache = settledReplies[options.allDestinations ? 1 : 0];
  let projected = cache.get(turn);
  if (!projected) cache.set(turn, projected = withSentReplies(turn, options));
  return projected;
}
