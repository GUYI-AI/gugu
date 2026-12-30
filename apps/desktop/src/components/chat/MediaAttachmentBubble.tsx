import { useContext, useEffect, useRef, type RefObject, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { fileLimitNotice } from '@/lib/files/fileLimitNotice'
import { notify } from '@/lib/notices'
import { uploadFailureReason } from './uploadFailureReason'
import { revisionSha, type FileMetadata } from '@gugu/core/shared/fileResolver'
import type { ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { isRenderableImage } from '@gugu/core/shared/imageMime.mjs'
import { AUTOMATION_TEST_IDS } from '../../lib/automationDom'
import { holderText, useHolderBack } from '../../lib/fileHost'
import { registerAttachmentImage, sourceKeyOf, thumbnailDecoding, useAttachmentObjectUrl, type AttachmentView } from '../../lib/attachmentBytes'
import { attachmentState } from '../../lib/attachmentState'
import { useReplica } from '../../lib/replica'
import { sentFileCopy, sentFilePreview } from '../../lib/sentFileCopies'
import { useAuth } from '../../store/auth'
import { AppBundleCard } from '../appBundle/AppBundleCard'; import { isAppBundle } from '../appBundle/summarizeAppBundle'
import { openImageFromThumb } from '../../lib/imageViewer'
import { noteDeliveryOpened } from '../../lib/asks'
import { Button } from '../ui/Button'
import { useToast } from '../toastContext'
import { FileAttachmentCard } from './FileAttachmentCard'
import { isStickerImage, stickerImageBox } from './messageStickerPresentation'
import { AttachmentUploadOverlay } from './AttachmentUploadOverlay'
import { useVideoCover } from './useVideoCover'
import { VideoAttachment } from './VideoAttachment'
import { classifyDocumentPreview } from './documentPreview'
import { useAttachmentUploadProgress, type AttachmentUploadProgress } from '../../lib/attachmentUploadProgress'
import { useAttachmentChange } from '../../lib/attachmentChanges'
import { SentMessageSurface } from './sentMessageSurface'
import { useNearViewport } from './useNearViewport'
import { originalSize, validSize } from './originalSize'
import { useImageFileNow } from './useImageFileNow'
import { inlineImageStyle } from './inlineImageBox'
import { ExpiredAttachmentCard } from './ExpiredAttachmentCard'
import { Markdown } from '../markdown/Markdown'
import type { MentionRender } from './useMentionRender'
import './mediaAttachmentBubble.css'

/** What an upload that stopped for good says, in the reader's words (`uploadFailureReason`). */
const failedReason = (upload: AttachmentUploadProgress | undefined, t: TFunction<'messaging'>) =>
  upload?.failed ? uploadFailureReason(upload.reason, t) : undefined

// @@@fit-bubble 气泡正文是 align-items:flex-start 的 flex 列,子项按内容宽取 fit-content;文件名不换行,卡片的最小内容宽顶到 260px,
// 而气泡被封顶在列宽 → 窄栏下卡片从气泡右侧冒出。max-width:100% 在布局阶段按气泡内容区截回来(卡片里的文件名随之省略)。
const FIT_BUBBLE = 'max-w-full'
const reportedUploads = new WeakSet<AttachmentUploadProgress>()



// @@@inline-image-decision - 画不画成图只看「浏览器能不能画」(mime ∪ 扩展名,shared/imageMime.mjs),
// 不看写进正文的 [Kind]:历史上 agent 不带 mime_type 发的 PNG 被记成 file,这里让它们自愈。
// 字节一律经 lib/attachmentBytes(签名链接 + Cache Storage);临时故障由共享读取层静默重试,
// 条目删了说「文件已删除」。
export function MediaAttachmentBubble({ meta: sent, message, isMine, onOpenFile, senderName, chatId, onDownload, mention }: { meta: ParsedAttachment; message: MessageItem; isMine: boolean; onOpenFile?: (meta: ParsedAttachment) => void; senderName?: string; chatId?: string; onDownload?: () => void
  /** The caption's mention render (useMentionRender over the caption): its @ are drawn as a text's. */
  mention?: Pick<MentionRender, 'content' | 'mentionMarker'> }) {
  const { t } = useTranslation('messaging')
  const { user } = useAuth()
  const box = useRef<HTMLDivElement>(null)
  const managedFile = isManagedAttachmentFile(asItIsNow(sent))
  const near = useNearViewport(box, readsOnceNear(asItIsNow(sent)))
  const reading = useReplica(attachmentState, user && managedFile ? [sourceKeyOf(sent.source), sent.source] : null, { read: near })
  const metadata = { data: reading.state === 'value' ? reading.value : undefined, isError: reading.state === 'error' }
  // A message is about its file as it is now: once the file is read, its name, size and type are the file's, not the ones
  // its text was sent with (the file may have been renamed or changed since). The card's own read is the latest (it is
  // read again when the file changes: refreshFolderFiles); until it lands, what the message's row says.
  const meta = asItIsNow(sent, metadata.data)
  const messageId = message.id
  useRereadOnArrival(messageId, meta)
  const upload = useAttachmentUploadProgress(messageId)
  // A committed message can still have a separate byte transfer. Several views may show that same transfer.
  useEffect(() => {
    if (!isMine || !upload?.failed || reportedUploads.has(upload)) return
    const notice = fileLimitNotice('send', meta.fileName, upload.reason)
    if (!notice) return
    reportedUploads.add(upload)
    notify(notice)
  }, [isMine, upload, meta.fileName])
  const sticker = isStickerImage(message, sent)
  const caption = meta.caption ? <div className="contents" data-message-words><Markdown trust="chat" content={mention?.content ?? meta.caption} message={message} onAccent={isMine && !sticker} mentionMarker={mention?.mentionMarker} /></div> : null
  const cover = useVideoCover(videoSourceShown(meta, messageId, metadata), metadata.data ?? meta.fileMetadata, near)
  if (cover) return <div ref={box} className={FIT_BUBBLE}>
    <VideoAttachment meta={meta} cover={cover} messageId={messageId} isMine={isMine} onOpen={() => { noteDeliveryOpened(message); onOpenFile?.(meta) }} />{caption}</div>
  const fromMetadata = attachmentCardFromMetadata({ meta, messageId, isMine, box, caption, metadata, upload, t })
  if (fromMetadata) return fromMetadata
  const renderable = isRenderableImage(meta.fileName, meta.mimeType)
  const fromLocalPreview = localPreviewCard({ meta, isMine, box, caption, renderable, onOpenFile, t })
  if (fromLocalPreview) return fromLocalPreview
  // App 包:按这条消息装(发布者就是发送者,装的时候由宿主读这条消息)。
  if (isAppBundle(meta) && meta.source.kind !== 'gone' && meta.source.kind !== 'attachment' && meta.source.kind !== 'session-file') return <div ref={box} className={FIT_BUBBLE}><AppBundleCard meta={meta} card={{ source: meta.source, messageId }} isMine={isMine} senderName={senderName} chatId={chatId} />{caption}</div>
  if (meta.source.kind === 'gone') {
    return <div className={FIT_BUBBLE}><FileAttachmentCard file={meta} isMine={isMine} details={t('attachmentView.fileGone')} onOpen={() => undefined} />{caption}</div>
  }
  // One image stays one InlineImage from sending to committed (its folder name may still change, and a photo may go as its
  // smaller copy); another attachment is another one.
  if (renderable) return <div ref={box} className={FIT_BUBBLE}><InlineImage key={`${messageId}:${sentFilePreview(meta.source, messageId, revisionSha(meta.fileMetadata)) ? 'sent' : meta.sizeBytes}`} meta={meta} messageId={messageId} chatId={chatId} isMine={isMine} sticker={sticker} onOpened={() => noteDeliveryOpened(message)} />{caption}</div>
  const readOnly = metadata.data?.status === 'ready' && metadata.data.revision.read_only === true
  return <div ref={box} className={FIT_BUBBLE}><FileAttachmentCard file={meta} isMine={isMine} readOnly={readOnly} onOpen={() => onOpenFile?.(meta)} onDownload={onDownload} downloadLabel={t('chatArea.filePreview.download')} />{caption}</div>
}

/**
 * Its sender's bytes arrived or were refused (pushed, never polled): its row comes again with the file's new state, or
 * this device's own copy became readable. The file is read again.
 */
function useRereadOnArrival(messageId: string, meta: ParsedAttachment) {
  const changed = useAttachmentChange(messageId)
  const sourceKey = sourceKeyOf(meta.source)
  const fileState = meta.fileMetadata?.status === 'ready' ? meta.fileMetadata.revision.sha256 : meta.fileMetadata?.status
  const seenState = useRef(fileState)
  useEffect(() => {
    if (!changed && seenState.current === fileState) return
    seenState.current = fileState
    void attachmentState.refresh(sourceKey)
  }, [changed, fileState, sourceKey])
}

function asItIsNow(meta: ParsedAttachment, read?: FileMetadata): ParsedAttachment {
  const now = read?.status === 'ready' ? read : meta.fileMetadata
  if (meta.source.kind !== 'item' || now?.status !== 'ready') return meta
  const { file_name: fileName, size_bytes: sizeBytes, content_type: mimeType } = now.revision
  return { ...meta, fileName, sizeBytes, mimeType }
}

function isManagedAttachmentFile(meta: ParsedAttachment) {
  return (meta.source.kind === 'item' || meta.source.kind === 'message' || meta.source.kind === 'attachment') && !isRenderableImage(meta.fileName, meta.mimeType)
}

/** What has something to read once on screen: a managed file its metadata, and a video its cover, whatever its source. */
function readsOnceNear(meta: ParsedAttachment) {
  return isManagedAttachmentFile(meta) || classifyDocumentPreview(meta) === 'video'
}

/**
 * A video the app can play is shown by its picture: once its file stands, and on the device sending it from the start. Every
 * other state (someone else still uploading, expired, gone) is the file card's to say. Null: not shown that way.
 */
function videoSourceShown(meta: ParsedAttachment, messageId: string, metadata: { data: FileMetadata | undefined; isError: boolean }) {
  return showsAsVideo(meta, messageId, metadata) ? meta.source : null
}

function showsAsVideo(meta: ParsedAttachment, messageId: string, metadata: { data: FileMetadata | undefined; isError: boolean }) {
  if (meta.source.kind === 'gone' || classifyDocumentPreview(meta) !== 'video') return false
  const sending = () => !!sentFilePreview(meta.source, messageId, revisionSha(meta.fileMetadata))
  // A web address is not read here: only what this device itself holds under a blob: address.
  if (meta.source.kind === 'url') return meta.source.url.startsWith('blob:') && !!sentFileCopy(meta.source)
  const status = metadata.data?.status
  if (status === 'pending' || status === 'failed') return sending()
  return !metadata.isError && (status === undefined || status === 'ready')
}

function uploadCardDetails(status: 'pending' | 'failed', isMine: boolean, upload: AttachmentUploadProgress | undefined, t: TFunction<'messaging'>) {
  return failedReason(upload, t) ?? t(upload?.failed && upload.retry ? 'attachmentView.uploadFailed' : status === 'failed' ? 'attachmentView.senderUploadFailed' : pendingLabel(isMine, upload))
}

interface AttachmentCardContext {
  meta: ParsedAttachment
  isMine: boolean
  box: RefObject<HTMLDivElement | null>
  caption: ReactNode
  t: TFunction<'messaging'>
}

function attachmentCardFromMetadata({
  meta, messageId, isMine, box, caption, metadata, upload, t,
}: AttachmentCardContext & {
  messageId: string
  metadata: { data: FileMetadata | undefined; isError: boolean }
  upload: AttachmentUploadProgress | undefined
}) {
  if (metadata.data?.status === 'pending' || metadata.data?.status === 'failed') return <div ref={box} className={FIT_BUBBLE} data-attachment-pending={metadata.data.status === 'pending' || undefined}>
    <FileAttachmentCard file={meta} isMine={isMine} onOpen={upload?.failed ? upload.retry : undefined}
      details={uploadCardDetails(metadata.data.status, isMine, upload, t)} />{caption}</div>
  if (metadata.data?.status === 'missing') return <div ref={box} className={FIT_BUBBLE} data-attachment-unavailable><FileAttachmentCard file={meta} isMine={isMine} details={t('attachmentView.fileMissing')} />{caption}</div>
  if (metadata.data?.status === 'expired') return <div ref={box} className={FIT_BUBBLE} data-attachment-unavailable><ExpiredAttachmentCard meta={meta} messageId={messageId} isMine={isMine} />{caption}</div>
  if (metadata.data?.status === 'denied') return <div ref={box} className={FIT_BUBBLE} data-attachment-unavailable><FileAttachmentCard file={meta} isMine={isMine} details={t('attachmentView.fileNoAccess')} />{caption}</div>
  if (metadata.data?.status === 'gone' || metadata.isError) return <div ref={box} className={FIT_BUBBLE} data-attachment-unavailable><FileAttachmentCard file={meta} isMine={isMine}
    details={t(metadata.isError ? 'attachmentView.fileUnavailable' : 'attachmentView.fileGone')} />{caption}</div>
  return null
}

function localPreviewCard({
  meta, isMine, box, caption, renderable, onOpenFile, t,
}: AttachmentCardContext & {
  renderable: boolean
  onOpenFile?: (meta: ParsedAttachment) => void
}) {
  // A row not delivered yet reads the file this device sent, while it uploads and if it failed. A preview this run did not
  // make (a row restored after a restart) has no bytes behind it any more.
  if (meta.source.kind === 'url' && meta.source.url.startsWith('blob:')) {
    if (!sentFileCopy(meta.source)) return <div ref={box} className={FIT_BUBBLE} data-attachment-unavailable><FileAttachmentCard file={meta} isMine={isMine} details={t('attachmentView.fileUnavailable')} />{caption}</div>
    if (!renderable) return <div ref={box} className={FIT_BUBBLE}><FileAttachmentCard file={meta} isMine={isMine} onOpen={() => onOpenFile?.(meta)} />{caption}</div>
  }
  return null
}

interface InlineImageProps {
  meta: ParsedAttachment
  messageId: string
  chatId?: string
  isMine: boolean
  sticker: boolean
  /** The person clicked the picture open. */
  onOpened: () => void
}

function InlineImage({ meta: sent, messageId, chatId, isMine, sticker, onOpened }: InlineImageProps) {
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  // Observed in either state: a sending row is drawn from its local preview without ever being pending.
  const box = useRef<HTMLElement>(null)
  const onMount = useContext(SentMessageSurface)
  const near = useNearViewport(box, !onMount) || onMount
  const meta = useImageFileNow(sent, near)
  const view = useAttachmentObjectUrl(meta.source, 'thumb', near, meta.fileMetadata, messageId, sticker)
  const img = useRef<HTMLImageElement>(null)
  const upload = useAttachmentUploadProgress(messageId)
  const holder = view.status === 'failed' ? view.holder : null
  useHolderBack(holder, view.retry)
  const size = originalSize(meta) ?? validSize('link' in view ? view.link : undefined)
  const imageStyle = sticker ? stickerImageBox : inlineImageStyle(size)
  const ready = view.status === 'ready'
  const sourceKey = sourceKeyOf(meta.source)
  const revision = revisionSha(meta.fileMetadata)
  // 查看器:先拿缩略图打开,翻到这一张再取原图(同一份缓存,同一个版本:文件换了内容就换一个读取器);卸载时收回 object URL。
  useEffect(() => {
    if (!ready || !img.current || meta.source.kind === 'url') return
    return registerAttachmentImage(img.current, meta.source, { name: meta.fileName, contentType: meta.mimeType },
      chatId ? { chatId, messageId } : undefined, size)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sourceKey 就是 meta.source 的身份
  }, [ready, sourceKey, revision, meta.fileName, meta.mimeType, chatId, messageId, size?.width, size?.height])

  const picture = (objectUrl: string, arrived: boolean, onClick: (image: HTMLImageElement) => void, children?: ReactNode) =>
    <Button ref={box as RefObject<HTMLButtonElement>} variant="ghost" size="icon" onClick={(e) => onClick(e.currentTarget.querySelector('img') as HTMLImageElement)} style={{ display: 'block', width: 'auto', minHeight: 0, padding: 0, border: 'none', background: arrived && !sticker ? 'var(--muted)' : 'none', cursor: 'zoom-in', position: 'relative', ...imageStyle }}>
      <img
        ref={img}
        data-testid={AUTOMATION_TEST_IDS.messageAttachmentImage} data-image-viewer-src={objectUrl}
        src={objectUrl}
        alt={meta.fileName}
        className={arrived ? 'chat-inline-image chat-inline-image--arrived' : 'chat-inline-image'}
        style={imageStyle ? { position: 'absolute', inset: 0, width: '100%', height: '100%' } : undefined}
        decoding={thumbnailDecoding(view)}
      />
      {children}
    </Button>
  const fallback = unavailableInlineImage({
    meta, messageId, isMine, view, holder, picture, t,
    notifyExpired: () => toast(t('attachmentView.originalExpired'), 'info'),
  })
  if (fallback) return fallback
  if (view.status === 'ready') {
    return picture(view.objectUrl, !!view.arrived, (image) => { onOpened(); openImageFromThumb(image) }, isMine && <AttachmentUploadOverlay messageId={messageId} />)
  }
  if (view.status === 'pending') return <div ref={box as RefObject<HTMLDivElement>} aria-label={meta.fileName} data-attachment-pending
    className="chat-inline-image chat-inline-image--pending chat-inline-image--awaiting" style={imageStyle}><span>{failedReason(upload, t) ?? t(pendingLabel(isMine, upload))}</span></div>
  return <div ref={box as RefObject<HTMLDivElement>} aria-label={meta.fileName} className="chat-inline-image chat-inline-image--pending" style={imageStyle} />
}

function unavailableInlineImage({ meta, messageId, isMine, view, holder, picture, t, notifyExpired }: Pick<InlineImageProps, 'meta' | 'messageId' | 'isMine'> & {
  view: AttachmentView
  holder: Extract<AttachmentView, { status: 'failed' }>['holder']
  picture: (objectUrl: string, arrived: boolean, onClick: (image: HTMLImageElement) => void, children?: ReactNode) => ReactNode
  t: TFunction<'messaging'>
  notifyExpired: () => void
}) {
  if (view.status === 'denied') return <span className="contents" data-attachment-unavailable><FileAttachmentCard file={meta} isMine={isMine} details={t('attachmentView.fileNoAccess')} onOpen={() => undefined} /></span>
  if (view.status === 'gone') return <span className="contents" data-attachment-unavailable><FileAttachmentCard file={meta} isMine={isMine} details={t('attachmentView.fileGone')} onOpen={() => undefined} /></span>
  if (view.status === 'missing') return <FileAttachmentCard file={meta} isMine={isMine} details={t('attachmentView.fileMissing')} />
  // The original's cloud copy expired; its preview did not. Opening it says so.
  if (view.status === 'expired') return <span className="contents" data-attachment-unavailable><ExpiredAttachmentCard meta={meta} messageId={messageId} isMine={isMine}>
    {view.objectUrl && picture(view.objectUrl, false, notifyExpired)}</ExpiredAttachmentCard></span>
  if (view.status === 'unsent') return <FileAttachmentCard file={meta} isMine={isMine} details={t('attachmentView.senderUploadFailed')} />
  if (view.status === 'failed') {
    return (
      <FileAttachmentCard
        file={meta}
        isMine={isMine}
        details={holder ? holderText(holder) : view.why ?? t('attachmentView.imageUnavailable')}
      />
    )
  }
  return null
}


/** Bytes still to come: the sender reads "uploading" only while this device is uploading them, else that they are not up yet. */
const pendingLabel = (isMine: boolean, upload: AttachmentUploadProgress | undefined) =>
  !isMine ? 'attachmentView.senderUploading' : upload && !upload.failed ? 'attachmentView.uploading' : 'attachmentView.notUploaded'
