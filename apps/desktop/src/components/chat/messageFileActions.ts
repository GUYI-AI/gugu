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
import { downloadBlob } from '@/lib/files/download'
import { transferBudgetText } from '@/lib/files/transferBudgetText'
import type { MessageStickerSource } from './sticker-library/messageStickerAction'
import type { OpenTarget } from '@renderer/lib/local-file-actions'
import { chatDisplayName } from '@/session/renderer/lib/chat/chat-name'
import { savedFileName } from '../../session/shared/extensions/app-runtime-protocol'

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
  const report = (title: string, error: unknown) => toast(title, 'error', transferBudgetText(error) ?? safeFailureLine(String((error as Error)?.message ?? error)))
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

/**
 * A file a menu is about, wherever it is drawn (@@@message-menu-file): its name and type, and where its bytes come from —
 * a chat's file (`chatMenuFile`) or a task's own attachment. Absent `read`: it is gone, nothing reads it.
 */
export type MenuFile = {
  fileName: string
  mimeType?: string | null
  read?: () => Promise<Blob>
  /** How it downloads, when not as its bytes under its name (a chat's send of several files). */
  download?: () => Promise<unknown>
  /** Save as sticker copies the picture out of its chat: only a chat's file has one. */
  sticker?: MessageStickerSource
  /** 「打开方式 ›」 (@@@file-openers): a chat's file, as its copy in `<Downloads>/咕咕/<chat>/`. */
  openWith?: OpenTarget
}

/** One of a chat message's files (an album member, by its row's id), as a menu's file. */
export function chatMenuFile(rows: readonly MessageItem[], id: string, streaming: boolean): MenuFile | null {
  const row = rows.find(candidate => candidate.id === id)
  const media = row ? parseAttachmentContent(row.content, row) : null
  if (!row || !media) return null
  const present = media.source.kind !== 'gone'
  return {
    fileName: media.fileName, mimeType: media.mimeType, sticker: { message: row, media, streaming },
    ...(present ? { read: () => originalImage(media.source), download: () => downloadSendFiles([row]),
      openWith: { attachment: media.source, name: savedFileName({ name: media.fileName, contentType: media.mimeType }), folder: chatDisplayName(row.chat_id) } } : {}),
  }
}

/**
 * The rows of a menu about a file, the same in a chat and a task: Download, and for a picture Copy and Save as sticker.
 * Its click opens it, so there is no Open row. A press anywhere else, and the toolbar's menu, is the message's.
 */
export function messageFileActions(file: MenuFile | null, { hasWords, mobile, failed, close, copy }: {
  hasWords: boolean; mobile: boolean;
  failed: (error: unknown) => void; close: () => void; copy: (read: () => Promise<Blob>) => void;
}) {
  if (!file) return {}
  const { read, download } = file
  const image = isRenderableImage(file.fileName, file.mimeType)
  // On phones, only an image with no words needs the extra message actions.
  const about: MessageMenuAbout = image ? mobile && !hasWords ? 'image-only' : 'image' : mobile ? 'message' : 'file'
  return {
    about,
    copyAttachment: image && read ? () => copy(read) : undefined,
    stickerSource: file.sticker,
    openWith: file.openWith,
    onDownload: read ? () => { void (download ? download() : read().then(blob => downloadBlob(blob, file.fileName))).catch(failed); close() } : undefined,
  }
}
