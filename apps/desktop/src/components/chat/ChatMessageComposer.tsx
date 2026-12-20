import { preserveComposerFocus } from '@/mobile/composer/composer-focus'
import { VoiceChatComposer as ChatComposer } from './VoiceChatComposer'
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { observer } from 'mobx-react-lite'
import { sessionAnnotations } from '@renderer/features/sessions/annotations/session-annotations'
import { AnnotationTray } from '@renderer/features/sessions/annotations/annotation-tray'
import { useTranslation } from 'react-i18next'
import { formatAttachmentSize } from '@gugu/core/shared/ui/attachmentModels'
import { resolveReplyDelivery } from '@gugu/core/shared/replyDelivery'
import { MessageProvider, type ComposerAttachment, type MentionItem, type PromptEditorRef } from '@gugu/session-ui/react/components'
import { SessionUiTheme } from '@/components/sessionpage/SessionUiTheme'
import { useLocale } from '@/i18n'
import { focusComposer, registerComposerFocusTarget, scheduleComposerFocus } from '@/lib/focusComposer'
import { useComposerEntryFocus } from '@/lib/composerEntryFocus'
import { activeMentionPicks } from '@/lib/mention'
import { AUTOMATION_TEST_IDS } from '@/lib/automationDom'
import { UI_EVENTS } from '@/lib/uiEvents'
import { useChatStore } from '../../store/chatContext'
import { useTheme } from '../../store/theme'
import { useMobileShell } from '../../hooks/useMobileShell'
import { useInChatSlot } from '../../lib/shellSlots'
import { sessionComposerDockedWidthClassName } from '../../session/renderer/features/sessions/session-composer-styles'
import { useChatSessionDrop } from './useChatSessionDrop'
import { translateSessionMessage } from '../../session/renderer/localization/locale-store'
import { useDraftAttachmentPreview } from './useDraftAttachmentPreview'
import { useChatDraftState, makePendingAttachment, revokeAttachmentPreviewUrls } from './useChatDraft'
import { useChatMessageSend } from './useChatMessageSend'
import { ComposerToolbarButton, ComposerAttachButton } from './ComposerAttachButton'
import { sendsOriginal, usePhoneOriginalPhotos } from './usePhoneOriginalPhotos'
import ExpressionPicker from './ComposerExpressionPicker'
import { usePhoneComposerTray } from './usePhoneComposerTray'
import { warmStickerLibrary } from '@/lib/stickers/stickerLibraryReplica'
import { compressImage, sendsCompressed, type ImageSource } from '@/lib/files/compressImage'
import { Popover } from '../ui/Popover'
import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import { PhoneChatCheck, Smile } from '@/lib/icons'
import { useComposerVerbTakeover } from './useComposerVerbTakeover'
import { ChatComposerContextBands } from './ChatComposerContextBands'
import { useGroupMentionProvider } from './useGroupMentionProvider'
import type { ChatMessageComposerProps } from './chatComposerModels'
import { useAttachmentFileSelection } from '@/hooks/useAttachmentFileSelection'
import { useGroupMentionHint } from './useGroupMentionHint'
import { DraftNotification } from './DraftNotification'
import { canSubmitDraft, draftHasWords } from './composerAddress'
import { usePromptLibrary } from '@renderer/features/library/prompts/use-prompt-library'
import { promptSlashItems, runPromptCommand } from '@renderer/features/library/prompts/prompt-slash-items'
import './group-mention-hint.css'
export type { ChatMessageComposerProps } from './chatComposerModels'

const EMPTY_MEMBERS: NonNullable<ChatMessageComposerProps['groupMembers']> = []
const EMPTY_STATUSES: NonNullable<ChatMessageComposerProps['agentStatuses']> = {}
const EMPTY_MESSAGES: NonNullable<ChatMessageComposerProps['messages']> = []

/** Chat-specific delivery and context around the same editor used by ACP tasks. */
export const ChatMessageComposer = observer(function ChatMessageComposer(props: ChatMessageComposerProps) {
  const { chatId, isGroupChat, groupMembers = EMPTY_MEMBERS, currentUserId, agentStatuses = EMPTY_STATUSES,
    placeholder, mentionToInsert, onMentionInserted, quoteContent, onExitWhisper: exitWhisper,
    messages = EMPTY_MESSAGES, hidden = false } = props
  const [publicQuote, setPublicQuote] = useState<typeof quoteContent>(null)
  const replySource = quoteContent?.source
  const { draftWhispers, setDraftWhisper } = useChatStore('draftWhispers', 'setDraftWhisper')
  const whisperTo = props.whisperTarget?.userId ?? (chatId ? draftWhispers[chatId] : undefined)
  const delivery = resolveReplyDelivery({ senderUserId: currentUserId, source: replySource,
    toUserIds: whisperTo ? [whisperTo] : [],
    whisper: whisperTo ? true : quoteContent && publicQuote === quoteContent ? false : undefined })
  const privatePeer = delivery?.isWhisper ? delivery.toUserIds[0] : undefined
  const whisperTarget = useMemo(() => privatePeer ? { userId: privatePeer, displayName: groupMembers.find((member) => member.id === privatePeer)?.name
    ?? (props.whisperTarget?.userId === privatePeer ? props.whisperTarget.displayName : quoteContent?.senderName ?? privatePeer) } : null,
  [privatePeer, groupMembers, props.whisperTarget, quoteContent?.senderName])
  const onExitWhisper = useCallback(() => { setPublicQuote(quoteContent); if (chatId) setDraftWhisper(chatId, null); exitWhisper?.() }, [quoteContent, chatId, setDraftWhisper, exitWhisper])
  const deliveryProps = { ...props, whisperTarget, onExitWhisper }
  const { t } = useTranslation('messaging')
  const replyUnavailable = !delivery || (!!quoteContent?.messageId && !replySource)
  const disabled = props.disabled || replyUnavailable
  const disabledReason = replyUnavailable ? t('composer.replyUnavailable') : props.disabledReason
  const { resolvedLocale } = useLocale()
  const { theme } = useTheme()
  const mobile = useMobileShell()
  const draft = useChatDraftState(chatId)
  const shape = useSyncExternalStore(draft.live.subscribe, draft.live.shape)
  const hasWords = useSyncExternalStore(draft.live.subscribe, () => draftHasWords(draft.live.read()))
  const annotationConversation = useMemo(() => chatId ? { kind: 'chat' as const, chatId } : undefined, [chatId])
  const annotationDraft = annotationConversation ? sessionAnnotations.forConversation(annotationConversation) : undefined
  const { setText, mentionTargets, setMentionTargets, attachments, setAttachments } = draft
  const fileSelection = useAttachmentFileSelection(attachments, chatId)
  const draftPreview = useDraftAttachmentPreview(chatId, mobile && !hidden, id => attachments.find(item => item.id === id)?.file, (id, file, caption) => replaceAttachment(id, file, caption))
  const editorApiRef = useRef<PromptEditorRef | null>(null)
  const inputRef = useRef<HTMLElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [mentionMenuOpen, setMentionMenuOpen] = useState(false)
  const inChatSlot = useInChatSlot()
  const takenOver = useComposerVerbTakeover(chatId)
  const { identitiesById, registerDraftEditor } = useChatStore('identitiesById', 'registerDraftEditor')
  const { members, mentionProvider, renderMentionIcon, pickOf } = useGroupMentionProvider({ chatId, isGroupChat: !!isGroupChat, groupMembers, currentUserId: currentUserId ?? null,
    agentStatuses, messages, replyToMessageId: quoteContent?.messageId, enabled: !whisperTarget })
  const activeIds = useSyncExternalStore(draft.live.subscribe, () => JSON.stringify(
    mentionTargets.length ? activeMentionPicks(draft.live.read(), mentionTargets, members).map(target => target.userId) : [],
  ))
  const { sending, handleSend, planFor } = useChatMessageSend({ ...deliveryProps, disabled, disabledReason }, draft, members, annotationDraft, inputRef, mobile)
  const canSubmit = canSubmitDraft(hasWords, attachments.length, annotationDraft?.items ?? [], !!props.onSendAttachments)
  // Never deliver an in-flight sticker to another account, conversation, or whisper audience.
  const shelfOwner = props.personalStickerShelf && chatId ? currentUserId : null
  const scope = JSON.stringify([currentUserId, chatId, privatePeer, quoteContent?.messageId,
    activeIds, !!props.onSendAttachments, shelfOwner])
  const expressionsEnabled = !disabled && !hidden && !takenOver && !sending
  // The dock stays in the column until the tray has fallen, so the transcript comes down with it.
  const tray = usePhoneComposerTray({ mobile, enabled: expressionsEnabled, animated: !hidden && !takenOver, scope, input: inputRef, fileInput: fileInputRef,
    onPhotos: (files, recentPhotoId) => enqueueImages(files, 'photo', recentPhotoId), onOpenChange: props.onPhonePanelOpenChange })
  const { expressionsOpen, close: closePicker } = tray
  const liveScope = useRef<string | undefined>(undefined)
  useLayoutEffect(() => { liveScope.current = expressionsOpen ? scope : undefined; return () => { liveScope.current = undefined } }, [scope, expressionsOpen])
  const warmShelfOwner = !hidden && props.onSendAttachments ? shelfOwner : null
  useEffect(() => { if (warmShelfOwner) warmStickerLibrary(warmShelfOwner) }, [warmShelfOwner])
  useImperativeHandle(props.mobileDismissRef, () => () => {
    if (mobile && !hidden && !takenOver) tray.dismiss()
  })
  // The editor arrives after this component mounts: an entry into a conversation just opened waits for it.
  const [editorUp, setEditorUp] = useState(false)
  const receiveInput = useCallback((element: HTMLElement | null) => { inputRef.current = element; setEditorUp(!!element) }, [])
  const enqueueFiles = useCallback((files: File[], recentPhotoId?: string) => {
    const picked = fileSelection.choose(files)
    if (picked.length) setAttachments((pending) => [...pending, ...picked.map(({ file, id }) => ({
      ...makePendingAttachment(file, id), recentPhotoId,
    }))])
    return picked
  }, [fileSelection, setAttachments])
  const { dataDropTypes, onDataDropped, onDirectoriesDropped, invitation } = useChatSessionDrop({ chatId, isGroupChat: isGroupChat && !mobile, groupMembers, provider: mentionProvider, editorApiRef, enabled: !hidden && !disabled, attachFiles: enqueueFiles })
  const { original: originalPick, currentChoice, select: selectOriginal } = usePhoneOriginalPhotos(JSON.stringify([currentUserId, chatId]), attachments)
  const keepCompressed = useCallback((id: string, file: File, original = false) => {
    const initial = currentChoice.current
    void compressImage(file).then((compressed) => {
      if (compressed === file) return
      const latest = currentChoice.current
      setAttachments((pending) => {
        const keepOriginal = initial ? (initial.key === latest?.key ? latest.original : initial.original) : original || sendsOriginal(pending)
        return pending.map(item => item.id === id && item.file === file
          ? { ...item, file: keepOriginal ? file : compressed, photo: { original: file, compressed } } : item)
      })
    })
  }, [currentChoice, setAttachments])
  // Album and camera photos go compressed unless the draft's photos are set to Original; paste, drop and files keep their bytes.
  const enqueueImages = useCallback((files: File[], source: ImageSource | undefined, recentPhotoId?: string) => {
    const picked = enqueueFiles(files, recentPhotoId)
    if (sendsCompressed('people', source)) for (const { file, id } of picked) keepCompressed(id, file)
  }, [enqueueFiles, keepCompressed])
  const toggleOriginal = () => {
    selectOriginal(!originalPick)
    setAttachments((pending) => {
      const version = originalPick ? 'compressed' : 'original'
      return pending.map(item => item.photo ? { ...item, file: item.photo[version] } : item)
    })
  }
  // Edited compressed photos remain on the same compression path and retain their draft id.
  const currentAttachments = useRef(attachments)
  currentAttachments.current = attachments
  const replaceAttachment = (id: string, file: File, caption: string) => {
    const previous = currentAttachments.current.find((item) => item.id === id)
    if (!previous) return
    revokeAttachmentPreviewUrls([previous])
    setAttachments((pending) => pending.map((item) => item.id === id
      ? { ...makePendingAttachment(file, id), recentPhotoId: item.recentPhotoId, readOnly: item.readOnly } : item))
    if (caption) editorApiRef.current?.insertText(caption, 'end')
    if (previous.photo) keepCompressed(id, file, sendsOriginal([previous]))
  }

  useEffect(() => registerComposerFocusTarget(() => inputRef.current), [])
  useComposerEntryFocus(chatId ? 'chat:' + chatId : null, !hidden && editorUp && props.entryActive === true, () => {
    if (!disabled) focusComposer('chat-entry', { mobileShell: mobile, target: () => inputRef.current })
  })
  useLayoutEffect(() => registerDraftEditor(chatId ?? null, () => editorApiRef.current), [chatId, registerDraftEditor])
  useEffect(() => {
    if (!mentionToInsert) return
    editorApiRef.current?.insertMention({ id: mentionToInsert.id, label: mentionToInsert.name, name: mentionToInsert.name, kind: 'custom' }, { keepSelection: mentionToInsert.keepSelection })
    onMentionInserted?.()
  }, [mentionToInsert, onMentionInserted])
  useEffect(() => {
    if (quoteContent) scheduleComposerFocus('quote-attached', { target: () => inputRef.current })
  }, [quoteContent])
  useEffect(() => {
    const attach = (event: Event) => {
      const files = (event as CustomEvent<{ files?: unknown }>).detail?.files
      if (Array.isArray(files)) enqueueFiles(files.filter((file): file is File => file instanceof File))
    }
    window.addEventListener(UI_EVENTS.composerAttachFiles, attach)
    return () => window.removeEventListener(UI_EVENTS.composerAttachFiles, attach)
  }, [enqueueFiles])

  const composerAttachments: ComposerAttachment[] = attachments.map((attachment) => ({
    id: attachment.id, name: attachment.file.name, kind: attachment.kind === 'image' ? 'image' : 'file',
    previewUrl: attachment.previewUrl ?? undefined, mimeType: attachment.file.type, meta: formatAttachmentSize(attachment.file.size),
    hasLocalPreview: mobile,
    readOnly: attachment.readOnly === true,
  }))
  const onMentionInsert = (item: MentionItem) => {
    const pick = pickOf(item)
    if (pick) setMentionTargets((picks) => picks.some((existing) => existing.userId === pick.userId) ? picks : [...picks, pick])
  }
  const recallMembers = members.filter((member) => !identitiesById[member.id]?.removed_at)
  const { hint, ...hintEvents } = useGroupMentionHint({ accountId: currentUserId, chatId, members: recallMembers, empty: shape === 'empty',
    enabled: !mobile && !!isGroupChat && !disabled && !sending && !hidden && !takenOver && !whisperTarget,
    editor: editorApiRef, input: inputRef })
  const notificationEnabled = !!isGroupChat && !disabled && !sending && !hidden && !takenOver && !whisperTarget
  const editorOptions = { inputTestId: AUTOMATION_TEST_IDS.chatComposer, messageChat: chatId ?? undefined,
    inputRef: receiveInput, clearOnSubmit: false, enterBehavior: mobile ? 'newline' as const : 'submit' as const, emptyHint: hint,
    onMentionMenuOpenChange: setMentionMenuOpen }
  // `/`: the person's prompts and their Apps' (prompt-slash-items.ts, the session composer's same list) — the chat's `/` had nothing.
  const { value: prompts, overrides } = usePromptLibrary()
  const queryPrompts = useCallback(async (query: string) => promptSlashItems(prompts, overrides, translateSessionMessage('chat.prompts'), query.trim().toLowerCase()), [prompts, overrides])
  const resumeDraft = () => { if (!mobile) scheduleComposerFocus('caret-move', { target: () => inputRef.current }) }
  async function sendPickerSticker(read: (signal: AbortSignal) => Promise<File>, signal: AbortSignal) {
    if (liveScope.current !== scope || signal.aborted || !delivery || !props.onSendAttachments) return false
    await props.beforeSend?.()
    if (liveScope.current !== scope || signal.aborted) return false
    const file = await read(signal)
    if (liveScope.current !== scope || signal.aborted) return false
    // Publish the authorized bytes as a group attachment. Never share the library reference.
    await props.onSendAttachments([file], { toUserIds: delivery.toUserIds, isWhisper: delivery.isWhisper, replyToMessageId: quoteContent?.messageId, isSticker: true })
    if (liveScope.current === scope) resumeDraft()
    return true
  }
  const stickersSendable = !!props.onSendAttachments
  const expressionPicker = (expressionsOpen || tray.expressionsShown) &&
    <ExpressionPicker key={`${scope}:${tray.trayTurn}`} mobile={mobile} shelfUserId={shelfOwner} accountId={currentUserId}
      onClose={closePicker}
      onEmoji={emoji => editorApiRef.current?.insertText(emoji, 'selection')}
      onPackSticker={stickersSendable && chatId && currentUserId ? sendPickerSticker : undefined}
      onSticker={stickersSendable && shelfOwner ? (id, signal) => sendPickerSticker(async current => {
        const { stageStickerFile } = await import('@/lib/stickers/stickerLibraryRepository')
        return stageStickerFile(shelfOwner, id, current)
      }, signal) : undefined} />
  return <SessionUiTheme theme={theme}>
    <MessageProvider locale={resolvedLocale} translate={translateSessionMessage}>
      <div {...hintEvents} title={disabledReason} data-chat-composer-host="" data-sending={sending} hidden={hidden || takenOver}>
        <input ref={fileInputRef} type="file" multiple hidden onChange={(event) => { enqueueFiles(Array.from(event.target.files ?? [])); event.target.value = '' }} />
        {tray.photoInputs}
        <ChatComposerContextBands {...deliveryProps} phone={mobile} />
        {invitation}
        <ChatComposer voiceButton={ComposerToolbarButton} key={chatId} voiceEnabled={!hidden && !takenOver} editorApiRef={editorApiRef} editorOptions={editorOptions} mobile={mobile}
          disabled={disabled} disabledPlaceholder={placeholder ?? disabledReason} canSubmit={!sending && canSubmit}
          placeholder={whisperTarget ? t('composer.whisperPlaceholder', { name: whisperTarget.displayName }) : placeholder ?? (mobile ? t('composer.mobilePlaceholder') : t('composer.placeholder'))}
          onInputChange={setText} onSubmit={handleSend} onMentionInsert={onMentionInsert}
          mentionProvider={mentionProvider} renderMentionIcon={renderMentionIcon} queryCommands={queryPrompts} onCommand={runPromptCommand} dataDropTypes={dataDropTypes} onDataDropped={onDataDropped}
          onFilesDropped={enqueueFiles} onImageFilesDropped={enqueueImages} inlineImages onDirectoriesDropped={onDirectoriesDropped}
          attachments={composerAttachments} onViewAttachment={draftPreview.open} onAttachmentsChange={(next) => { const kept = attachments.filter((file) => next.some((item) => item.id === file.id)); revokeAttachmentPreviewUrls(attachments.filter((file) => !kept.includes(file))); setAttachments(kept) }}
          photoOption={mobile && attachments.some(item => item.photo) && <Button variant="ghost" className="gg-phone-photo-quality"
            role="checkbox" aria-checked={originalPick} disabled={!expressionsEnabled} data-testid="chat-composer-original"
            onPointerDown={preserveComposerFocus} onMouseDown={preserveComposerFocus} onClick={toggleOriginal}>
            <span aria-hidden>{originalPick && <PhoneChatCheck />}</span>{t('composer.originalPhotos')}
          </Button>}
          attachmentExtra={annotationConversation && annotationDraft?.items.length ? <AnnotationTray conversation={annotationConversation} onSend={() => { void handleSend() }} enabled={canSubmit && !disabled && !sending && !hidden && !takenOver} /> : null}
          onAttachmentReadOnlyChange={(id) => setAttachments((pending) => pending.map((item) => item.id === id ? { ...item, readOnly: !item.readOnly } : item))}
          beforeSubmit={<DraftNotification key={chatId} live={draft.live} planFor={planFor}
            input={{enabled: notificationEnabled, chatId, members: groupMembers, agents: props.groupAgents, reply: replySource}}
            phone={mobile} mentionMenuOpen={mentionMenuOpen} userId={currentUserId} onMention={member => editorApiRef.current?.insertMention({
            id: member.id, label: member.name, name: member.name, role: member.type, kind: 'custom',
          })} />}
          phoneChatActions={mobile ? () => tray.actions(props.roomControls) : undefined}
          toolbarExtra={!mobile && <><ComposerAttachButton disabled={disabled} onPickFile={() => fileInputRef.current?.click()} />
              <Popover.Root open={expressionsOpen} onOpenChange={open => { if (open && expressionsEnabled) tray.openExpressions(); else closePicker() }}>
                <Popover.Trigger disabled={!expressionsEnabled} render={<IconButton shape="pill" size="md" title={t('composerExpressions.title')}
                  aria-label={t('composerExpressions.title')} data-testid="chat-composer-expressions"><Smile /></IconButton>} />
                {expressionPicker}
              </Popover.Root></>}
          className={inChatSlot ? sessionComposerDockedWidthClassName : undefined} />
        {draftPreview.panel}
        {tray.panel({ expressions: expressionPicker,
          recent: !hidden && !disabled ? { key: chatId ?? '', selected: new Set(attachments.flatMap(item => item.recentPhotoId ? [item.recentPhotoId] : [])),
            onRemove: (photo) => {
              const removed = currentAttachments.current.filter(item => item.recentPhotoId === photo.id)
              revokeAttachmentPreviewUrls(removed)
              setAttachments(pending => pending.filter(item => item.recentPhotoId !== photo.id))
            } } : undefined })}
      </div>
    </MessageProvider>
  </SessionUiTheme>
})
