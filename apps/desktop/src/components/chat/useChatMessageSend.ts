import { useCallback, useMemo, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { buildRosterNameIndex } from '@gugu/core/shared/rosterNameMatching.mjs'
import { activeMentionPicks, firstMentionedUserId, type MentionCandidate } from '@/lib/mention'
import { composeDraftDelivery } from './composerAddress'
import { rememberGroupMention } from '@/lib/groupMentionRecall'
import { scheduleComposerFocus } from '@/lib/focusComposer'
import { rendererLogger } from '@/lib/log'
import { chatSendFailureNotice } from './chatSendFailureNotice'
import { useToast } from '../toastContext'
import { revokeAttachmentPreviewUrls, withPreviewUrl, type ChatDraftState } from './useChatDraft'
import { contentWithQuote } from './messageQuoteContent'
import { copiesToCome } from './draftPhotos'
import type { ChatMessageComposerProps, ComposerAudience } from './chatComposerModels'
import { useChatStore } from '../../store/chatContext'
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
  const { onSend, beforeSend, onSendAttachments, quoteContent, onQuoteConsumed, chatId, currentUserId, isGroupChat, disabled, disabledReason, whisperTarget, groupMembers } = props
  const { attachments, mentionTargets } = draft
  const { writeDraft, setDraftQuote, setDraftWhisper } = useChatStore('writeDraft', 'setDraftQuote', 'setDraftWhisper')
  const { t } = useTranslation('messaging')
  const { resolvedLocale } = useLocale()
  const { toast } = useToast()
  const [sending, setSending] = useState(false)
  const sendingRef = useRef(false)
  const submissions = useRef(new Map<string, SendSubmission>())
  const draftChatId = chatId ?? null
  const activeChatIdRef = useRef(draftChatId)
  activeChatIdRef.current = draftChatId
  const rosterNameIndex = useMemo(() => buildRosterNameIndex(groupMembers ?? []), [groupMembers])
  const annotations = annotationDraft?.items ?? EMPTY_COMMENTS
  const planFor = useCallback((text: string) => {
    const targets = activeMentionPicks(text, mentionTargets, members)
    const delivery = composeDraftDelivery({
      text, mentionIds: targets.map(target => target.userId),
      members, group: isGroupChat, index: rosterNameIndex, replyId: quoteContent?.messageId,
      chatId, whisperId: whisperTarget?.userId, canAttach: !!onSendAttachments,
      attachments: attachments.map(attachment => attachment.file), annotations,
    })
    return { delivery, targets }
  }, [mentionTargets, members, isGroupChat, rosterNameIndex, quoteContent?.messageId, chatId,
    whisperTarget?.userId, onSendAttachments, attachments, annotations])
  const handleSend = useCallback(async (value?: string) => {
    // Enter reaches this hook directly, including while an attachment is becoming a message.
    if (sendingRef.current) return
    const submittedAt = performance.now()
    // Voice/input can commit a newer document than the last React render.
    const { delivery, targets } = planFor(value ?? draft.live.read())
    const { typed, words, annotations: annotated, replyId: replyToMessageId, isWhisper } = delivery
    if (disabled) {
      toast(disabledReason || t('composer.disabled'), 'info')
      return
    }
    if (delivery.route === 'unavailable') {
      toast(translateSessionMessage('annotations.sendUnavailable'), 'info')
      return
    }
    if (!delivery.canSubmit) return

    const { annotations } = annotatedSend(words, annotated, resolvedLocale, { chatId: draftChatId, senderUserId: currentUserId, whisperId: whisperTarget?.userId })
    // Its quotation is already as short as it goes: the comment itself is longer than a message holds. The draft stays.
    // A longer review is one send all the same: the outbox delivers it as several messages (chatOutboxWiring).
    const oversized = annotations?.find(row => !annotationFitsMessage(row))
    if (oversized) {
      toast(translateSessionMessage('annotations.commentTooLong', { number: oversized.number }), 'error')
      return
    }
    const annotationFields = annotations ? { annotations } : {}
    const content = contentWithQuote(words, quoteContent)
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

      const afterSend = () => {
        annotationDraft?.submitted(annotated)
        if (attempt.succeeded() && submissions.current.get(scope) === submission) submissions.current.delete(scope)
        // The outbox now holds the sent files and their previews.
        revokeAttachmentPreviewUrls(attachments)
        if (!mobile && isGroupChat && currentUserId && chatId && !whisperTarget) {
          const first = firstMentionedUserId(typed, delivery.explicit, members)
          if (first !== undefined) rememberGroupMention(currentUserId, chatId, first)
        }
        if (chatId && whisperTarget) setDraftWhisper(chatId, null)
      }

      const restore = (error: unknown) => {
        const unchanged = draft.revisionOf(draftChatId) === clearedRevision
        const reason = String((error as { message?: unknown } | null | undefined)?.message ?? error)
        rendererLogger('chat/send').error({ chatId, error: reason }, 'message send failed')
        // Conversation-owned files retry there. Restore only unsent files into the original chat.
        const unsent = filesOwned ? [] : attachments
        const mentions = sendOptions.toUserIds.length ? targets : []
        // The words go back with who they were for: a private send restores its audience over whatever was set meanwhile.
        if (chatId && isWhisper) {
          setDraftQuote(chatId, current => quoteContent ?? (current?.source?.is_whisper ? null : current))
          setDraftWhisper(chatId, quoteContent?.source?.is_whisper ? null : whisperTarget?.userId ?? null)
        } else if (chatId && quoteContent) {
          let restored = false
          setDraftQuote(chatId, current => { restored = !current; return current ?? quoteContent })
          // It went in public although it answers a whisper: the person chose that, and it stays chosen.
          if (restored && quoteContent.source?.is_whisper) setDraftWhisper(chatId, false)
        }
        if (activeChatIdRef.current === draftChatId) {
          // Preserve edits made while sending; the restored draft reacquires the same files' previews.
          writeDraft(chatId, { at: 'start', text: typed })
          draft.setMentionTargets(current => [...mentions, ...current.filter(item => !mentions.some(mention => mention.userId === item.userId))])
          draft.setAttachments(current => [...unsent.map(withPreviewUrl), ...current])
        } else if (chatId) {
          draft.persistTo(chatId, { text: typed, mentions, attachments: unsent })
        }
        // The restored draft now owns its preview. Release the submission's holder.
        revokeAttachmentPreviewUrls(attachments)
        if (unchanged) submission.revision = draft.revisionOf(draftChatId)
        attempt.failed(chatSendFailureNotice(unsent.map(attachment => attachment.file), error, t))
      }

      try {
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
    try {
      draft.clear(typed)
      rollback = await send(draft.revisionOf(draftChatId))
    } finally {
      sendingRef.current = false
      setSending(false)
    }
    rollback?.()
  }, [draft, planFor, beforeSend, chatId, draftChatId, currentUserId, attachments, members, isGroupChat, onSend, onSendAttachments, quoteContent, onQuoteConsumed, t, toast, disabled, disabledReason, whisperTarget, writeDraft, setDraftQuote, setDraftWhisper, inputRef, mobile, annotationDraft, resolvedLocale])

  return { sending, handleSend, planFor }
}
