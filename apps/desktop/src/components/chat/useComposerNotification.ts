import type { GroupAgentItem } from '@gugu/core/shared/types/chat'
import type { GroupRosterCandidate } from '@/lib/mention'
import { useReplica } from '@/lib/replica'
import type { ComposerDelivery } from './composerAddress'
import { composerNotification } from './composerNotificationModel'
import { notificationAudience } from './notificationAudience'

export function useComposerNotification(input: {
  enabled: boolean; chatId?: string | null; members: GroupRosterCandidate[]; agents?: GroupAgentItem[] | null
  plan: ComposerDelivery
}) {
  const { plan } = input
  const shown = input.enabled && !!input.chatId && !!input.agents
  // The plan's files are the ones its comments carry to the send: the server's default reads them alike.
  const files = plan.fileItemIds
  const named = plan.named.length ? plan.named : null
  // Without files the reading is the one a plain draft shares.
  const key: [string, string[] | null, string | null, (readonly string[])?] | null = !shown || !input.chatId ? null
    : files.length ? [input.chatId, named, plan.replyId, files] : [input.chatId, named, plan.replyId]
  const audience = useReplica(notificationAudience, key)
  const preview = shown && audience.state === 'value' && input.agents
    ? composerNotification(audience.value, input.members, input.agents, plan.explicit) : null
  const failure = audience.state !== 'unknown' && audience.error
  const status = !shown ? null : failure ? 'error' as const
    : audience.state === 'unknown' ? 'pending' as const : null
  return { preview, status }
}
