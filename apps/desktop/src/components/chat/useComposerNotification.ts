import { useMemo } from 'react'
import type { GroupAgentItem } from '@gugu/core/shared/types/chat'
import { buildRosterNameIndex } from '@gugu/core/shared/rosterNameMatching.mjs'
import type { GroupRosterCandidate, MentionCandidate } from '@/lib/mention'
import { citeRecipientIds } from '@/lib/citedFileEditors'
import { replica, useReplica } from '@/lib/replica'
import type { SessionAnnotation } from '@renderer/features/sessions/annotations/session-annotations'
import { composerAddress } from './composerAddress'
import { composerNotification } from './composerNotificationModel'
import { notificationAudience } from './notificationAudience'

const citedRecipients = replica({
  name: 'composerCitedRecipients', scope: 'account', keep: 0,
  read: (_owner: string, chatId: string, text: string, senderId: string, members: readonly string[]) => citeRecipientIds(chatId, text, senderId, members),
})

export function useComposerNotification(input: {
  enabled: boolean; text: string; chatId?: string | null; currentUserId?: string | null
  members: GroupRosterCandidate[]; mentionMembers: MentionCandidate[]; agents?: GroupAgentItem[] | null
  mentionIds: string[]; sendsAttachments: boolean; replyId?: string | null; annotations?: readonly SessionAnnotation[]
}) {
  const index = useMemo(() => buildRosterNameIndex(input.members), [input.members])
  const address = composerAddress({ ...input, group: true, index, roster: input.members,
    members: input.mentionMembers, sender: input.currentUserId, annotations: input.annotations ?? [] })
  const enabled = input.enabled && !!input.text.trim() && !!input.agents
  const files = useReplica(citedRecipients, enabled ? address.files : null)
  // With no file citation the address is complete. When a cited file is still
  // loading, wait for its authors before asking whom the draft will notify.
  const authors = !address.files ? [] : files.state === 'value' && !files.error ? files.value : null
  const audience = useReplica(notificationAudience, enabled && input.chatId && authors !== null
    ? [input.chatId, address.recipients(authors), input.replyId ?? null] : null)
  return audience.state === 'value' && !audience.error && input.agents
    ? composerNotification(audience.value, input.members, input.agents, address.explicit) : null
}
