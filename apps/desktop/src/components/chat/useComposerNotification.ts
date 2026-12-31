import type { ReplySource } from '@gugu/core/shared/replyDelivery'
import type { GroupAgentItem } from '@gugu/core/shared/types/chat'
import type { GroupRosterCandidate } from '@/lib/mention'
import { useReplica } from '@/lib/replica'
import { annotationFileItemId, annotationMessageSource } from '@renderer/features/sessions/annotations/session-annotations'
import type { ComposerDelivery } from './composerAddress'
import { composerNotification } from './composerNotificationModel'
import { notificationAudience, type CommentedOn } from './notificationAudience'

const lookupStatus = (shown: boolean, failed: boolean, looking: boolean) =>
  !shown ? null : failed ? 'error' as const : looking ? 'pending' as const : null

/** Whether a draft still being looked up is sure to name its recipients: a reply is, except to a message of your own that named no one. */
const lineToCome = (named: boolean, reply: ReplySource | undefined, userId: string | null | undefined) =>
  named || (reply && (reply.sender_user_id !== userId || reply.to_user_ids?.length)) ? 'directed' as const : 'open' as const

export function useComposerNotification(input: {
  enabled: boolean; phone?: boolean; chatId?: string | null; members: GroupRosterCandidate[]; agents?: GroupAgentItem[] | null
  plan: ComposerDelivery; reply?: ReplySource; userId?: string | null
}) {
  const { plan } = input
  const namesAgents = !!input.phone && input.members.some(member => member.type === 'agent')
  // The line needs the roster only for roles, and for whether the room has agents at all: the phone knows the latter.
  const agents = input.agents ?? (namesAgents ? [] : null)
  const shown = input.enabled && !!input.chatId && !!agents
  // Of the comments, the server reads only the file or message each is on, so that is all the preview asks with:
  // nothing to build and nothing to ask again while a comment's words change.
  const commented = plan.annotations.flatMap((item): CommentedOn[] => {
    const fileItemId = annotationFileItemId(item), source = annotationMessageSource(item)
    return fileItemId ? [{ fileItemId }] : source ? [{ source }] : []
  })
  const audience = useReplica(notificationAudience, shown && input.chatId
    ? [input.chatId, plan.named.length ? plan.named : null, plan.replyId, commented.length ? commented : null] : null)
  const preview = shown && audience.state === 'value' && agents
    ? composerNotification(audience.value, input.members, agents, plan.explicit, namesAgents) : null
  // Someone the answer names may not be among the members read so far: the phone keeps its row until they are.
  const status = lookupStatus(shown, audience.state !== 'unknown' && !!audience.error,
    audience.state === 'unknown' || (namesAgents && !preview))
  return { preview, status, coming: status === 'pending' && namesAgents ? lineToCome(plan.named.length > 0, input.reply, input.userId) : null }
}
