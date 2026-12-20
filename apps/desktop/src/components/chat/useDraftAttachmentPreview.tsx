import { useEffect, useState } from 'react'
import { isRenderableImage } from '@gugu/core/shared/imageMime.mjs'
import type { ComposerAttachment } from '@gugu/session-ui/react/components'
import { workingCopyImageItem } from '@/lib/attachmentBytes'
import { openComposerImage, openImageViewer } from '@/lib/imageViewer'
import { Sheet } from '../ui/Sheet'
import { MessageFilePreview, type HostedPreviewFile } from './MessageFilePreview'
import { carryRecentPhoto } from './recentPhotoOfFile'
import type { DraftPhoto } from '@/store/chatContext'

export type DraftAttachmentReplace = (id: string, file: File, caption: string, original: File) => void | Promise<void>

/**
 * A picked file opens from the draft's own bytes, regardless of its upload state. An image edited there comes back
 * through `replace`, still the recent photo its original was. A photo (`photoOf`) is set to go as the original there.
 */
export function useDraftAttachmentPreview(
  scope: string | null | undefined, visible: boolean, fileOf: (id: string) => File | undefined,
  replace?: DraftAttachmentReplace, photoOf?: (id: string) => DraftPhoto | undefined, chooseOriginal?: (id: string, original: boolean) => void,
) {
  const [preview, setPreview] = useState<{ scope: typeof scope; file: HostedPreviewFile } | null>(null)
  const current = visible && preview?.scope === scope ? preview : null
  useEffect(() => { if (preview && !current) setPreview(null) }, [preview, current])

  function open(attachment: ComposerAttachment, cell?: HTMLElement) {
    const photo = photoOf?.(attachment.id)
    // An original this page cannot draw (HEIC) is shown by its copy, whichever of the two is sent.
    const own = fileOf(attachment.id), file = photo?.compressed && own && !isRenderableImage(own.name, own.type) ? photo.compressed : own
    const original = photo && chooseOriginal && { chosen: photo.asOriginal, choose(chosen: boolean) { this.chosen = chosen; chooseOriginal(attachment.id, chosen) } }
    // An edit is made of the picture shown and is the photo from then on, whichever way it goes.
    const edit = file && replace ? (edited: File, caption: string) => { carryRecentPhoto(file, edited); return replace(attachment.id, edited, caption, file) } : undefined
    if (openComposerImage(attachment, cell, edit, original)) return
    if (!file) return
    const read = async () => file
    if (isRenderableImage(file.name, file.type)) {
      openImageViewer([{ ...workingCopyImageItem(file.name, read), ...(edit ? { replace: edit } : {}), ...(original ? { original } : {}) }])
      return
    }
    setPreview({ scope, file: {
      kind: attachment.kind,
      fileName: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      source: { kind: 'hosted', key: attachment.id, read },
    } })
  }

  const close = () => setPreview(null)
  return {
    open,
    panel: current && <Sheet fullScreenMobile ariaLabel={current.file.fileName} onClose={close} testId="draft-attachment-preview">
      <MessageFilePreview mobile readOnly file={current.file} onClose={close} />
    </Sheet>,
  }
}
