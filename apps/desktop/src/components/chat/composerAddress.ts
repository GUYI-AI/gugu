import { buildRosterNameIndex, resolveOpeningAgentCall } from '@gugu/core/shared/rosterNameMatching.mjs'
import { linkPillReferences, markdownMentionReferences } from '@gugu/session-shared/markdown/dialect'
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

function namedRecipients(input: DeliveryInput, typed: string) {
  // A link's title/URL is presentation, not a name being called in the surrounding prose.
  const addressText = input.group ? linkPillReferences(typed, input.chatId ?? undefined).reduceRight(
    (text, { start, end }) => text.slice(0, start) + ' ' + text.slice(end), typed) : typed
  const namedUsers = resolveMentionUserIds(addressText, input.mentionIds, input.members, !!input.group)
  const named = input.whisperId ? [input.whisperId] : namedUsers.length ? namedUsers :
    input.group && !input.replyId ? resolveOpeningAgentCall(input.index, addressText) : []
  return { namedUsers, named }
}

function draftRoute(hasWords: boolean, hasFiles: boolean, hasAnnotations: boolean, needsAttachment: boolean, canAttach: boolean) {
  return needsAttachment && !canAttach ? 'unavailable'
    : hasFiles && canAttach ? 'attachments'
      : hasWords || hasAnnotations ? 'text' : 'empty'
}

export function draftHasWords(text: string) {
  return !!withoutInlineImages(text.trim()).trim()
}

/** The toolbar only needs readiness; use the same route rule without re-reading recipients on each render. */
export function canSubmitDraft(hasWords: boolean, files: number, annotations: readonly SessionAnnotation[], canAttach: boolean) {
  const browser = annotations.some(item => item.kind === 'browser')
  const route = draftRoute(hasWords, files > 0 || browser, annotations.length > 0, browser, canAttach)
  return route === 'attachments' || route === 'text'
}

/** One draft plan drives Send, dispatch and preview. The server still resolves reply inheritance and active listeners. */
export function composeDraftDelivery(input: DeliveryInput) {
  const typed = input.text.trim()
  const words = withoutInlineImages(typed).trim()
  const { namedUsers, named } = namedRecipients(input, typed)
  const { files, citations, authors, needsAttachment } = annotationContents(input)
  const route = draftRoute(!!words, files.length > 0, input.annotations.length > 0, needsAttachment, input.canAttach)
  const canSubmit = route === 'attachments' || route === 'text'
  const canCite = canSubmit && !named.length && input.group && !input.replyId && input.sender && input.chatId
  const fileIds = canCite ? citedGroupFileIds([...markdownMentionReferences(typed).map(ref => ref.target), ...citations]) : []
  const replyId = input.replyId ?? null
  const isWhisper = !!input.whisperId
  function recipients(fileAuthors: readonly string[]) {
    const candidates = canCite ? [...fileAuthors, ...authors] : []
    const cited = candidates.filter(id => id !== input.sender && input.roster.some(member => member.id === id))
    const wire = [...new Set([...named, ...cited])]
    // Attachments carry an explicit list even when empty. Text preview uses null when no-one is named.
    return { wire, preview: wire.length || route === 'attachments' ? wire : null }
  }
  return { typed, words, files, annotations: input.annotations, named, explicit: namedUsers, route, canSubmit, fileIds, replyId, isWhisper, recipients }
}

export type ComposerDelivery = ReturnType<typeof composeDraftDelivery>
export type ResolvedComposerRecipients = ReturnType<ComposerDelivery['recipients']>
