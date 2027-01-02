import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { formatAttachmentSize, inferAttachmentKind } from '@gugu/core/shared/ui/attachmentModels'
import { chatDisplayName } from '@gugu/core/shared/ui/chatModels'
import type { IncomingShare } from '../../platform/types'
import { ChatPickSheet } from '../../components/chat/ChatPickSheet'
import { UI_EVENTS } from '../../lib/uiEvents'
import { useChatStore } from '../../store/chatContext'
import { useAuth } from '../../store/auth'
import { sendableConversations } from '../../components/chat/forwardMessageUtils'
import { pickSections } from '../../lib/pick/pickSections'
import { mergeShareIntoDraft } from './shareTargets'
import { fileTooLargeText } from '../../lib/files/fileLimitNotice'
import { useFileSizeLimit } from '../../lib/files/fileSizeLimit'
import './share-intake.css'
import { useRetiredAssistantId } from '../../lib/retiredAssistant'

/** 缩略图的 blob 地址在同一个 effect 里建、在它的清理里撤 —— StrictMode 重挂一次也拿到新的,❌ 在 render 里建。 */
function Thumbnail({ file }: { file: File }) {
  const ref = useRef<HTMLImageElement>(null)
  useEffect(() => {
    const url = URL.createObjectURL(file)
    if (ref.current) ref.current.src = url
    return () => URL.revokeObjectURL(url)
  }, [file])
  return <img ref={ref} alt={file.name} className="gg-si-thumb" />
}

/** 要发的内容:文字、图片缩略图、文件名与大小。 */
function SharePreview({ share }: { share: IncomingShare }) {
  const images = share.files.filter((file) => inferAttachmentKind(file) === 'image')
  const others = share.files.filter((file) => inferAttachmentKind(file) !== 'image')
  return (
    <div className="gg-si-preview">
      {share.text && <div className="gg-si-text">{share.text}</div>}
      {images.length > 0 && (
        <div className="gg-si-thumbs">
          {images.map((file, index) => <Thumbnail key={`${file.name}-${index}`} file={file} />)}
        </div>
      )}
      {others.map((file, index) => (
        <div key={`${file.name}-${index}`} className="gg-si-file">
          <span className="gg-si-file-name">{file.name}</span>
          <span className="gg-si-file-size">{formatAttachmentSize(file.size)}</span>
        </div>
      ))}
    </div>
  )
}

/**
 * 「发送到」页(product spec):选一条会话,内容放进它的输入框,由用户按发送。
 * ❌ 选完直接发 —— 发送、上传、大小限制都走输入框那一条链路。
 * The pick is the one conversation picker (ChatPickSheet), as forwarding's, without topics: a share lands in a draft.
 */
export function ShareIntakeSheet({ share: incoming, open, onDone, onClosed }: {
  share: IncomingShare
  open: boolean
  onDone: (afterClose?: () => void) => void
  onClosed: () => void
}) {
  const { t } = useTranslation('messaging')
  const limit = useFileSizeLimit()
  const over = useMemo(() => limit === undefined ? [] : incoming.files.filter((file) => file.size > limit), [incoming, limit])
  const share = useMemo(() => over.length ? { ...incoming, files: incoming.files.filter((file) => !over.includes(file)) } : incoming, [incoming, over])
  const { chats, identitiesById, profilesById, activeChatId, drafts, draftAttachments, writeDraft, setDraftAttachments } = useChatStore(
    'chats', 'identitiesById', 'profilesById', 'activeChatId', 'drafts', 'draftAttachments', 'writeDraft', 'setDraftAttachments',
  )
  const [query, setQuery] = useState('')
  const staged = useRef<IncomingShare | null>(null)
  const { user } = useAuth()
  const displayName = useCallback(
    (chat: ChatItem) => chatDisplayName(chat, identitiesById[chat.peer_user_id ?? '']?.display_name),
    [identitiesById],
  )
  const retiredAssistantId = useRetiredAssistantId()
  const typed = query.trim() !== ''
  const sendable = useMemo(
    () => sendableConversations(chats.filter((chat) => chat.kind !== 'topic'), { ownerId: user?.id, empty: typed, displayName, identitiesById, profilesById, activeChatId, drafts, retiredAssistantId }),
    [chats, user?.id, typed, displayName, identitiesById, profilesById, activeChatId, drafts, retiredAssistantId],
  )
  const hasContent = Boolean(share.text) || share.files.length > 0
  const reasonText = {
    refused: t('shareIntake.reason.refused'),
    tooLarge: t('shareIntake.reason.tooLarge'),
    unreadable: t('shareIntake.reason.unreadable'),
  }

  const sendTo = (chatId: string) => {
    // Two rapid taps can arrive before the exiting picker goes inert. Stage this delivery only once.
    if (!open || staged.current === incoming) return
    staged.current = incoming
    const next = mergeShareIntoDraft({ text: '', attachments: draftAttachments[chatId] ?? [] }, share, () => crypto.randomUUID())
    if (next.text) writeDraft(chatId, { at: 'end', text: next.text })
    setDraftAttachments(chatId, next.attachments)
    // 与点通知进会话同一条路:选中、切到对话、手机壳下钻到会话页、聚焦输入框。
    onDone(() => window.dispatchEvent(new CustomEvent(UI_EVENTS.notificationClicked, { detail: { chatId } })))
  }

  return (
    <ChatPickSheet title={t('shareIntake.title')} testId="share-intake-sheet" mobileFocusFrame mobileShareIntake open={open} onClosed={onClosed} onClose={() => onDone()}
      single sections={pickSections([{ id: 'chats', items: sendable }], query)} selected={new Set()} onToggle={sendTo}
      query={query} onQuery={setQuery} placeholder={t('shareIntake.searchChats')} listHidden={!hasContent}
      empty={typed ? t('shareIntake.noResults') : t('shareIntake.noChats')} actionLabel="" onAction={() => {}}
      above={<div className="gg-si">
        {hasContent ? <SharePreview share={share} /> : <span className="gg-si-note">{t('shareIntake.nothingToSend')}</span>}
        {over.length > 0 && (
          <span data-testid="share-intake-too-large" className="gg-si-failures">{fileTooLargeText(over, limit!)}</span>
        )}
        {share.failures.length > 0 && (
          <span data-testid="share-intake-failures" className="gg-si-failures">
            {t('shareIntake.failures', {
              names: share.failures
                .map((failure) => failure.name ? `${failure.name}(${reasonText[failure.reason]})` : reasonText[failure.reason])
                .join(t('shareIntake.listSeparator')),
            })}
          </span>
        )}
      </div>} />
  )
}
