import { useContext, useEffect, useMemo, useRef, type CSSProperties, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { parseAttachmentContent, type ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import { isRenderableImage } from '@gugu/core/shared/imageMime.mjs'
import { AUTOMATION_TEST_IDS } from '../../lib/automationDom'
import { revisionSha } from '@gugu/core/shared/fileResolver'
import { registerAttachmentImage, sourceKeyOf, thumbnailDecoding, useAttachmentObjectUrl } from '../../lib/attachmentBytes'
import { openImageFromThumb } from '../../lib/imageViewer'
import { noteDeliveryOpened } from '../../lib/asks'
import { sentFileCopy } from '../../lib/sentFileCopies'
import { Markdown } from '../markdown/Markdown'
import type { MentionRender } from './useMentionRender'
import { layoutAlbum, type AlbumLayout } from './albumLayout'
import { sendStillArriving } from './messageAlbum'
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

export function MessageAlbumBubble({ members, isMine, chatId, senderName, onOpenFile, mention }: {
  members: readonly MessageItem[]
  /** The send's caption's mention render (useMentionRender over the caption): its @ are drawn as a text's. */
  mention?: Pick<MentionRender, 'content' | 'mentionMarker'>
  isMine: boolean
  chatId: string
  senderName?: string
  onOpenFile?: (meta: ParsedAttachment, message: MessageItem) => void
}) {
  const parts = useMemo(() => members.flatMap((member): Part[] => {
    const meta = parseAttachmentContent(member.content, member)
    return meta ? [{ member, meta }] : []
  }), [members])
  // An image is tiled while its bytes can still be drawn; one this device sent but no longer holds is a card like a file.
  const tiled = parts.filter(({ meta }) => isRenderableImage(meta.fileName, meta.mimeType) && meta.source.kind !== 'gone'
    && !(meta.source.kind === 'url' && meta.source.url.startsWith('blob:') && !sentFileCopy(meta.source)))
  const listed = parts.filter(part => !tiled.includes(part))
  const captioned = parts.findLast(({ meta }) => meta.caption)
  return <div className="flex max-w-full flex-col items-start gap-1" data-message-album={members.length}>
    {tiled.length > 0 && <AlbumTiles parts={tiled} chatId={chatId} awaited={sendStillArriving(members) && !listed.length ? members[0]!.send_group_size! - members.length : 0} />}
    {listed.map(({ member, meta }) => <div key={member.id} data-message-file={member.id} className="relative max-w-full" data-album-failed={member.local_send_state === 'failed' || undefined}>
      <MediaAttachmentBubble meta={{ ...meta, caption: undefined }} message={member} isMine={isMine} chatId={chatId} senderName={senderName}
        onOpenFile={onOpenFile ? (file) => onOpenFile(file, member) : undefined} />
      {member.local_send_state === 'failed' && <span className="absolute right-1.5 top-1.5"><FailedMark /></span>}
    </div>)}
    {captioned && <Markdown trust="chat" content={mention?.content ?? captioned.meta.caption!} message={captioned.member} onAccent={isMine} mentionMarker={mention?.mentionMarker} />}
  </div>
}

/** `awaited` images of this send have not arrived yet: their places are kept, shaped like the last one that did. */
function AlbumTiles({ parts, chatId, awaited }: { parts: Part[]; chatId: string; awaited: number }) {
  const layout = useMemo(() => {
    const ratios = parts.map(({ meta }) => {
      const size = originalSize(meta)
      return size ? size.width / size.height : 1
    })
    return layoutAlbum([...ratios, ...Array<number>(awaited).fill(ratios.at(-1) ?? 1)], ALBUM_WIDTH)
  }, [parts, awaited])
  return <div className="relative w-[min(280px,calc(100cqw_-_var(--gg-msg-actions-w,0px)_-_var(--gg-bubble-inset,24px)))] max-w-full" style={albumBox(layout)} data-testid="message-album-tiles">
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
  return <div ref={box as RefObject<HTMLDivElement>} data-message-file={member.id} data-album-failed={failed || undefined} className="absolute overflow-hidden bg-[var(--muted)]" style={style}>
    <Button variant="ghost" size="icon" aria-label={meta.fileName} disabled={!ready} onClick={() => { if (img.current) { noteDeliveryOpened(member); openImageFromThumb(img.current) } }}
      // No transition: a disabled button is dimmed, and a picture drawn with the tile would fade up out of that.
      className={`!transition-none relative block size-full min-h-0 rounded-none border-0 p-0 max-[719px]:min-h-0 max-[719px]:w-full ${ready ? 'cursor-zoom-in' : 'cursor-default'}${ready && view.arrived ? ' bg-[var(--muted)]' : ''}`}>
      {ready && <img ref={img} src={view.objectUrl} data-image-viewer-src={view.objectUrl} alt={meta.fileName}
        data-testid={AUTOMATION_TEST_IDS.messageAttachmentImage} draggable={false}
        decoding={thumbnailDecoding(view)} className={`block size-full object-cover${view.arrived ? ' chat-inline-image--arrived' : ''}`} />}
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
