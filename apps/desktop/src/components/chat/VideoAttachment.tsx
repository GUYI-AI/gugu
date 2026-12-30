import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import { Play } from '@/lib/icons'
import { useAttachmentUploadProgress } from '../../lib/attachmentUploadProgress'
import { Button } from '../ui/Button'
import { AttachmentUploadOverlay } from './AttachmentUploadOverlay'
import { originalSize } from './originalSize'
import { inlineImageStyle } from './inlineImageBox'

/** A video in a message: its frame with a play mark, at the video's own shape; a tap opens the player. */
export function VideoAttachment({ meta, cover, messageId, isMine, onOpen }: {
  meta: ParsedAttachment; cover: { blob: Blob | undefined }; messageId: string; isMine: boolean; onOpen: () => void
}) {
  const { t } = useTranslation('messaging')
  const upload = useAttachmentUploadProgress(messageId)
  const { blob } = cover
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
