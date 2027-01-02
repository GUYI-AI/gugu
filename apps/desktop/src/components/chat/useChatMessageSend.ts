import { currentInteractionPolicy } from '@/lib/interactionPolicy'
import { useCallback, useMemo, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { buildRosterNameIndex } from '@gugu/core/shared/rosterNameMatching.mjs'
import { activeMentionPicks, firstMentionedUserId, type MentionCandidate } from '@/lib/mention'
import { composeDraftDelivery, draftHasWords } from './composerAddress'
import { rememberGroupMention } from '@/lib/groupMentionRecall'
import { scheduleComposerFocus } from '@/lib/focusComposer'
import { rendererLogger } from '@/lib/log'
import { chatSendFailureNotice } from './chatSendFailureNotice'
import { useToast } from '../toastContext'
import { mergeIntoDraft, type ChatDraftState } from './useChatDraft'
import { passageCitations, contentWithQuote } from './messageQuoteContent'
import { copiesToCome } from './draftPhotos'
import type { ChatMessageComposerProps, ComposerAudience } from './chatComposerModels'
import { revokeAttachmentPreviewUrls, useChatStore, withPreviewUrl, type DraftAudience } from '../../store/chatContext'
import { holdUnsent } from '@/lib/unsentNotices'
import { messageFailureNotice } from '@/lib/messageFailureNotice'
import { useLocale } from '@/i18n'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { annotatedSend, type SessionAnnotations, type SessionAnnotation } from '@renderer/features/sessions/annotations/session-annotations'
import { annotationFitsMessage } from '@gugu/core/shared/turnAnnotations'

const EMPTY_COMMENTS: readonly SessionAnnotation[] = []

type SendSubmission = {
  id: string
  revision: object
  annotations?: readonly SessionAnnotation[]
  destination: string
  failure: ReturnType<typeof messageFailureNotice>
}

/** Chat delivery owns recipients and rollback; the shared editor only submits its document. */
export function useChatMessageSend(props: ChatMessageComposerProps & ComposerAudience, draft: ChatDraftState, members: MentionCandidate[], annotationDraft: SessionAnnotations | undefined, inputRef: RefObject<HTMLElement | null>, mobile = false) {
  const { onSend, beforeSend, onSendAttachments, quoteContent, onQuoteConsumed, chatId, currentUserId, isGroupChat, disabled, disabledReason, whisperTarget, groupMembers, heldBack } = props
  const { attachments, mentionTargets } = draft
  const { takeDraftAudience, returnDraftAudience } = useChatStore('takeDraftAudience', 'returnDraftAudience')
  const { t } = useTranslation('messaging')
  const { resolvedLocale } = useLocale()
  const { toast } = useToast()
  const [sending, setSending] = useState(false)
  const sendingRef = useRef(false)
  const submissions = useRef(new Map<string, SendSubmission>())
  const draftChatId = chatId ?? null
  const rosterNameIndex = useMemo(() => buildRosterNameIndex(groupMembers ?? []), [groupMembers])
  const comments = annotationDraft?.items ?? EMPTY_COMMENTS
  const passages = quoteContent?.passages
  const citations = useMemo(() => {
    if (!chatId || !passages?.length) return null
    const rows = passageCitations(chatId, passages)
    return { all: [...rows, ...comments], rest: [...rows.slice(1), ...comments] }
  }, [chatId, passages, comments])
  const planFor = useCallback((text: string) => {
    const targets = activeMentionPicks(text, mentionTargets, members)
    const citeFirst = !!citations && (!draftHasWords(text) || attachments.length > 0 || comments.some(item => item.kind === 'browser'))
    const annotations = citations ? (citeFirst ? citations.all : citations.rest) : comments
    const delivery = composeDraftDelivery({
      text, mentionIds: targets.map(target => target.userId),
      members, group: isGroupChat, index: rosterNameIndex, replyId: quoteContent?.messageId,
      chatId, whisperId: whisperTarget?.userId, canAttach: !!onSendAttachments,
      attachments: attachments.map(attachment => attachment.file), annotations,
    })
    return { delivery, targets, inlineQuote: citeFirst ? null : quoteContent }
  }, [mentionTargets, members, isGroupChat, rosterNameIndex, chatId,
    whisperTarget?.userId, onSendAttachments, attachments, citations, comments, quoteContent])
  const handleSend = useCallback(async (value?: string) => {
    // Enter reaches this hook directly, including while an attachment is becoming a message.
    if (sendingRef.current) return
    const submittedAt = performance.now()
    // Voice/input can commit a newer document than the last React render.
    const { delivery, targets, inlineQuote } = planFor(value ?? draft.live.read())
    const { typed, words, annotations: annotated, replyId: replyToMessageId, isWhisper } = delivery
    if (disabled) {
      toast(disabledReason || t('composer.disabled'), 'info')
      return
    }
    if (heldBack) {
      toast(heldBack, 'info')
      return
    }
    if (delivery.route === 'unavailable') {
      toast(translateSessionMessage('annotations.sendUnavailable'), 'info')
      return
    }
    if (!delivery.canSubmit || (!typed && !delivery.files.length && !comments.length)) return

    const { annotations } = annotatedSend(words, annotated, resolvedLocale, { chatId: draftChatId, whisperId: whisperTarget?.userId })
    // Its quotation is already as short as it goes: the comment itself is longer than a message holds. The draft stays.
    // A longer review is one send all the same: the outbox delivers it as several messages (chatOutboxWiring).
    const oversized = annotations?.find(row => !annotationFitsMessage(row))
    if (oversized) {
      toast(translateSessionMessage('annotations.commentTooLong', { number: oversized.number }), 'error')
      return
    }
    const annotationFields = annotations ? { annotations } : {}
    const content = contentWithQuote(words, inlineQuote)
    sendingRef.current = true
    setSending(true)
    const revision = draft.revisionOf(draftChatId)
    const send = async (clearedRevision: object) => {
      const sendOptions = { toUserIds: delivery.named, replyToMessageId, ...(isWhisper ? { isWhisper: true } : {}) }

      const scope = JSON.stringify([currentUserId, chatId])
      const getSubmission = () => {
        const annotationRevision = annotated.length ? annotated : undefined
        const destination = JSON.stringify([!!sendOptions.isWhisper, replyToMessageId, [...sendOptions.toUserIds].sort()])
        const previous = submissions.current.get(scope)
        if (previous?.revision === revision && previous.annotations === annotationRevision && previous.destination === destination) return previous
        const id = crypto.randomUUID()
        const next = { id, revision, annotations: annotationRevision, destination, failure: messageFailureNotice(['im', currentUserId ?? 'signed-out', chatId ?? 'composer', id]) }
        submissions.current.set(scope, next)
        return next
      }
      const submission = getSubmission()
      const attempt = submission.failure.begin()
      let filesOwned = false
      let audience: DraftAudience = {}

      const afterSend = () => {
        annotationDraft?.submitted(comments)
        if (attempt.succeeded() && submissions.current.get(scope) === submission) submissions.current.delete(scope)
        // The outbox now holds the sent files and their previews.
        revokeAttachmentPreviewUrls(held)
        if (!mobile && isGroupChat && currentUserId && chatId && !whisperTarget) {
          const first = firstMentionedUserId(typed, delivery.explicit, members)
          if (first !== undefined) rememberGroupMention(currentUserId, chatId, first)
        }
      }

      const restore = (error: unknown) => {
        const unchanged = draft.revisionOf(draftChatId) === clearedRevision
        const reason = String((error as { message?: unknown } | null | undefined)?.message ?? error)
        rendererLogger('chat/send').error({ chatId, error: reason }, 'message send failed')
        // Conversation-owned files retry there. Restore only unsent files into the original chat.
        const unsent = filesOwned ? [] : attachments
        const mentions = sendOptions.toUserIds.length ? targets : []
        const files = unsent.map(attachment => attachment.file)
        // Words go back only to whom they were written for: a box given another audience meanwhile keeps its own.
        const putBack = () => {
          if (chatId && !returnDraftAudience(chatId, audience, isWhisper)) return false
          // Merged into the draft as it is now, so edits made while sending stay.
          if (chatId) draft.persistTo(chatId, { text: typed, mentions, attachments: unsent })
          return true
        }
        const back = putBack()
        // The restored draft holds its own previews.
        revokeAttachmentPreviewUrls(held)
        if (back && unchanged) submission.revision = draft.revisionOf(draftChatId)
        if (back || (!typed && !files.length)) return attempt.failed(chatSendFailureNotice(files, error, t))
        // What could not go back is kept in the notice until the person puts it back or closes it. It belongs to
        // the account that wrote it, and is put back through the store as it is at that click.
        const account = currentUserId!, chat = chatId!, key = `unsent:${submission.id}`
        submission.failure.discard()
        holdUnsent(account, key, (readStore, drop) => ({ ...chatSendFailureNotice(files, error, t, typed), duration: Infinity,
          action: { label: t('composer.putBack'), onClick: (event?: { preventDefault: () => void }) => {
            const store = readStore()
            if (!store.returnDraftAudience(chat, audience, isWhisper)) {
              event?.preventDefault()
              toast(t('composer.putBackBlocked'), 'info')
              return
            }
            mergeIntoDraft(store, chat, { text: typed, mentions, attachments: unsent })
            drop()
          } } }))
      }

      try {
        // Who it is for leaves the box with the words: what is typed while it is on its way goes to whom the box says.
        if (chatId) audience = takeDraftAudience(chatId)
        onQuoteConsumed?.()
        scheduleComposerFocus('message-sent', { target: () => inputRef.current, mobileShell: mobile })
        if (delivery.route === 'attachments' && onSendAttachments) {
          await beforeSend?.()
          // Resolves when file rows are on screen. Uploading continues after the composer is free.
          await onSendAttachments(delivery.files, { toUserIds: sendOptions.toUserIds, replyToMessageId: replyToMessageId ?? undefined,
            isWhisper, caption: content || undefined, ...annotationFields, ...copiesToCome(attachments),
            // The pending files sent read-only (their chips' 「只读」).
            ...(attachments.some(a => a.readOnly) ? { readOnly: new Set(attachments.flatMap(a => a.readOnly ? [a.file] : [])) } : {}) })
          filesOwned = true
        } else if (delivery.route === 'text') {
          await onSend(content, { ...sendOptions, clientMessageId: submission.id, beforeDeliver: beforeSend, submittedAt, ...annotationFields })
        }
        afterSend()
        return undefined
      } catch (error) {
        return () => restore(error)
      }
    }
    let rollback: (() => void) | undefined
    // Clearing the box lets go of its previews: the send holds them until the outbox does.
    let held: ReturnType<typeof withPreviewUrl>[] = []
    try {
      const policy = currentInteractionPolicy()
      if (chatId && policy?.checkSend && policy.accountId === currentUserId) {
        if (!await policy.checkSend(chatId, content, attachments.length > 0) || currentInteractionPolicy() !== policy) return
        if (draft.revisionOf(draftChatId) !== revision) return
      }
      held = attachments.map(withPreviewUrl)
      draft.clear(typed)
      rollback = await send(draft.revisionOf(draftChatId))
    } finally {
      sendingRef.current = false
      setSending(false)
    }
    rollback?.()
  }, [draft, planFor, beforeSend, chatId, draftChatId, currentUserId, attachments, members, isGroupChat, onSend, onSendAttachments, onQuoteConsumed, t, toast, disabled, disabledReason, heldBack, whisperTarget, takeDraftAudience, returnDraftAudience, inputRef, mobile, annotationDraft, comments, resolvedLocale])

  return { sending, handleSend, planFor }
}
