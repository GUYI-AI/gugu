import { useCallback, useMemo, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { redactAll } from '@gugu/session-shared/logger'
import { buildRosterNameIndex } from '@gugu/core/shared/rosterNameMatching.mjs'
import { firstMentionedUserId, type MentionCandidate } from '@/lib/mention'
import { composeDraftDelivery, type ComposerDelivery } from './composerAddress'
import { composerCitedEditors } from '@/lib/citedFileEditors'
import { useReplica } from '@/lib/replica'
import { rememberGroupMention } from '@/lib/groupMentionRecall'
import { scheduleComposerFocus } from '@/lib/focusComposer'
import { rendererLogger } from '@/lib/log'
import { chatSendFailureNotice } from './chatSendFailureNotice'
import { useToast } from '../toastContext'
import { revokeAttachmentPreviewUrls, withPreviewUrl, type ChatDraft, type MentionTarget } from './useChatDraft'
import { contentWithQuote } from './messageQuoteContent'
import type { ChatMessageComposerProps } from './chatComposerModels'
import { useChatStore } from '../../store/chatContext'
import { messageFailureNotice } from '@/lib/messageFailureNotice'
import { useLocale } from '@/i18n'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { annotatedSend, type SessionAnnotations, type SessionAnnotation } from '@renderer/features/sessions/annotations/session-annotations'

const EMPTY_COMMENTS: readonly SessionAnnotation[] = []

function sameFiles(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((id, index) => id === b[index])
}

type SendSubmission = {
  id: string
  revision: object
  annotations?: readonly SessionAnnotation[]
  destination: string
  failure: ReturnType<typeof messageFailureNotice>
}

/** Chat delivery owns recipients and rollback; the shared editor only submits its document. */
export function useChatMessageSend(props: ChatMessageComposerProps, draft: ChatDraft, members: MentionCandidate[], activeMentionTargets: MentionTarget[], annotationDraft: SessionAnnotations | undefined, inputRef: RefObject<HTMLElement | null>, mobile = false) {
  const { onSend, beforeSend, onSendAttachments, quoteContent, onQuoteConsumed, chatId, currentUserId, isGroupChat, disabled, disabledReason, whisperTarget, onExitWhisper, groupMembers } = props
  const { text, attachments } = draft
  const { writeDraft } = useChatStore('writeDraft')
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
  const planFor = useCallback((typed: string): ComposerDelivery => composeDraftDelivery({
    text: typed, mentionIds: activeMentionTargets.map(target => target.userId),
    members, group: isGroupChat, roster: groupMembers ?? [], index: rosterNameIndex, replyId: quoteContent?.messageId,
    chatId, sender: currentUserId, whisperId: whisperTarget?.userId, canAttach: !!onSendAttachments,
    attachments: attachments.map(attachment => attachment.file), annotations,
  }), [activeMentionTargets, members, isGroupChat, groupMembers, rosterNameIndex, quoteContent?.messageId, chatId, currentUserId,
    whisperTarget?.userId, onSendAttachments, attachments, annotations])
  const plan = useMemo(() => planFor(text), [planFor, text])
  const editors = useReplica(composerCitedEditors, !disabled && !props.hidden && plan.fileIds.length ? [plan.fileIds] : null)
  const fileLookupError = editors.state === 'unknown' ? null : editors.error
  const fileLookupFailed = !!fileLookupError
  // Retain the same key's confirmed authors during refresh. A settled failure contributes no file authors.
  const fileAuthors = useMemo(() => !plan.fileIds.length || fileLookupFailed ? [] : editors.state === 'value' ? editors.value : null,
    [plan.fileIds, fileLookupFailed, editors])
  const recipients = fileAuthors === null ? null : plan.recipients(fileAuthors)
  const handleSend = useCallback(async (value?: string) => {
    // Enter reaches this hook directly, including while an attachment is becoming a message.
    if (sendingRef.current) return
    const submittedAt = performance.now()
    // Voice/input can commit a newer document than the last React render. Use the same rule for that snapshot.
    const delivery = value === undefined || value.trim() === plan.typed ? plan : planFor(value)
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
    const annotationFields = annotations ? { annotations } : {}
    const content = contentWithQuote(words, quoteContent)
    sendingRef.current = true
    setSending(true)
    // Use exactly the reading shown for this file key; a first read shares the replica's in-flight lookup.
    const readAuthors = async () => {
      const sameKey = sameFiles(delivery.fileIds, plan.fileIds)
      try {
        if (sameKey && fileLookupError) throw fileLookupError
        return (sameKey ? fileAuthors : null) ?? await composerCitedEditors.fetch(delivery.fileIds)
      } catch (error) {
        const message = (error as { message?: unknown } | null)?.message
        rendererLogger('chat/send').error({ chatId, fileCount: delivery.fileIds.length,
          error: typeof message === 'string' ? redactAll(message).slice(0, 320) : 'Unknown file editor read failure' },
        'cited file editors unreadable')
        return []
      }
    }
    const addressed = (delivery === plan && !fileLookupFailed ? recipients : null)
      ?? delivery.recipients(delivery.fileIds.length ? await readAuthors() : [])
    const sendOptions = { toUserIds: addressed.wire, replyToMessageId, ...(isWhisper ? { isWhisper: true } : {}) }

    const scope = JSON.stringify([currentUserId, chatId])
    const revision = draft.revisionOf(draftChatId)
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
    let clearedRevision = revision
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
      const mentions = sendOptions.toUserIds.length ? activeMentionTargets : []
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

    const send = async () => {
      try {
        // Show text optimistically. The outbox awaits readiness and owns failed text retries.
        draft.clear(typed)
        draft.flush()
        clearedRevision = draft.revisionOf(draftChatId)
        onQuoteConsumed?.()
        scheduleComposerFocus('message-sent', { target: () => inputRef.current, mobileShell: mobile })
        if (delivery.route === 'attachments' && onSendAttachments) {
          await beforeSend?.()
          // Resolves when file rows are on screen. Uploading continues after the composer is free.
          await onSendAttachments(delivery.files, { toUserIds: sendOptions.toUserIds, replyToMessageId: replyToMessageId ?? undefined,
            isWhisper, caption: content || undefined, ...annotationFields,
            // The pending files sent read-only (their chips' 「只读」).
            ...(attachments.some(a => a.readOnly) ? { readOnly: new Set(attachments.flatMap(a => a.readOnly ? [a.file] : [])) } : {}) })
          filesOwned = true
        } else if (delivery.route === 'text') {
          await onSend(content, { ...sendOptions, clientMessageId: submission.id, beforeDeliver: beforeSend, submittedAt, ...annotationFields })
        }
        afterSend()
      } catch (error) {
        restore(error)
      } finally {
        sendingRef.current = false
        setSending(false)
      }
    }
    return send()
  }, [draft, plan, planFor, fileAuthors, fileLookupError, fileLookupFailed, recipients, beforeSend, chatId, draftChatId, currentUserId, attachments, activeMentionTargets, members, isGroupChat, onSend, onSendAttachments, quoteContent, onQuoteConsumed, t, toast, disabled, disabledReason, whisperTarget, onExitWhisper, writeDraft, inputRef, mobile, annotationDraft, resolvedLocale])

  return { sending, handleSend, plan, recipients, fileLookupFailed }
}
