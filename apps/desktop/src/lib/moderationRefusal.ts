import { CN_BUILD } from '@gugu/core/shared/region'

/** The server's permanent refusals of what a person writes (HINT): said in words, never retried. */
export const MODERATION_REFUSALS = ['content_rejected', 'account_restricted', 'friendship_unavailable', 'group_unavailable'] as const
export type ModerationRefusal = (typeof MODERATION_REFUSALS)[number]

/**
 * The database names it in `hint`; the attachments function answers 403 with the same name as its `code`. Looks through
 * `cause`, as the outbox does: a writer may wrap the server's error.
 */
export function moderationRefusal(error: unknown): ModerationRefusal | null {
  if (!CN_BUILD) return null
  for (let at = error, depth = 0; at && typeof at === 'object' && depth < 4; at = (at as { cause?: unknown }).cause, depth += 1) {
    const { hint, code } = at as { hint?: unknown; code?: unknown }
    const refusal = MODERATION_REFUSALS.find(one => one === hint || one === code)
    if (refusal) return refusal
  }
  return null
}
