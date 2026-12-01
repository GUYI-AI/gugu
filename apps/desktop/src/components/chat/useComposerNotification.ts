import { useMemo } from 'react'
import type { GroupAgentItem } from '@gugu/core/shared/types/chat'
import { buildRosterNameIndex, resolveOpeningAgentCall } from '@gugu/core/shared/rosterNameMatching.mjs'
import { FILE_LINK_IN_TEXT } from '@gugu/core/shared/ui/guguLink'
import { resolveMentionUserIds, type GroupRosterCandidate, type MentionCandidate } from '@/lib/mention'
import { citeRecipientIds } from '@/lib/citedFileEditors'
import { replica, useReplica } from '@/lib/replica'
import type { SessionAnnotation } from '@renderer/features/sessions/annotations/session-annotations'
import { composerNotification } from './composerNotificationModel'
import type { GroupNotificationRules } from './groupNotificationRules'

// A view of the same file authors the send path reads. Never cache a draft under another account.
const citedRecipients = replica({
  name: 'composerCitedRecipients', scope: 'account', keep: 0,
  read: (_owner: string, chatId: string, text: string, senderId: string, members: string[]) => citeRecipientIds(chatId, text, senderId, members),
})

export function useComposerNotification(input: {
  enabled: boolean; text: string; chatId?: string | null; currentUserId?: string | null
  members: GroupRosterCandidate[]; mentionMembers: MentionCandidate[]; agents?: GroupAgentItem[] | null
  rules?: GroupNotificationRules | null
  mentionIds: string[]; reply?: { messageId?: string; senderId?: string | null } | null
  annotations?: readonly SessionAnnotation[]
}) {
  const explicit = resolveMentionUserIds(input.text, input.mentionIds, input.mentionMembers, true)
  const index = useMemo(() => buildRosterNameIndex(input.members), [input.members])
  const undirected = explicit.length === 0 && !input.reply?.messageId
  const opening = undirected ? resolveOpeningAgentCall(index, input.text.trim()) : []
  const canCite = undirected && opening.length === 0
  const memberIds = input.members.map(member => member.id)
  const citationText = [input.text, ...(input.annotations ?? []).flatMap(item => item.kind === 'file' ? [item.file.target] : [])].join('\n')
  const hasFile = canCite && !!citationText.match(FILE_LINK_IN_TEXT)
  const reading = useReplica(citedRecipients, input.enabled && hasFile && input.chatId && input.currentUserId
    ? [input.chatId, citationText, input.currentUserId, memberIds] : null)
  // A file's authors have not been read: do not claim that the active agents are the recipients.
  if (!input.enabled || hasFile && reading.state !== 'value') return null
  const annotatedAuthors = canCite ? (input.annotations ?? []).flatMap(item => item.kind === 'message' && item.authorId
    && item.authorId !== input.currentUserId && memberIds.includes(item.authorId) ? [item.authorId] : []) : []
  const cites = canCite ? [...(hasFile && reading.state === 'value' ? reading.value : []), ...annotatedAuthors] : []
  const primary = explicit.length ? explicit : opening.length ? opening : cites
  // The backend unions a non-private reply author with structural recipients, even when @ is also present.
  const replyId = input.reply?.messageId ? input.reply.senderId : null
  const ids = [...new Set([...primary, ...(replyId ? [replyId] : [])])]
  return composerNotification({ text: input.text, agents: input.agents, members: input.members, currentUserId: input.currentUserId,
    rules: input.rules, recipientIds: ids, directed: primary.length > 0 || !!input.reply?.messageId,
    mentionsOnly: explicit.length > 0 && (!replyId || replyId === input.currentUserId || explicit.includes(replyId)) })
}
