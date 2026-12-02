import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { GroupFileLink } from '@gugu/core/shared/ui/guguLink'
import type { ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import { isRenderableImage } from '@gugu/core/shared/imageMime.mjs'
import { useReplica } from '../../lib/replica'
import { chatFileMetadata } from '../../lib/fileMetadataReplica'
import { openAttachmentImage, useAttachmentObjectUrl } from '../../lib/attachmentBytes'
import { openImageViewer } from '../../lib/imageViewer'
import { rememberPictureSize } from '../../lib/files/pictureSizes'
import { webImageBlob } from '../../lib/files/webImage'
import { useNearViewport } from '../chat/useNearViewport'
import { FileAttachmentCard } from '../chat/FileAttachmentCard'
import { filePictureKey, pictureBox, webPictureKey } from './pictureBox'
import './markdownPicture.css'

/**
 * A picture written in someone's words (`![…](…)`, chat trust): a group's file, read with the reader's own access, or a
 * web address, fetched for the reader without their cookies (webImage.ts). Drawn as an attached picture is (the same
 * 280 px bound), and its box never changes once drawn: the size this device decoded it at before (pictureSizes.ts; a
 * group file's record size is remembered too), else the attachment's waiting box, the picture fitted inside it. A
 * picture that cannot be read is the attachment's unavailable card, in the same box.
 */
type Shown = { status: 'waiting' } | { status: 'ready'; url: string } | { status: 'failed' }

function Frame({ sizeKey, shown, name, onOpen }: { sizeKey: string; shown: Shown; name: string; onOpen: (picture: HTMLImageElement) => void }) {
  const { t } = useTranslation('messaging')
  const [box] = useState(() => pictureBox(sizeKey))
  let inside: ReactNode = null
  if (shown.status === 'ready') {
    inside = (
      <img
        src={shown.url}
        alt={name}
        draggable={false}
        onLoad={(event) => rememberPictureSize(sizeKey, { width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
        onClick={(event) => onOpen(event.currentTarget)}
      />
    )
  } else if (shown.status === 'failed') {
    const card: ParsedAttachment = { kind: 'file', fileName: name, mimeType: 'image/*', sizeBytes: 0, source: { kind: 'gone' } }
    inside = <FileAttachmentCard file={card} details={t('attachmentView.imageUnavailable')} />
  }
  return <span className={box ? 'gg-md-picture' : 'gg-md-picture gg-md-picture--waiting'} data-picture={shown.status} style={box}>{inside}</span>
}

export function FilePicture({ link, alt, message }: { link: GroupFileLink; alt: string; message?: MessageItem }) {
  const here = useRef<HTMLSpanElement>(null)
  const near = useNearViewport(here)
  const reading = useReplica(chatFileMetadata, [link.itemId, link.version ?? null])
  const file = reading.state === 'value' ? reading.value : null
  const revision = file?.status === 'ready' ? file.revision : null
  const version = link.version ?? revision?.version
  const picture = !revision || isRenderableImage(revision.file_name, revision.content_type)
  const source = { kind: 'item' as const, itemId: link.itemId, version: version ?? 0 }
  const view = useAttachmentObjectUrl(source, 'thumb', near && version !== undefined && picture, file ?? undefined)
  const key = filePictureKey(link)
  // The record's size is the picture's: the next mount lays it out from the first frame.
  useEffect(() => { if (revision?.width && revision.height) rememberPictureSize(key, { width: revision.width, height: revision.height }) }, [key, revision?.width, revision?.height])
  const failed = reading.state === 'error' || (file !== null && file.status !== 'ready') || !picture
    || view.status === 'failed' || view.status === 'gone' || view.status === 'missing' || view.status === 'unsent'
  // An original whose cloud copy expired still has its preview: that is what is drawn.
  const shown: Shown = failed ? { status: 'failed' } : view.status === 'ready' ? { status: 'ready', url: view.objectUrl }
    : view.status === 'expired' ? view.objectUrl ? { status: 'ready', url: view.objectUrl } : { status: 'failed' } : { status: 'waiting' }
  const name = revision?.file_name ?? alt
  return (
    <span ref={here} className="gg-md-picture-slot">
      <Frame sizeKey={key} shown={shown} name={name}
        onOpen={(image) => openAttachmentImage(source, name, message ? { chatId: message.chat_id, messageId: message.id } : undefined, { picture: image })} />
    </span>
  )
}

export function WebPicture({ url, alt }: { url: string; alt: string }) {
  const here = useRef<HTMLSpanElement>(null)
  const near = useNearViewport(here)
  const [shown, setShown] = useState<Shown>({ status: 'waiting' })
  useEffect(() => {
    if (!near) return
    let live = true
    let objectUrl: string | null = null
    webImageBlob(url).then((blob) => {
      if (!live) return
      objectUrl = URL.createObjectURL(blob)
      setShown({ status: 'ready', url: objectUrl })
    }, () => { if (live) setShown({ status: 'failed' }) })
    return () => {
      live = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [near, url])
  const name = alt || new URL(url).hostname
  return (
    <span ref={here} className="gg-md-picture-slot">
      <Frame sizeKey={webPictureKey(url)} shown={shown} name={name}
        onOpen={(image) => openImageViewer([{ url: image.currentSrc || image.src, alt: name, file: { name }, thumb: image }])} />
    </span>
  )
}
