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
import type { MessageActionTarget, MessageMenuAbout } from './messageActionItems'
import { downloadSendFiles } from './messageAlbumDownload'
import { keepFile } from '@/lib/files/keepFile'
import { keptFiles } from '@/lib/files/attachmentBytes'
import { saveWithFeedback } from '@/lib/files/saveFeedback'
import { transferBudgetText } from '@/lib/files/transferBudgetText'
import { notifyDownloadLimit } from '@/lib/files/fileLimitNotice'
import type { MessageStickerSource } from './sticker-library/messageStickerAction'

/** A file's own bytes, read whole: what a copy or a save takes, never the thumbnail a row draws. */
export async function originalBytes(source: AttachmentSource): Promise<Blob> {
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
  const copyImage = async (read: () => Promise<Blob>, told?: string) => {
    if (!canWriteImageToClipboard()) { toast(t('shell.imagePreview.copyUnsupported', { ns: 'main' }), 'error'); return }
    try {
      await writeImageBlobToClipboard(await read())
      notifyCopied(told ?? t('message.copied'))
    } catch (error) {
      report(t('shell.imagePreview.copyFailed', { ns: 'main' }), error)
    }
  }
  return {
    showInFolder: (chatId: string, itemId: string) => {
      void import('./showInChatFolder').then(folder => folder.showInChatFolder(chatId, itemId))
        .catch((error: unknown) => report(t('chatArea.filePreview.showInFolderFailed'), error))
    },
    failed: (error: unknown) => { report(t('chatArea.downloadFailed'), error) },
    copy: (read: () => Promise<Blob>, told?: string) => { void copyImage(read, told) },
  }
}

/**
 * A file a menu is about, wherever it is drawn (@@@message-menu-file): its name and type, and where its bytes come from —
 * a chat's file (`chatMenuFile`) or a task's own attachment. Absent `read`: it is gone, nothing reads it.
 */
export type MenuFile = {
  source?: AttachmentSource
  chatId?: string
  fileName: string
  mimeType?: string | null
  read?: () => Promise<Blob>
  /** How it downloads, when not as its bytes under its name (a chat's send of several files). */
  download?: () => Promise<unknown>
  /** Save as sticker copies the picture out of its chat: only a chat's file has one. */
  sticker?: MessageStickerSource
}

/** One of a chat message's files (an album member, by its row's id), as a menu's file. */
export function chatMenuFile(rows: readonly MessageItem[], id: string, streaming: boolean): MenuFile | null {
  const row = rows.find(candidate => candidate.id === id)
  const media = row ? parseAttachmentContent(row.content, row) : null
  if (!row || !media) return null
  const present = media.source.kind !== 'gone'
  return {
    source: media.source, chatId: row.chat_id, fileName: media.fileName, mimeType: media.mimeType, sticker: { message: row, media, streaming },
    ...(present ? { read: () => originalBytes(media.source), download: () => downloadSendFiles([row]) } : {}),
  }
}

/** 复制 from the menu of pictures sent without words: the clipboard holds one picture, so of several it takes the
 *  first and says so (`ofSeveral`). */
export function firstPictureCopy(rows: readonly MessageItem[], streaming: boolean,
  handlers: Omit<Parameters<typeof messageFileActions>[1], 'copy'> & ReturnType<typeof useMessageFileHandlers>, ofSeveral: string): (() => void) | undefined {
  const pictures = rows.filter(row => parseAttachmentContent(row.content, row)?.kind === 'image')
  if (!pictures.length) return undefined
  return messageFileActions(chatMenuFile(pictures, pictures[0]!.id, streaming), {
    ...handlers, copy: read => handlers.copy(read, pictures.length > 1 ? ofSeveral : undefined),
  }).copyAttachment
}

/**
 * Downloads and image operations shared by chat and tasks. The desktop also resolves the file's system actions.
 * Its click opens it, so there is no Open row. A press anywhere else, and the toolbar's menu, is the message's.
 */
export function messageFileActions(file: MenuFile | null, { hasWords, mobile, group, showInFolder, failed, close, copy }: {
  hasWords: boolean; mobile: boolean; group?: boolean;
  showInFolder?: (chatId: string, itemId: string) => void
  failed: (error: unknown) => void; close: () => void; copy: (read: () => Promise<Blob>) => void;
}): Pick<MessageActionTarget, 'about' | 'fileSource' | 'onDownload' | 'onShowInFolder' | 'folderKind'> & {
  copyAttachment?: () => void
  stickerSource?: MessageStickerSource
} {
  if (!file) return {}
  const { read, download, source, chatId } = file
  const itemId = source?.kind === 'item' && !mobile && globalThis.window?.electronAPI ? source.itemId : null
  const image = isRenderableImage(file.fileName, file.mimeType)
  // On phones, only an image with no words needs the extra message actions.
  const about: MessageMenuAbout = image ? mobile && !hasWords ? 'image-only' : 'image' : mobile ? 'message' : 'file'
  return {
    about, fileSource: read && !mobile ? source : undefined, folderKind: group ? 'group' : 'chat',
    onShowInFolder: itemId && chatId && showInFolder ? () => showInFolder(chatId, itemId) : undefined,
    copyAttachment: image && read ? () => copy(read) : undefined,
    stickerSource: file.sticker,
    onDownload: read ? () => {
      // Without a way of its own it is the file's bytes under its name, keyed by where they come from.
      void (download ? download() : keepFile(source ? keptFiles(source, file.fileName) : [], (leave) => saveWithFeedback(source ? JSON.stringify(source) : file.fileName, file.fileName, leave, async task => task.save(await read(), file.fileName))))
        .catch((error: unknown) => { if (!notifyDownloadLimit(file.fileName, error)) failed(error) })
      close()
    } : undefined,
  }
}
