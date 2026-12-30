import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { revisionSha, type FileMetadata } from '@gugu/core/shared/fileResolver'
import type { AttachmentSource, ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import { Play } from '@/lib/icons'
import { sourceKeyOf, videoPosterBytes } from '../../lib/attachmentBytes'
import { replica, useReplica, valueOf } from '../../lib/replica'
import { THUMB_GC_MS } from '../../lib/sentFileCopies'
import { useAttachmentUploadProgress } from '../../lib/attachmentUploadProgress'
import { Button } from '../ui/Button'
import { AttachmentUploadOverlay } from './AttachmentUploadOverlay'
import { originalSize } from './originalSize'
import { inlineImageStyle } from './inlineImageBox'

const poster = replica({
  name: 'attachment-video-poster',
  scope: 'account',
  // A picture this device can draw from its own bytes is drawn whatever the network.
  networkMode: 'always',
  fresh: Infinity,
  keep: THUMB_GC_MS,
  read: (_account, _source: string, _state: string | null, source: AttachmentSource, metadata: FileMetadata | null) =>
    videoPosterBytes(source, metadata ?? undefined),
})

/** A video in a message: its frame with a play mark, at the video's own shape; a tap opens the player. */
export function VideoAttachment({ meta, metadata, messageId, isMine, near, onOpen }: {
  meta: ParsedAttachment; metadata: FileMetadata | undefined; messageId: string; isMine: boolean; near: boolean; onOpen: () => void
}) {
  const { t } = useTranslation('messaging')
  const upload = useAttachmentUploadProgress(messageId)
  const blob = valueOf(useReplica(poster, near ? [sourceKeyOf(meta.source), revisionSha(metadata) ?? metadata?.status ?? null, meta.source, metadata ?? null] : null))
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    if (!blob) return
    const held = URL.createObjectURL(blob)
    setUrl(held)
    return () => URL.revokeObjectURL(held)
  }, [blob])
  return <Button variant="ghost" size="icon" className="chat-video" style={inlineImageStyle(originalSize(meta))} aria-label={`${t('attachmentView.playVideo')} ${meta.fileName}`}
    data-testid="message-attachment-video" onClick={onOpen}>
    {url && <img src={url} alt="" />}
    {!upload && <span className="chat-video__play" aria-hidden><Play /></span>}
    {isMine && <AttachmentUploadOverlay messageId={messageId} />}
  </Button>
}
