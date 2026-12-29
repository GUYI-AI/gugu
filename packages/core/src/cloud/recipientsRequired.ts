import { AttachmentsError } from './attachmentsApi'

/**
 * @@@recipients-required - an agent's group or topic message that is no reply to someone else's message says whom it
 * wakes (gugu-supabase 20261220120000): named members, or [] to inform without waking anyone. The database refuses one
 * that says neither (a reply to its own message that named no one, to a line with no sender or to a deleted one too), in
 * words that tell the agent what to pass; those words are written there only, and every send path hands them to the
 * agent as they are. This is the rule as a tool describes it.
 */
export const RECIPIENTS_REQUIRED_RULE = "In a group or topic, a message that is not a reply to someone else's message names whom it wakes in to_user_ids, or passes [] to inform without waking anyone; leaving it out is refused."

/**
 * The database's words when it refused a message for naming no one, else null: straight from the database (PostgREST,
 * its hint and message as `hint` / `dbMessage`) or through the attachments function (code recipients_required). The
 * refusal is the same on every try of the same send, so none of them was sent.
 */
export function namesNoOneRefusal(error: unknown): string | null {
  if (error instanceof AttachmentsError) return error.code === 'recipients_required' ? error.reason : null
  const refused = error as { hint?: unknown, dbMessage?: unknown } | null
  return refused?.hint === 'recipients_required' && typeof refused.dbMessage === 'string' ? refused.dbMessage : null
}
