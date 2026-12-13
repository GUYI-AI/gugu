import { useCallback, useMemo, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { redactAll } from '@gugu/session-shared/logger'
import { buildRosterNameIndex } from '@gugu/core/shared/rosterNameMatching.mjs'
import { activeMentionPicks, firstMentionedUserId, type MentionCandidate } from '@/lib/mention'
import { composeDraftDelivery } from './composerAddress'
import { composerCitedEditors } from '@/lib/citedFileEditors'
import { rememberGroupMention } from '@/lib/groupMentionRecall'
import { scheduleComposerFocus } from '@/lib/focusComposer'
import { rendererLogger } from '@/lib/log'
import { chatSendFailureNotice } from './chatSendFailureNotice'
import { useToast } from '../toastContext'
import { revokeAttachmentPreviewUrls, withPreviewUrl, type ChatDraftState } from './useChatDraft'
import { contentWithQuote } from './messageQuoteContent'
import type { ChatMessageComposerProps } from './chatComposerModels'
import { useChatStore } from '../../store/chatContext'
import { messageFailureNotice } from '@/lib/messageFailureNotice'
import { useLocale } from '@/i18n'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { annotatedSend, type SessionAnnotations, type SessionAnnotation } from '@renderer/features/sessions/annotations/session-annotations'
import { annotationFitsMessage, messageAnnotationBatches } from '@gugu/core/shared/turnAnnotations'

const EMPTY_COMMENTS: readonly SessionAnnotation[] = []

type SendSubmission = {
  id: string
  revision: object
  annotations?: readonly SessionAnnotation[]
  destination: string
  failure: ReturnType<typeof messageFailureNotice>
}

/** Chat delivery owns recipients and rollback; the shared editor only submits its document. */
export function useChatMessageSend(props: ChatMessageComposerProps, draft: ChatDraftState, members: MentionCandidate[], annotationDraft: SessionAnnotations | undefined, inputRef: RefObject<HTMLElement | null>, mobile = false) {
  const { onSend, beforeSend, onSendAttachments, quoteContent, onQuoteConsumed, chatId, currentUserId, isGroupChat, disabled, disabledReason, whisperTarget, onExitWhisper, groupMembers } = props
  const { attachments, mentionTargets } = draft
  const { writeDraft, holdDraft } = useChatStore('writeDraft', 'holdDraft')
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
      members, group: isGroupChat, roster: groupMembers ?? [], index: rosterNameIndex, replyId: quoteContent?.messageId,
      chatId, sender: currentUserId, whisperId: whisperTarget?.userId, canAttach: !!onSendAttachments,
      attachments: attachments.map(attachment => attachment.file), annotations,
    })
    return { delivery, targets }
  }, [mentionTargets, members, isGroupChat, groupMembers, rosterNameIndex, quoteContent?.messageId, chatId, currentUserId,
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
    const oversized = annotations?.find(row => !annotationFitsMessage(row))
    if (oversized) {
      toast(translateSessionMessage('annotations.commentTooLong', { number: oversized.number }), 'error')
      return
    }
    // A review larger than one message holds rides on the message, then goes on in messages of its own after it.
    const [firstComments, ...moreComments] = annotations ? messageAnnotationBatches(annotations) : []
    // The draft's comments each batch carries (one row per comment, in order).
    let carriedUpTo = 0
    const batchItems = [firstComments, ...moreComments].map(batch => annotated.slice(carriedUpTo, carriedUpTo += batch?.length ?? 0))
    const annotationFields = firstComments ? { annotations: firstComments } : {}
    const content = contentWithQuote(words, quoteContent)
    sendingRef.current = true
    setSending(true)
    // Use exactly the reading shown for this file key; a first read shares the replica's in-flight lookup.
    const readAuthors = async () => {
      try {
        const reading = composerCitedEditors.peek(delivery.fileIds)
        if (reading.state !== 'unknown' && reading.error) throw reading.error
        return reading.state === 'value' ? reading.value : await composerCitedEditors.fetch(delivery.fileIds)
      } catch (error) {
        const message = (error as { message?: unknown } | null)?.message
        rendererLogger('chat/send').error({ chatId, fileCount: delivery.fileIds.length,
          error: typeof message === 'string' ? redactAll(message).slice(0, 320) : 'Unknown file editor read failure' },
        'cited file editors unreadable')
        return []
      }
    }
    const revision = draft.revisionOf(draftChatId)
    const send = async (clearedRevision: object) => {
      const addressed = delivery.recipients(delivery.fileIds.length ? await readAuthors() : [])
      const sendOptions = { toUserIds: addressed.wire, replyToMessageId, ...(isWhisper ? { isWhisper: true } : {}) }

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
        if (whisperTarget) onExitWhisper?.()
      }

      const restore = (error: unknown) => {
        const unchanged = draft.revisionOf(draftChatId) === clearedRevision
        const reason = String((error as { message?: unknown } | null | undefined)?.message ?? error)
        rendererLogger('chat/send').error({ chatId, error: reason }, 'message send failed')
        // Conversation-owned files retry there. Restore only unsent files into the original chat.
        const unsent = filesOwned ? [] : attachments
        const mentions = sendOptions.toUserIds.length ? targets : []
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

      // The message is queued but a later batch of its comments is not: only those stay in the draft, still numbered as
      // they were, and Send goes on from there. The words, files and comments already queued are not sent again.
      // The comments one message cannot hold go on in messages of their own, each after the one before it, to the same people.
      let followed = 0
      const follow = async (carrierId: string) => {
        let previous = carrierId
        for (const comments of moreComments) {
          const id: string = crypto.randomUUID()
          await onSend('', { ...sendOptions, clientMessageId: id, annotations: comments, dependsOn: previous })
          previous = id
          followed++
        }
      }
      // The message is queued but a later batch of its comments is not: only those stay in the draft, still numbered as
      // they were, and Send goes on from there. The words, files and comments already queued are not sent again.
      const resume = (error: unknown) => {
        rendererLogger('chat/send').error({ chatId, error: String((error as { message?: unknown } | null | undefined)?.message ?? error) }, 'comment batch send failed')
        annotationDraft?.submitted(batchItems.slice(0, 1 + followed).flat())
        if (submissions.current.get(scope) === submission) submissions.current.delete(scope)
        revokeAttachmentPreviewUrls(attachments)
        attempt.failed(chatSendFailureNotice([], error, t))
      }

      let carried = false
      try {
        onQuoteConsumed?.()
        scheduleComposerFocus('message-sent', { target: () => inputRef.current, mobileShell: mobile })
        if (delivery.route === 'attachments' && onSendAttachments) {
          await beforeSend?.()
          const following: { error?: unknown } = {}
          // Resolves when file rows are on screen. Uploading continues after the composer is free.
          await onSendAttachments(delivery.files, { toUserIds: sendOptions.toUserIds, replyToMessageId: replyToMessageId ?? undefined,
            isWhisper, caption: content || undefined, ...annotationFields,
            // The pending files sent read-only (their chips' 「只读」).
            ...(attachments.some(a => a.readOnly) ? { readOnly: new Set(attachments.flatMap(a => a.readOnly ? [a.file] : [])) } : {}),
            // The rest of the comments follow the file that carries the words, whichever of them that turns out to be.
            ...(moreComments.length ? { follow: (carrierId: string) => follow(carrierId).catch((error: unknown) => { following.error = error ?? new Error('not queued') }) } : {}) })
          filesOwned = true
          carried = true
          if ('error' in following) throw following.error
        } else if (delivery.route === 'text') {
          await onSend(content, { ...sendOptions, clientMessageId: submission.id, beforeDeliver: beforeSend, submittedAt, ...annotationFields })
          carried = true
          await follow(submission.id)
        }
        afterSend()
        return undefined
      } catch (error) {
        return carried ? () => resume(error) : () => restore(error)
      }
    }
    let release: ((accepted: boolean) => void) | undefined
    let accepted = false
    let rollback: (() => void) | undefined
    try {
      if (chatId && typed && delivery.fileIds.length) release = holdDraft(chatId, typed)
      draft.clear(typed)
      rollback = await send(draft.revisionOf(draftChatId))
      accepted = !rollback
    } finally {
      sendingRef.current = false
      setSending(false)
      release?.(accepted)
    }
    // The recovery copy is already on disk. Stop prefixing writes before restoring the editor.
    rollback?.()
  }, [draft, planFor, beforeSend, chatId, draftChatId, currentUserId, attachments, members, isGroupChat, onSend, onSendAttachments, quoteContent, onQuoteConsumed, t, toast, disabled, disabledReason, whisperTarget, onExitWhisper, writeDraft, holdDraft, inputRef, mobile, annotationDraft, resolvedLocale])

  return { sending, handleSend, planFor }
}
