import { useTranslation } from 'react-i18next'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { parseAttachmentContent, type AttachmentSource } from '@gugu/core/shared/ui/attachmentModels'
import { isRenderableImage } from '@gugu/core/shared/imageMime.mjs'
import { attachmentBytes } from '@/lib/attachmentBytes'
import { notifyCopied } from '@/lib/copyFeedback'
import { canWriteImageToClipboard, writeImageBlobToClipboard } from '@/lib/imageClipboard'
import { sentFileCopy } from '@/lib/sentFileCopies'
import { safeFailureLine } from '@/session/renderer/features/sessions/gugu-reason'
import { useToast } from '../toastContext'
import type { MessageMenuAbout } from './messageActionItems'
import { downloadSendFiles } from './messageAlbumDownload'

async function originalImage(source: AttachmentSource): Promise<Blob> {
  if (source.kind === 'url') {
    const local = sentFileCopy(source)
    if (local) return local
    throw new Error('unsent')
  }
  const bytes = await attachmentBytes(source, 'full')
  if (bytes.status !== 'ready') throw new Error(bytes.status)
  return bytes.blob
}

/** Copying a picture and reporting a failed copy or download, for `messageFileActions`. */
export function useMessageFileHandlers() {
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  const report = (title: string, error: unknown) => toast(title, 'error', safeFailureLine(String((error as Error)?.message ?? error)))
  const copyImage = async (read: () => Promise<Blob>) => {
    if (!canWriteImageToClipboard()) { toast(t('shell.imagePreview.copyUnsupported', { ns: 'main' }), 'error'); return }
    try {
      await writeImageBlobToClipboard(await read())
      notifyCopied(t('message.copied'))
    } catch (error) {
      report(t('shell.imagePreview.copyFailed', { ns: 'main' }), error)
    }
  }
  return {
    failed: (error: unknown) => { report(t('chatArea.downloadFailed'), error) },
    copy: (read: () => Promise<Blob>) => { void copyImage(read) },
  }
}

export function messageFileActions(rows: readonly MessageItem[], { file, hasWords, mobile, streaming, failed, close, copy }: {
  /** The file the menu is about (`messageMenuTarget`), by its row's id. */
  file: string; hasWords: boolean; mobile: boolean; streaming: boolean;
  failed: (error: unknown) => void; close: () => void; copy: (read: () => Promise<Blob>) => void;
}) {
  // @@@message-menu-file - Download, Copy and Save as sticker belong to a file: only a press on one picture or file offers
  // them, for that one, the same in a chat and a task (its click opens it). A press anywhere else, and the toolbar's menu, is the message's.
  const first = rows.find(row => row.id === file)
  const media = first ? parseAttachmentContent(first.content, first) : null
  if (!first || !media) return {}
  const image = isRenderableImage(media.fileName, media.mimeType)
  // On phones, only an image with no words needs the extra message actions.
  const about: MessageMenuAbout = image ? mobile && !hasWords ? 'image-only' : 'image' : mobile ? 'message' : 'file'
  return {
    about,
    copyAttachment: image && media.source.kind !== 'gone' ? () => copy(() => originalImage(media.source)) : undefined,
    stickerSource: { message: first, media, streaming },
    onDownload: media.source.kind === 'gone' ? undefined : () => { void downloadSendFiles([first]).catch(failed); close() },
  }
}
