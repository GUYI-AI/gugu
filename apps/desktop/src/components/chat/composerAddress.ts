import { buildRosterNameIndex, resolveOpeningAgentCall } from '@gugu/core/shared/rosterNameMatching.mjs'
import { FILE_LINK_IN_TEXT } from '@gugu/core/shared/ui/guguLink'
import { resolveMentionUserIds, type MentionCandidate, type GroupRosterCandidate } from '@/lib/mention'
import { citeRecipientIds } from '@/lib/citedFileEditors'
import type { SessionAnnotation } from '@renderer/features/sessions/annotations/session-annotations'

/** Address the draft once for both the send and its notification preview. The database resolves reply inheritance. */
export function composerAddress(input: {
  text: string; mentionIds: string[]; members: MentionCandidate[]; group?: boolean
  roster: readonly GroupRosterCandidate[]; index: ReturnType<typeof buildRosterNameIndex>; replyId?: string | null
  chatId?: string | null; sender?: string | null; whisperId?: string | null; sendsAttachments: boolean; annotations: readonly SessionAnnotation[]
}) {
  const explicit = resolveMentionUserIds(input.text.trim(), input.mentionIds, input.members, !!input.group)
  const named = input.whisperId ? [input.whisperId] : explicit.length ? explicit :
    input.group && !input.replyId ? resolveOpeningAgentCall(input.index, input.text.trim()) : []
  const canCite = !named.length && input.group && !input.replyId && input.sender && input.chatId
  const roster = input.roster.map(member => member.id)
  const authors = canCite ? input.annotations.flatMap(item => item.kind === 'message' && item.authorId
    && item.authorId !== input.sender && roster.includes(item.authorId) ? [item.authorId] : []) : []
  const cites = [input.text, ...input.annotations.flatMap(item => item.kind === 'file' ? [item.file.target] : [])].join('\n')
  const files: Parameters<typeof citeRecipientIds> | null = canCite && input.chatId && input.sender && cites.match(FILE_LINK_IN_TEXT)
    ? [input.chatId, cites, input.sender, roster] : null
  function recipients(fileAuthors: readonly string[]) {
    const ids = [...new Set([...named, ...fileAuthors, ...authors])]
    // The file-commit API carries a list, including an empty one. An unaddressed text sends NULL (inherit).
    return ids.length || input.sendsAttachments ? ids : null
  }
  return { explicit, files, recipients }
}
