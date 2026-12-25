import { buildRosterNameIndex, resolveOpeningAgentCall } from '@gugu/core/shared/rosterNameMatching.mjs'
import { linkPillReferences } from '@gugu/session-shared/markdown/dialect'
import { withoutInlineImages } from '@gugu/session-ui/react/components'
import { resolveMentionUserIds, type MentionCandidate } from '@/lib/mention'
import type { SessionAnnotation } from '@renderer/features/sessions/annotations/session-annotations'
import type { TurnAnnotation } from '@gugu/core/shared/turnAnnotations'

type DeliveryInput = {
  text: string; mentionIds: string[]; members: MentionCandidate[]; group?: boolean
  index: ReturnType<typeof buildRosterNameIndex>; replyId?: string | null
  chatId?: string | null; whisperId?: string | null
  canAttach: boolean; attachments: readonly File[]; annotations: readonly SessionAnnotation[]
  /** The annotations as this draft sends them (annotatedSend): the preview asks about the same ones. */
  sentAnnotations: TurnAnnotation[] | null
}

/** What the draft's annotations add to it: a page's screenshot to send. */
function annotationFiles({ attachments, annotations }: Pick<DeliveryInput, 'attachments' | 'annotations'>) {
  const files = [...attachments]
  for (const item of annotations) if (item.kind === 'browser') files.push(item.screenshot)
  return { files, needsAttachment: files.length > attachments.length }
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

/**
 * One draft plan drives Send, dispatch and preview. A message names only whom its words name (an @, a whisper, an opening
 * call). When it names no one, the server picks the default from what the plan carries: a reply's inherited recipients,
 * or, for comments on chat folder files, each file's last agent editor together with the active agents (read from the
 * annotations the send carries: `sentAnnotations`; the preview passes on the files they are on).
 * A cited link or a comment on someone's words adds no one.
 */
export function composeDraftDelivery(input: DeliveryInput) {
  const typed = input.text.trim()
  const words = withoutInlineImages(typed).trim()
  const { namedUsers, named } = namedRecipients(input, typed)
  const { files, needsAttachment } = annotationFiles(input)
  const route = draftRoute(!!words, files.length > 0, input.annotations.length > 0, needsAttachment, input.canAttach)
  const canSubmit = route === 'attachments' || route === 'text'
  const replyId = input.replyId ?? null
  const isWhisper = !!input.whisperId
  return { typed, words, files, annotations: input.annotations, sentAnnotations: input.sentAnnotations, named, explicit: namedUsers, route, canSubmit, replyId, isWhisper }
}

export type ComposerDelivery = ReturnType<typeof composeDraftDelivery>
