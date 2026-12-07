import { useContext, useEffect, useMemo, useRef, type CSSProperties, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { parseAttachmentContent, type ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import { isRenderableImage } from '@gugu/core/shared/imageMime.mjs'
import { AUTOMATION_TEST_IDS } from '../../lib/automationDom'
import { revisionSha } from '@gugu/core/shared/fileResolver'
import { registerAttachmentImage, sourceKeyOf, useAttachmentObjectUrl } from '../../lib/attachmentBytes'
import { openImageFromThumb } from '../../lib/imageViewer'
import { sentFileCopy } from '../../lib/sentFileCopies'
import { Markdown } from '../markdown/Markdown'
import { layoutAlbum, type AlbumLayout } from './albumLayout'
import { sendLayoutOf, sendStillArriving } from './messageAlbum'
import type { SendGroupLayout } from '@gugu/core/shared/sendGroupLayout'
import { fileRowStyle } from '@gugu/session-shared/file-row'
import '@gugu/session-shared/file-row.css'
import { Button } from '../ui/Button'
import { MediaAttachmentBubble } from './MediaAttachmentBubble'
import { useImageFileNow } from './useImageFileNow'
import { originalSize } from './originalSize'
import { AttachmentUploadOverlay } from './AttachmentUploadOverlay'
import { useNearViewport } from './useNearViewport'
import { SentMessageSurface } from './sentMessageSurface'

// #2581 One send drawn as one message, after Telegram's albums: the images tiled together, the other files under them,
// the text last. Each file is still its own row: a file that did not go up is marked on its own tile or card.

/** Tiles are laid out on this width and drawn in proportion, so the album narrows with its column like one image does. */
const ALBUM_WIDTH = 280
const percent = (value: number, of: number) => `${(value / of) * 100}%`
/** The album keeps the proportions of its layout. */
function albumBox(layout: AlbumLayout): CSSProperties {
  return { aspectRatio: `${layout.width} / ${layout.height}` }
}
/** A tile sits where the layout put it, in proportion to the album. */
function tileBox(tile: AlbumLayout['tiles'][number], layout: AlbumLayout): CSSProperties {
  return { left: percent(tile.x, layout.width), top: percent(tile.y, layout.height), width: percent(tile.width, layout.width), height: percent(tile.height, layout.height) }
}

type Part = { member: MessageItem; meta: ParsedAttachment }

export function MessageAlbumBubble({ members, isMine, chatId, senderName, onOpenFile }: {
  members: readonly MessageItem[]
  isMine: boolean
  chatId: string
  senderName?: string
  onOpenFile?: (meta: ParsedAttachment, message: MessageItem) => void
}) {
  const parts = useMemo(() => members.flatMap((member): Part[] => {
    const meta = parseAttachmentContent(member.content, member)
    return meta ? [{ member, meta }] : []
  }), [members])
  const layout = sendLayoutOf(members)
  if (layout) return <DeclaredAlbum layout={layout} parts={parts} isMine={isMine} chatId={chatId} senderName={senderName} onOpenFile={onOpenFile} />
  // An image is tiled while its bytes can still be drawn; one this device sent but no longer holds is a card like a file.
  const tiled = parts.filter(({ meta }) => isRenderableImage(meta.fileName, meta.mimeType) && meta.source.kind !== 'gone'
    && !(meta.source.kind === 'url' && meta.source.url.startsWith('blob:') && !sentFileCopy(meta.source)))
  const listed = parts.filter(part => !tiled.includes(part))
  const captioned = parts.findLast(({ meta }) => meta.caption)
  return <div className="flex max-w-full flex-col items-start gap-1" data-message-album={members.length}>
    {tiled.length > 0 && <AlbumTiles parts={tiled} chatId={chatId} ratios={[...imageRatios(tiled),
      ...Array<number>(sendStillArriving(members) && !listed.length ? members[0]!.send_group_size! - members.length : 0).fill(imageRatios(tiled).at(-1) ?? 1)]} />}
    {listed.map(part => <ListedFile key={part.member.id} part={part} isMine={isMine} chatId={chatId} senderName={senderName} onOpenFile={onOpenFile} />)}
    {captioned && <Markdown trust="chat" content={captioned.meta.caption!} message={captioned.member} onAccent={isMine} />}
  </div>
}

/**
 * gugu#4903 A send whose sender declared its album: every place is drawn from the first row on — the pictures' tiles
 * by their declared sizes, the files' rows (a file row's box is fixed) — and each file fills its place as it arrives.
 * The rows arrive in send order, so the n-th picture (file) here is the n-th picture (file) the layout declares.
 */
function DeclaredAlbum({ layout, parts, isMine, chatId, senderName, onOpenFile }: {
  layout: SendGroupLayout
  parts: Part[]
  isMine: boolean
  chatId: string
  senderName?: string
  onOpenFile?: (meta: ParsedAttachment, message: MessageItem) => void
}) {
  const pictures = parts.filter(({ meta }) => isRenderableImage(meta.fileName, meta.mimeType))
  const files = parts.filter(part => !pictures.includes(part))
  const declaredPictures = layout.filter(entry => entry.kind === 'image')
  const ratios = declaredPictures.map(entry => 'width' in entry && entry.width && entry.height ? entry.width / entry.height : 1)
  const awaitedFiles = Math.max(0, layout.length - declaredPictures.length - files.length)
  const captioned = parts.findLast(({ meta }) => meta.caption)
  return <div className="flex max-w-full flex-col items-start gap-1" data-message-album={parts.length} data-send-layout={layout.length}>
    {ratios.length > 0 && <AlbumTiles parts={pictures} chatId={chatId} ratios={[...ratios, ...Array<number>(Math.max(0, pictures.length - ratios.length)).fill(1)]} />}
    {files.map(part => <ListedFile key={part.member.id} part={part} isMine={isMine} chatId={chatId} senderName={senderName} onOpenFile={onOpenFile} />)}
    {Array.from({ length: awaitedFiles }, (_, index) => <div key={`awaited-file-${index}`} data-attachment-pending className="gg-file-rows gg-hfile max-w-full"
      data-mine={isMine || undefined} style={fileRowStyle() as CSSProperties}><div className="gg-file-row chat-inline-image--awaiting" data-kind="file" /></div>)}
    {captioned && <Markdown trust="chat" content={captioned.meta.caption!} message={captioned.member} onAccent={isMine} />}
  </div>
}

/** A file of a send drawn as its card under the pictures; one that did not go up is marked on it. */
function ListedFile({ part: { member, meta }, isMine, chatId, senderName, onOpenFile }: {
  part: Part
  isMine: boolean
  chatId: string
  senderName?: string
  onOpenFile?: (meta: ParsedAttachment, message: MessageItem) => void
}) {
  return <div className="relative max-w-full" data-album-failed={member.local_send_state === 'failed' || undefined}>
    <MediaAttachmentBubble meta={{ ...meta, caption: undefined }} message={member} isMine={isMine} chatId={chatId} senderName={senderName}
      onOpenFile={onOpenFile ? (file) => onOpenFile(file, member) : undefined} />
    {member.local_send_state === 'failed' && <span className="absolute right-1.5 top-1.5"><FailedMark /></span>}
  </div>
}

/** Each picture's width/height as its message knows it (1 when it does not). */
function imageRatios(parts: readonly Part[]): number[] {
  return parts.map(({ meta }) => {
    const size = originalSize(meta)
    return size ? size.width / size.height : 1
  })
}

/** One tile per ratio; the pictures fill the first ones, a tile past them is a picture still coming. */
function AlbumTiles({ parts, chatId, ratios }: { parts: Part[]; chatId: string; ratios: number[] }) {
  const key = ratios.join(',')
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` is the ratios' identity
  const layout = useMemo(() => layoutAlbum(ratios, ALBUM_WIDTH), [key])
  return <div className="relative w-[min(280px,calc(100cqw_-_var(--gg-msg-actions-w,0px)_-_24px))] max-w-full" style={albumBox(layout)} data-testid="message-album-tiles">
    {parts.map((part, index) => <AlbumTile key={part.member.id} part={part} chatId={chatId} style={tileBox(layout.tiles[index]!, layout)} />)}
    {layout.tiles.slice(parts.length).map((tile, index) => <div key={`awaited-${index}`} data-attachment-pending className="chat-inline-image--awaiting absolute bg-[var(--muted)]" style={tileBox(tile, layout)} />)}
  </div>
}

function AlbumTile({ part: { member, meta: sent }, chatId, style }: { part: Part; chatId: string; style: CSSProperties }) {
  const { t } = useTranslation('messaging')
  const box = useRef<HTMLElement>(null)
  // A sending row draws from its local preview at once; others are fetched once they come near the screen.
  const onMount = useContext(SentMessageSurface)
  const near = useNearViewport(box, !onMount) || onMount
  const meta = useImageFileNow(sent, near)
  const view = useAttachmentObjectUrl(meta.source, 'thumb', near, meta.fileMetadata, member.id)
  const img = useRef<HTMLImageElement>(null)
  const ready = view.status === 'ready'
  const sourceKey = sourceKeyOf(meta.source)
  const revision = revisionSha(meta.fileMetadata)
  const size = originalSize(meta)
  // The viewer opens on the thumbnail and swaps in the original when it reaches this image (same as one image).
  useEffect(() => {
    if (!ready || !img.current || meta.source.kind === 'url') return
    return registerAttachmentImage(img.current, meta.source, { name: meta.fileName, contentType: meta.mimeType },
      { chatId, messageId: member.id }, size)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sourceKey 就是 meta.source 的身份
  }, [ready, sourceKey, revision, meta.fileName, meta.mimeType, chatId, member.id, size?.width, size?.height])
  const failed = member.local_send_state === 'failed'
  return <div ref={box as RefObject<HTMLDivElement>} data-album-failed={failed || undefined} className="absolute overflow-hidden bg-[var(--muted)]" style={style}>
    <Button variant="ghost" size="icon" aria-label={meta.fileName} disabled={!ready} onClick={() => img.current && openImageFromThumb(img.current)}
      className={`relative block size-full min-h-0 rounded-none border-0 p-0 max-[719px]:min-h-0 max-[719px]:w-full ${ready ? 'cursor-zoom-in' : 'cursor-default'}${ready && view.arrived ? ' bg-[var(--muted)]' : ''}`}>
      {ready && <img ref={img} src={view.objectUrl} data-image-viewer-src={view.objectUrl} alt={meta.fileName}
        data-testid={AUTOMATION_TEST_IDS.messageAttachmentImage} draggable={false}
        decoding={view.link ? 'async' : 'sync'} className={`block size-full object-cover${view.arrived ? ' chat-inline-image--arrived' : ''}`} />}
      {view.status === 'pending' && <span data-attachment-pending className="chat-inline-image--awaiting absolute inset-0" title={t('attachmentView.senderUploading')} />}
      {view.status === 'unsent' && <span className="absolute inset-0 grid place-items-center text-center text-[length:var(--font-caption)] text-[var(--text-secondary)]">{t('attachmentView.senderUploadFailed')}</span>}
      {failed && <span className="absolute inset-0 grid place-items-center bg-[var(--bg-overlay-strong)]"><FailedMark /></span>}
      {member.is_mine && <AttachmentUploadOverlay messageId={member.id} />}
    </Button>
  </div>
}

/** The failed-send glyph of FailedSendStatus, filled, on top of the file that did not go up. */
function FailedMark() {
  return <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="11" fill="var(--danger)" />
    <path d="M12 6.5v6.5" stroke="var(--card)" strokeWidth="2.2" strokeLinecap="round" />
    <circle cx="12" cy="17" r="1.3" fill="var(--card)" />
  </svg>
}
