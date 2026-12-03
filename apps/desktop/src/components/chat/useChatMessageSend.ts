import { useCallback, useMemo, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { buildRosterNameIndex, resolveOpeningAgentCall } from '@gugu/core/shared/rosterNameMatching.mjs'
import { firstMentionedUserId, resolveMentionUserIds, type MentionCandidate } from '@/lib/mention'
import { rememberGroupMention } from '@/lib/groupMentionRecall'
import { citeRecipientIds } from '@/lib/citedFileEditors'
import { scheduleComposerFocus } from '@/lib/focusComposer'
import { rendererLogger } from '@/lib/log'
import { chatSendFailureNotice } from './chatSendFailureNotice'
import { useToast } from '../toastContext'
import { revokeAttachmentPreviewUrls, withPreviewUrl, type ChatDraft, type MentionTarget } from './useChatDraft'
import { contentWithQuote } from './messageQuoteContent'
import { withoutInlineImages } from '@gugu/session-ui/react/components'
import type { ChatMessageComposerProps } from './chatComposerModels'
import { useChatStore } from '../../store/chatContext'
import { messageFailureNotice } from '@/lib/messageFailureNotice'
import { useLocale } from '@/i18n'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { annotatedSend, sessionAnnotations, type SessionAnnotation } from '@renderer/features/sessions/annotations/session-annotations'

type SendSubmission = {
  id: string
  revision: object
  annotations?: readonly SessionAnnotation[]
  destination: string
  failure: ReturnType<typeof messageFailureNotice>
}

/** Chat delivery owns recipients and rollback; the shared editor only submits its document. */
export function useChatMessageSend(props: ChatMessageComposerProps, draft: ChatDraft, members: MentionCandidate[], activeMentionTargets: MentionTarget[], inputRef: RefObject<HTMLElement | null>, mobile = false) {
  const { onSend, beforeSend, onSendAttachments, quoteContent, onQuoteConsumed, chatId, currentUserId, isGroupChat, disabled, disabledReason, whisperTarget, onExitWhisper, groupMembers } = props
  const { text, attachments } = draft
  const { writeDraft } = useChatStore('writeDraft')
  const { t } = useTranslation('messaging')
  const { resolvedLocale } = useLocale()
  const annotationDraft = chatId ? sessionAnnotations.forConversation({ kind: 'chat', chatId }) : undefined
  const { toast } = useToast()
  const [sending, setSending] = useState(false)
  const sendingRef = useRef(false)
  const submissions = useRef(new Map<string, SendSubmission>())
  const draftChatId = chatId ?? null
  const activeChatIdRef = useRef(draftChatId)
  activeChatIdRef.current = draftChatId
  const rosterNameIndex = useMemo(() => buildRosterNameIndex(groupMembers ?? []), [groupMembers])
  const handleSend = useCallback(async (value?: string) => {
    // Enter reaches this hook directly, including while an attachment is becoming a message.
    if (sendingRef.current) return
    const submittedAt = performance.now()
    const typed = (value ?? text).trim()
    const annotated = annotationDraft?.items ?? []
    const images = annotated.flatMap(item => item.kind === 'browser' ? [item.screenshot] : [])
    const pendingFiles = [...attachments.map(attachment => attachment.file), ...images]
    if (disabled) {
      toast(disabledReason || t('composer.disabled'), 'info')
      return
    }
    if (!typed && !pendingFiles.length && !annotated.length) return
    if (images.length && !onSendAttachments) {
      toast(translateSessionMessage('annotations.sendUnavailable'), 'info')
      return
    }
    // Inline images and comments travel with the text as one message.
    const words = withoutInlineImages(typed).trim()
    const { annotations } = annotatedSend(words, annotated, resolvedLocale)
    const annotationFields = annotations ? { annotations } : {}
    const content = contentWithQuote(words, quoteContent)
    const replyToMessageId = quoteContent?.messageId ?? null
    const explicitIds = resolveMentionUserIds(typed, activeMentionTargets.map(target => target.userId), members, !!isGroupChat)
    const openingCall = () => !whisperTarget && isGroupChat && !explicitIds.length && !replyToMessageId
      ? resolveOpeningAgentCall(rosterNameIndex, typed) : null
    const rosterIds = openingCall()
    sendingRef.current = true
    setSending(true)

    // With no named recipient, address the editors or authors of the cited material.
    const citedScope = () => rosterIds && !rosterIds.length && currentUserId && chatId
      ? { ownerId: currentUserId, groupId: chatId, memberIds: (groupMembers ?? []).map(member => member.id) } : null
    const cited = citedScope()
    const citedText = () => [typed, ...annotated.flatMap(item => item.kind === 'file' ? [item.file.target] : [])].join('\n')
    const citedIds = cited ? [
      ...await citeRecipientIds(cited.groupId, citedText(), cited.ownerId, cited.memberIds),
      ...annotated.flatMap(item => item.kind === 'message' && item.authorId && item.authorId !== cited.ownerId && cited.memberIds.includes(item.authorId) ? [item.authorId] : []),
    ] : []
    // @@@1703 Typed and picked @mentions have the same structured delivery; #1641 does the same for opening calls.
    const route = () => whisperTarget ? { toUserIds: [whisperTarget.userId], replyToMessageId, isWhisper: true }
      : { toUserIds: [...new Set(explicitIds.length ? explicitIds : rosterIds?.length ? rosterIds : citedIds)], replyToMessageId }
    const sendOptions = route()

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
        const first = firstMentionedUserId(typed, explicitIds, members)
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
        if (pendingFiles.length && onSendAttachments) {
          await beforeSend?.()
          // Resolves when file rows are on screen. Uploading continues after the composer is free.
          await onSendAttachments(pendingFiles, { toUserIds: sendOptions.toUserIds, replyToMessageId: replyToMessageId ?? undefined,
            isWhisper: !!whisperTarget, caption: content || undefined, ...annotationFields,
            // The pending files sent read-only (their chips' 「只读」).
            ...(attachments.some(a => a.readOnly) ? { readOnly: new Set(attachments.flatMap(a => a.readOnly ? [a.file] : [])) } : {}) })
          filesOwned = true
        } else if (content || annotations) {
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
  }, [draft, beforeSend, chatId, draftChatId, currentUserId, text, attachments, activeMentionTargets, members, rosterNameIndex, isGroupChat, groupMembers, onSend, onSendAttachments, quoteContent, onQuoteConsumed, t, toast, disabled, disabledReason, whisperTarget, onExitWhisper, writeDraft, inputRef, mobile, annotationDraft, resolvedLocale])

  return { sending, handleSend }
}
