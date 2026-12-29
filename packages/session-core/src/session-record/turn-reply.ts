import { parseHookNotice } from '../acp/models/turns/hook-notice';
import type { TranscriptItem } from '../acp/models/turns/turn';
import { agentSendOf } from './reply-process';

/**
 * What one item of a turn is toward the turn's reply: the one rule every surface uses to tell the agent's answer from
 * the rest of the turn (session panel fold `turn-fold.ts`, agent conversation `conversation-process.ts`, phone).
 *
 * - `send`: the agent spoke through message_send / session_message (`agentSendOf`: not a failed or cut call);
 * - `spoken`: the agent's own words, an assistant message with text;
 * - null: anything else. A person's message is never the reply, nor a notice a hook or the harness put on the
 *   assistant channel (`parseHookNotice`, a hook `session-notice`), nor a delivery shown on the agent's side.
 */
export type ReplyRole = 'send' | 'spoken' | null;

export function replyRoleOf(item: TranscriptItem | { kind: string; role?: string; text?: string; guguDelivery?: unknown }): ReplyRole {
  if (item.kind === 'session-notice') return null;
  if (agentSendOf(item as TranscriptItem)) return 'send';
  if (item.kind !== 'message' || !('role' in item) || item.role !== 'assistant') return null;
  const text = typeof item.text === 'string' ? item.text : '';
  if (!text.trim() || parseHookNotice(text) !== null) return null;
  if ('guguDelivery' in item && item.guguDelivery) return null;
  return 'spoken';
}

/** Whether the item can be the turn's reply: the agent said it, to someone (`send`) or in its own words (`spoken`). */
export function canBeReply(item: Parameters<typeof replyRoleOf>[0]): boolean {
  const role = replyRoleOf(item);
  return role === 'send' || role === 'spoken';
}
