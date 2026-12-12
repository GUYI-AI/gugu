import type { GroupAgentItem } from '@gugu/core/shared/types/chat'
import type { GroupRosterCandidate } from '@/lib/mention'
import { useReplica } from '@/lib/replica'
import type { ComposerDelivery, ResolvedComposerRecipients } from './composerAddress'
import { composerNotification } from './composerNotificationModel'
import { notificationAudience } from './notificationAudience'

export function useComposerNotification(input: {
  enabled: boolean; chatId?: string | null; members: GroupRosterCandidate[]; agents?: GroupAgentItem[] | null
  plan: ComposerDelivery; recipients: ResolvedComposerRecipients | null; fileLookupFailed: boolean
}) {
  const { plan, recipients } = input
  const shown = input.enabled && !!input.chatId && !!input.agents
  const audience = useReplica(notificationAudience, shown && input.chatId && recipients
    ? [input.chatId, recipients.preview, plan.replyId] : null)
  const preview = shown && audience.state === 'value' && input.agents
    ? composerNotification(audience.value, input.members, input.agents, plan.explicit) : null
  const failure = input.fileLookupFailed || (audience.state !== 'unknown' && audience.error)
  const status = !shown ? null : failure ? 'error' as const
    : recipients === null || audience.state === 'unknown' ? 'pending' as const : null
  return { preview, status }
}
