import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { GroupFileLink } from '@gugu/core/shared/ui/guguLink'
import type { ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import { isDownloadConnectionError } from '@gugu/core/cloud/fileDownloadRetry'
import { isRenderableImage } from '@gugu/core/shared/imageMime.mjs'
import { useReplica, type Reading } from '../../lib/replica'
import { chatFileMetadata } from '../../lib/fileMetadataReplica'
import { openAttachmentImage, useAttachmentObjectUrl, type AttachmentView } from '../../lib/attachmentBytes'
import type { FileMetadata } from '@gugu/core/shared/fileResolver'
import { openImageViewer } from '../../lib/imageViewer'
import { noteDeliveryOpened } from '../../lib/asks'
import { rememberPictureSize } from '../../lib/files/pictureSizes'
import { webPicture } from '../../lib/files/webImage'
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
type Shown = { status: 'waiting' } | { status: 'ready'; url: string } | { status: 'failed'; why?: string }

function Frame({ sizeKey, shown, name, onOpen }: { sizeKey: string; shown: Shown; name: string; onOpen: (picture: HTMLImageElement) => void }) {
  const { t } = useTranslation('messaging')
  const [box] = useState(() => pictureBox(sizeKey))
  const image = useRef<HTMLImageElement>(null)
  let inside: ReactNode = null
  if (shown.status === 'ready') {
    inside = (
      <ButtonPrimitive type="button" className="gg-md-picture-open" onClick={() => { if (image.current) onOpen(image.current) }}>
        <img
          ref={image}
          src={shown.url}
          alt={name}
          draggable={false}
          onLoad={(event) => rememberPictureSize(sizeKey, { width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
        />
      </ButtonPrimitive>
    )
  } else if (shown.status === 'failed') {
    const card: ParsedAttachment = { kind: 'file', fileName: name, mimeType: 'image/*', sizeBytes: 0, source: { kind: 'gone' } }
    inside = <FileAttachmentCard file={card} details={shown.why ?? t('attachmentView.imageUnavailable')} />
  }
  return <span className={box ? 'gg-md-picture' : 'gg-md-picture gg-md-picture--waiting'} data-picture={shown.status} style={box}>{inside}</span>
}

/** What a group file's picture shows: the failure of its record or its bytes, its picture, or nothing yet. */
function fileShown(reading: Reading<FileMetadata>, file: FileMetadata | null, picture: boolean, view: AttachmentView): Shown {
  if (reading.state === 'error' || (file !== null && file.status !== 'ready') || !picture) return { status: 'failed' }
  if (view.status === 'ready') return { status: 'ready', url: view.objectUrl }
  // An original whose cloud copy expired still has its preview: that is what is drawn.
  if (view.status === 'expired') return view.objectUrl ? { status: 'ready', url: view.objectUrl } : { status: 'failed' }
  if (view.status === 'failed') return { status: 'failed', ...(view.why ? { why: view.why } : {}) }
  return view.status === 'gone' || view.status === 'denied' || view.status === 'missing' || view.status === 'unsent' ? { status: 'failed' } : { status: 'waiting' }
}

export function FilePicture({ link, alt, message }: { link: GroupFileLink; alt: string; message?: MessageItem }) {
  const here = useRef<HTMLSpanElement>(null)
  const near = useNearViewport(here)
  const reading = useReplica(chatFileMetadata, [link.itemId])
  const file = reading.state === 'value' ? reading.value : null
  const revision = file?.status === 'ready' ? file.revision : null
  const picture = !revision || isRenderableImage(revision.file_name, revision.content_type)
  const source = { kind: 'item' as const, itemId: link.itemId }
  const view = useAttachmentObjectUrl(source, 'thumb', near && revision !== null && picture, file ?? undefined)
  const key = filePictureKey(link)
  // The record's size is the picture's: the next mount lays it out from the first frame.
  useEffect(() => { if (revision?.width && revision.height) rememberPictureSize(key, { width: revision.width, height: revision.height }) }, [key, revision?.width, revision?.height])
  const shown = fileShown(reading, file, picture, view)
  const name = revision?.file_name ?? alt
  return (
    <span ref={here} className="gg-md-picture-slot">
      <Frame sizeKey={key} shown={shown} name={name}
        onOpen={(image) => { noteDeliveryOpened(message); openAttachmentImage(source, name, message ? { chatId: message.chat_id, messageId: message.id } : undefined, { picture: image }) }} />
    </span>
  )
}

export function WebPicture({ url, alt }: { url: string; alt: string }) {
  const here = useRef<HTMLSpanElement>(null)
  // Only a connection failure needs another viewport entry. A decoded picture and a definite refusal stay put.
  const last = webPicture.peek(url)
  const near = useNearViewport(here, true, undefined, last.state === 'error' && isDownloadConnectionError(last.error))
  const reading = useReplica(webPicture, [url], { read: near })
  const blob = reading.state === 'value' ? reading.value : null
  // The page's own handle on bytes already read (no read here): made for this blob, let go with it.
  const objectUrl = useMemo(() => (blob ? URL.createObjectURL(blob) : null), [blob])
  useEffect(() => () => { if (objectUrl) URL.revokeObjectURL(objectUrl) }, [objectUrl])
  const shown: Shown = objectUrl ? { status: 'ready', url: objectUrl } : reading.state === 'error' ? { status: 'failed' } : { status: 'waiting' }
  const name = alt || new URL(url).hostname
  return (
    <span ref={here} className="gg-md-picture-slot">
      <Frame sizeKey={webPictureKey(url)} shown={shown} name={name}
        onOpen={(image) => openImageViewer([{ url: image.currentSrc || image.src, alt: name, file: { name }, thumb: image }])} />
    </span>
  )
}
