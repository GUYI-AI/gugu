import { useCallback, useMemo, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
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
import type { createDraftWriter } from '../../store/chatDraftWrites'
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
type SendSubmissions = Map<string, SendSubmission>
type ChatRecipientContext = Pick<ChatMessageComposerProps, 'whisperTarget' | 'quoteContent' | 'isGroupChat'>
type ChatDraftWriter = ReturnType<typeof createDraftWriter>['writeDraft']

function canSubmitChatInput(
  { typed, pendingFiles, annotated, images }: {
    typed: string
    pendingFiles: File[]
    annotated: readonly SessionAnnotation[]
    images: File[]
  },
  { disabled, disabledReason, onSendAttachments }: Pick<ChatMessageComposerProps, 'disabled' | 'disabledReason' | 'onSendAttachments'>,
  toast: ReturnType<typeof useToast>['toast'],
  t: TFunction<'messaging'>,
): boolean {
  if (disabled) {
    toast(disabledReason || t('composer.disabled'), 'info')
    return false
  }
  if (!typed && pendingFiles.length === 0 && !annotated.length) return false
  if (images.length && !onSendAttachments) {
    toast(translateSessionMessage('annotations.sendUnavailable'), 'info')
    return false
  }
  return true
}

function prepareChatContent(
  typed: string,
  annotated: readonly SessionAnnotation[],
  quoteContent: ChatMessageComposerProps['quoteContent'],
  resolvedLocale: Parameters<typeof annotatedSend>[2],
) {
  // The words stay the words; the comments travel beside them (cards for people, their promptText for agents).
  // Pictures placed in the words go out as this message's files, the words as its text: one message, as typed.
  const words = withoutInlineImages(typed).trim()
  const { annotations } = annotatedSend(words, annotated, resolvedLocale)
  const content = contentWithQuote(words, quoteContent)
  return { content, annotations }
}

function immediateChatRecipients(
  typed: string,
  activeMentionTargets: MentionTarget[],
  members: MentionCandidate[],
  rosterNameIndex: ReturnType<typeof buildRosterNameIndex>,
  { whisperTarget, quoteContent, isGroupChat }: ChatRecipientContext,
) {
  // @@@whisper (#820) — 悄悄话模式下覆盖 toUserIds + 附加 isWhisper flag；禁用 @提及。
  const replyToMessageId = quoteContent?.messageId ?? null
  const explicitRecipientIds = resolveMentionUserIds(
    typed,
    activeMentionTargets.map((target) => target.userId),
    members,
    !!isGroupChat,
  )
  const undirected = !whisperTarget && isGroupChat && explicitRecipientIds.length === 0 && !replyToMessageId
  const rosterRecipientIds = undirected ? resolveOpeningAgentCall(rosterNameIndex, typed) : []
  return { replyToMessageId, explicitRecipientIds, undirected, rosterRecipientIds }
}

function citedChatText(typed: string, annotated: readonly SessionAnnotation[]): string {
  return [typed, ...annotated.flatMap(item => item.kind === 'file' ? [item.file.target] : [])].join('\n')
}

function annotationRecipients(annotated: readonly SessionAnnotation[], currentUserId: string, memberIds: string[]): string[] {
  return annotated.flatMap(item =>
    item.kind === 'message' && item.authorId && item.authorId !== currentUserId && memberIds.includes(item.authorId) ? [item.authorId] : [])
}

function chatSendOptions(
  whisperTarget: ChatMessageComposerProps['whisperTarget'],
  replyToMessageId: string | null,
  explicitRecipientIds: string[],
  rosterRecipientIds: string[],
  citedRecipientIds: string[],
) {
  return whisperTarget
    ? {
        toUserIds: [whisperTarget.userId],
        replyToMessageId,
        isWhisper: true,
      }
    : {
        // @@@1703 — union picker selections with @tokens typed inline. Typing "@Name " without selecting the
        // picker left mentionTargets empty → to_user_ids=null → the DB non-@ branch drops passive members
        // (listen_mode = active) → silence. Parse the typed text for member @tokens too so a typed
        // @mention hard-triggers identically to a picked one.
        // #1641 human-only send adapter: an opening call resolved against the already-subscribed group
        // roster becomes the same structural recipient as @. The DB trigger still reads no message text.
        toUserIds: [...new Set(explicitRecipientIds.length ? explicitRecipientIds : rosterRecipientIds.length ? rosterRecipientIds : citedRecipientIds)],
        replyToMessageId,
      }
}

type ChatSendOptions = ReturnType<typeof chatSendOptions>

function submissionFor(
  submissions: SendSubmissions,
  scope: string,
  currentUserId: ChatMessageComposerProps['currentUserId'],
  chatId: ChatMessageComposerProps['chatId'],
  revision: object,
  annotated: readonly SessionAnnotation[],
  sendOptions: ChatSendOptions,
): SendSubmission {
  const annotationRevision = annotated.length ? annotated : undefined
  const destination = JSON.stringify([!!sendOptions.isWhisper, sendOptions.replyToMessageId, [...sendOptions.toUserIds].sort()])
  let submission = submissions.get(scope)
  if (!submission || submission.revision !== revision || submission.annotations !== annotationRevision || submission.destination !== destination) {
    const id = crypto.randomUUID()
    submission = { id, revision, annotations: annotationRevision, destination, failure: messageFailureNotice(['im', currentUserId ?? 'signed-out', chatId ?? 'composer', id]) }
    submissions.set(scope, submission)
  }
  return submission
}

function rememberSentRecipient({
  mobile, isGroupChat, currentUserId, chatId, whisperTarget, onExitWhisper, typed, explicitRecipientIds, members,
}: Pick<ChatMessageComposerProps, 'isGroupChat' | 'currentUserId' | 'chatId' | 'whisperTarget' | 'onExitWhisper'> & {
  mobile: boolean
  typed: string
  explicitRecipientIds: string[]
  members: MentionCandidate[]
}): void {
  if (!mobile && isGroupChat && currentUserId && chatId && !whisperTarget) {
    const first = firstMentionedUserId(typed, explicitRecipientIds, members)
    if (first !== undefined) rememberGroupMention(currentUserId, chatId, first)
  }
  // @@@whisper (#820) — clear whisper mode after a successful send.
  if (whisperTarget) onExitWhisper?.()
}

type RestoreUnsentDraft = {
  err: unknown
  draft: ChatDraft
  chatId: ChatMessageComposerProps['chatId']
  activeChatIdRef: RefObject<string | null>
  typed: string
  clearedRevision: object
  submission: SendSubmission
  attempt: ReturnType<SendSubmission['failure']['begin']>
  filesOwned: boolean
  snapshotAttachments: ChatDraft['attachments']
  activeMentionTargets: MentionTarget[]
  sendOptions: ChatSendOptions
  writeDraft: ChatDraftWriter
  t: TFunction<'messaging'>
}

function restoreUnsentDraft({
  err, draft, chatId, activeChatIdRef, typed, clearedRevision, submission, attempt, filesOwned,
  snapshotAttachments, activeMentionTargets, sendOptions, writeDraft, t,
}: RestoreUnsentDraft): void {
  const unchanged = draft.revisionOf(chatId ?? null) === clearedRevision
  const reason = String((err as Error)?.message ?? err)
  rendererLogger('chat/send').error({ chatId, error: reason }, 'message send failed')
  // Rollback restores only UNSENT intent. @@@2188 - units already in the conversation must NOT return to the
  // draft, or a retry re-sends them (duplicate attachment). Files become rows all together or not at all.
  const unsentAttachments = filesOwned ? [] : snapshotAttachments
  // @@@draft-attachment (#1872) - restore WITHOUT contaminating the wrong chat: send is async, so the
  // user may have switched away mid-flight (composer stays mounted, chatId differs). Restore into the
  // LIVE composer only when still on the sending chat; otherwise re-persist into the ORIGINAL chat's
  // store (its restore path picks it up on return) — never leaking a private file into another chat.
  const restoredMentions = sendOptions.toUserIds.length > 0 ? activeMentionTargets : []
  // `?? null` so a composer with no chat context (chatId undefined) still matches the null-initialized
  // ref and restores locally — the "switched away" branch only applies to a real chatId change.
  if (activeChatIdRef.current === (chatId ?? null)) {
    // Reuse the same File objects but mint fresh preview URLs (the old ones may already be revoked).
    // 合并而非覆盖:多件逐一上传的空档里用户可能又加了附件、又打了字,整体替换会把它们吞掉。
    writeDraft(chatId, { at: 'start', text: typed })
    draft.setMentionTargets((current) => [...restoredMentions, ...current.filter((m) => !restoredMentions.some((r) => r.userId === m.userId))])
    draft.setAttachments((current) => [...unsentAttachments.map(withPreviewUrl), ...current])
  } else if (chatId) {
    draft.persistTo(chatId, { text: typed, mentions: restoredMentions, attachments: unsentAttachments })
  }
  // Drop the now-stale snapshot URLs (replaced by fresh ones above, or unused when persisting to store).
  revokeAttachmentPreviewUrls(snapshotAttachments)
  if (unchanged) submission.revision = draft.revisionOf(chatId ?? null)
  attempt.failed(chatSendFailureNotice(unsentAttachments.map((attachment) => attachment.file), err, t))
}

type PreparedChatSend = Pick<ChatMessageComposerProps,
  'onSend' | 'beforeSend' | 'onSendAttachments' | 'onQuoteConsumed' | 'chatId' | 'currentUserId' | 'isGroupChat' | 'whisperTarget' | 'onExitWhisper'
> & {
  draft: ChatDraft
  inputRef: RefObject<HTMLElement | null>
  mobile: boolean
  typed: string
  submittedAt: number
  pendingFiles: File[]
  /** The pending files sent read-only (their chips' 「只读」). */
  readOnlyFiles: ReadonlySet<File>
  content: string
  annotated: readonly SessionAnnotation[]
  annotations: ReturnType<typeof annotatedSend>['annotations']
  annotationDraft: ReturnType<typeof sessionAnnotations.forConversation> | undefined
  sendOptions: ChatSendOptions
  revision: object
  submission: SendSubmission
  submissions: SendSubmissions
  scope: string
  activeChatIdRef: RefObject<string | null>
  activeMentionTargets: MentionTarget[]
  explicitRecipientIds: string[]
  members: MentionCandidate[]
  writeDraft: ChatDraftWriter
  t: TFunction<'messaging'>
  sendingRef: RefObject<boolean>
  finishSending: () => void
}

async function dispatchChatSend({
  onSend, beforeSend, onSendAttachments, onQuoteConsumed, chatId, currentUserId, isGroupChat, whisperTarget, onExitWhisper,
  draft, inputRef, mobile, typed, submittedAt, pendingFiles, readOnlyFiles, content, annotated, annotations, annotationDraft, sendOptions,
  revision, submission, submissions, scope, activeChatIdRef, activeMentionTargets, explicitRecipientIds, members, writeDraft,
  t, sendingRef, finishSending,
}: PreparedChatSend): Promise<void> {
  const attempt = submission.failure.begin()
  let clearedRevision = revision

  // Snapshot current attachments so we can roll back on failure
  const snapshotAttachments = draft.attachments
  // Once the files are rows in the conversation they belong to those rows (uploading, failing, resending there):
  // a later failure in this send never puts them back in the composer.
  let filesOwned = false
  // #2581 文字和文件是一次发出的一条:文字挂在最后一个文件上(什么类型都一样),带引用回复时引用也跟着文件走。
  const captionOnFiles = pendingFiles.length > 0 && !!onSendAttachments
  try {
    // C1:先清空输入框、先上屏乐观气泡。会话就绪不再挡在前面(它可能要重开会话,气泡迟迟不出):
    // 文字消息把它交给 outbox 在投递前 await,失败时气泡变「未送达」可重试,❌ 退回输入框。
    draft.clear(typed)
    draft.flush()
    clearedRevision = draft.revisionOf(chatId ?? null)
    onQuoteConsumed?.()
    scheduleComposerFocus('message-sent', { target: () => inputRef.current, mobileShell: mobile })
    if (pendingFiles.length > 0 && onSendAttachments) await beforeSend?.()

    // Resolves once the files are on screen; their bytes upload after the composer is free again. The text goes with them.
    if (captionOnFiles && onSendAttachments) {
      await onSendAttachments(pendingFiles, { toUserIds: sendOptions.toUserIds, replyToMessageId: sendOptions.replyToMessageId ?? undefined, isWhisper: !!whisperTarget, caption: content || undefined, ...(annotations ? { annotations } : {}), ...(readOnlyFiles.size ? { readOnly: readOnlyFiles } : {}) })
      filesOwned = true
    } else if (content || annotations) {
      await onSend(content, { ...sendOptions, clientMessageId: submission.id, beforeDeliver: beforeSend, submittedAt, ...(annotations ? { annotations } : {}) })
    }
    annotationDraft?.submitted(annotated)
    if (attempt.succeeded() && submissions.get(scope) === submission) submissions.delete(scope)
    // Successful send → object URLs are no longer needed
    revokeAttachmentPreviewUrls(snapshotAttachments)
    rememberSentRecipient({ mobile, isGroupChat, currentUserId, chatId, whisperTarget, onExitWhisper, typed, explicitRecipientIds, members })
  } catch (err) {
    restoreUnsentDraft({
      err, draft, chatId, activeChatIdRef, typed, clearedRevision, submission, attempt, filesOwned,
      snapshotAttachments, activeMentionTargets, sendOptions, writeDraft, t,
    })
  } finally {
    sendingRef.current = false
    finishSending()
  }
}

/** Chat delivery owns recipients and rollback; the shared editor only submits its document. */
export function useChatMessageSend(props: ChatMessageComposerProps, draft: ChatDraft, members: MentionCandidate[], activeMentionTargets: MentionTarget[], inputRef: RefObject<HTMLElement | null>, mobile = false) {
  const { onSend, beforeSend, onSendAttachments, quoteContent, onQuoteConsumed, chatId, currentUserId, isGroupChat, disabled, disabledReason, whisperTarget, onExitWhisper } = props
  const { text, attachments } = draft
  const { writeDraft } = useChatStore('writeDraft')
  const { t } = useTranslation('messaging')
  const { resolvedLocale } = useLocale()
  const annotationDraft = chatId ? sessionAnnotations.forConversation({ kind: 'chat', chatId }) : undefined
  const { toast } = useToast()
  const [sending, setSending] = useState(false)
  const sendingRef = useRef(false)
  const submissions = useRef(new Map<string, SendSubmission>())
  const activeChatIdRef = useRef(chatId ?? null)
  activeChatIdRef.current = chatId ?? null
  const rosterNameIndex = useMemo(() => buildRosterNameIndex(props.groupMembers ?? []), [props.groupMembers])
  const handleSend = useCallback(async (value?: string) => {
    // 回车走 handleKeyDown 直达这里、不看按钮的 disabled:在途时再进就会把同一批附件重发一遍。
    if (sendingRef.current) return
    const submittedAt = performance.now()
    const typed = (value ?? text).trim()
    const annotated = annotationDraft?.items ?? []
    const images = annotated.flatMap(item => item.kind === 'browser' ? [item.screenshot] : [])
    const pendingFiles = [...attachments.map((a) => a.file), ...images]
    if (!canSubmitChatInput({ typed, pendingFiles, annotated, images }, { disabled, disabledReason, onSendAttachments }, toast, t)) return
    const { content, annotations } = prepareChatContent(typed, annotated, quoteContent, resolvedLocale)
    const { replyToMessageId, explicitRecipientIds, undirected, rosterRecipientIds } = immediateChatRecipients(
      typed, activeMentionTargets, members, rosterNameIndex, { whisperTarget, quoteContent, isGroupChat },
    )
    sendingRef.current = true
    setSending(true)
    // A message that cites chat files or comments on members' messages or files, and names no one, goes to the members who
    // made those files and wrote those messages.
    const memberIds = (props.groupMembers ?? []).map((member) => member.id)
    const citedRecipientIds = undirected && rosterRecipientIds.length === 0 && currentUserId && chatId
      ? [...await citeRecipientIds(chatId, citedChatText(typed, annotated), currentUserId, memberIds), ...annotationRecipients(annotated, currentUserId, memberIds)]
      : []
    const sendOptions = chatSendOptions(whisperTarget, replyToMessageId, explicitRecipientIds, rosterRecipientIds, citedRecipientIds)
    const scope = JSON.stringify([currentUserId, chatId])
    const revision = draft.revisionOf(chatId ?? null)
    const submission = submissionFor(submissions.current, scope, currentUserId, chatId, revision, annotated, sendOptions)
    return dispatchChatSend({
      onSend, beforeSend, onSendAttachments, onQuoteConsumed, chatId, currentUserId, isGroupChat, whisperTarget, onExitWhisper,
      draft, inputRef, mobile, typed, submittedAt, pendingFiles, readOnlyFiles: new Set(attachments.flatMap((a) => a.readOnly ? [a.file] : [])),
      content, annotated, annotations, annotationDraft, sendOptions, revision, submission, submissions: submissions.current, scope, activeChatIdRef, activeMentionTargets, explicitRecipientIds,
      members, writeDraft, t, sendingRef, finishSending: () => setSending(false),
    })
  }, [draft, beforeSend, chatId, currentUserId, text, attachments, activeMentionTargets, members, rosterNameIndex, isGroupChat, props.groupMembers, onSend, onSendAttachments, quoteContent, onQuoteConsumed, t, toast, disabled, disabledReason, whisperTarget, onExitWhisper, writeDraft, inputRef, mobile, annotationDraft, resolvedLocale])

  return { sending, handleSend }
}
