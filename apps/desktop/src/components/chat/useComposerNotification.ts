import { useMemo } from 'react'
import type { TurnAnnotation } from '@gugu/core/shared/turnAnnotations'
import type { GroupAgentItem } from '@gugu/core/shared/types/chat'
import { annotatedSend } from '@renderer/features/sessions/annotations/session-annotations'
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
  // The comments as the send carries them: the server reads the files they are on, for the preview as for the insert.
  const annotations = useMemo(() => annotatedSend('', plan.annotations).annotations ?? null, [plan.annotations])
  const named = plan.named.length ? plan.named : null
  const key: [string, string[] | null, string | null, TurnAnnotation[] | null] | null = !shown || !input.chatId ? null
    : [input.chatId, named, plan.replyId, annotations]
  const audience = useReplica(notificationAudience, key)
  const preview = shown && audience.state === 'value' && input.agents
    ? composerNotification(audience.value, input.members, input.agents, plan.explicit) : null
  const failure = audience.state !== 'unknown' && audience.error
  const status = !shown ? null : failure ? 'error' as const
    : audience.state === 'unknown' ? 'pending' as const : null
  return { preview, status }
}
