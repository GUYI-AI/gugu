import { buildRosterNameIndex, resolveOpeningAgentCall } from '@gugu/core/shared/rosterNameMatching.mjs'
import { withoutInlineImages } from '@gugu/session-ui/react/components'
import { resolveMentionUserIds, type MentionCandidate, type GroupRosterCandidate } from '@/lib/mention'
import { citedGroupFileIds } from '@/lib/citedFileEditors'
import type { SessionAnnotation } from '@renderer/features/sessions/annotations/session-annotations'

type DeliveryInput = {
  text: string; mentionIds: string[]; members: MentionCandidate[]; group?: boolean
  roster: readonly GroupRosterCandidate[]; index: ReturnType<typeof buildRosterNameIndex>; replyId?: string | null
  chatId?: string | null; sender?: string | null; whisperId?: string | null
  canAttach: boolean; attachments: readonly File[]; annotations: readonly SessionAnnotation[]
}

/** What the draft's annotations add to it: a page's screenshot to send, files cited, people whose words were commented on. */
function annotationContents({ attachments, annotations }: Pick<DeliveryInput, 'attachments' | 'annotations'>) {
  const files = [...attachments]
  const citations: string[] = []
  const authors: string[] = []
  let needsAttachment = false
  for (const item of annotations) {
    switch (item.kind) {
      case 'browser': files.push(item.screenshot); needsAttachment = true; break
      case 'file': citations.push(item.file.target); break
      case 'message': if (item.authorId) authors.push(item.authorId); break
      case 'diff': break
      default: item satisfies never
    }
  }
  return { files, citations, authors, needsAttachment }
}

/** One draft plan drives Send, dispatch and preview. The server still resolves reply inheritance and active listeners. */
export function composeDraftDelivery(input: DeliveryInput) {
  const typed = input.text.trim()
  const words = withoutInlineImages(typed).trim()
  const namedUsers = resolveMentionUserIds(typed, input.mentionIds, input.members, !!input.group)
  const named = input.whisperId ? [input.whisperId] : namedUsers.length ? namedUsers :
    input.group && !input.replyId ? resolveOpeningAgentCall(input.index, typed) : []
  const { files, citations, authors, needsAttachment } = annotationContents(input)
  const route = needsAttachment && !input.canAttach ? 'unavailable'
    : files.length && input.canAttach ? 'attachments'
      : words || input.annotations.length ? 'text' : 'empty'
  const canSubmit = route === 'attachments' || route === 'text'
  const canCite = canSubmit && !named.length && input.group && !input.replyId && input.sender && input.chatId
  const fileIds = canCite ? citedGroupFileIds([typed, ...citations]) : []
  const replyId = input.replyId ?? null
  const isWhisper = !!input.whisperId
  function recipients(fileAuthors: readonly string[]) {
    const candidates = canCite ? [...fileAuthors, ...authors] : []
    const cited = candidates.filter(id => id !== input.sender && input.roster.some(member => member.id === id))
    const wire = [...new Set([...named, ...cited])]
    // Attachments carry an explicit list even when empty. Text preview uses null when no-one is named.
    return { wire, preview: wire.length || route === 'attachments' ? wire : null }
  }
  return { typed, words, files, annotations: input.annotations, explicit: namedUsers, route, canSubmit, fileIds, replyId, isWhisper, recipients }
}

export type ComposerDelivery = ReturnType<typeof composeDraftDelivery>
export type ResolvedComposerRecipients = ReturnType<ComposerDelivery['recipients']>
