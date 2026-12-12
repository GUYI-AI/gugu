import { useTranslation } from 'react-i18next'
import { isDom } from '@shared/dom-realm'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { parseAttachmentContent, type AttachmentSource } from '@gugu/core/shared/ui/attachmentModels'
import { isRenderableImage } from '@gugu/core/shared/imageMime.mjs'
import { attachmentBytes } from '@/lib/attachmentBytes'
import { notifyCopied } from '@/lib/copyFeedback'
import { canWriteImageToClipboard, writeImageBlobToClipboard } from '@/lib/imageClipboard'
import { sentFileCopy } from '@/lib/sentFileCopies'
import { safeFailureLine } from '@/session/renderer/features/sessions/gugu-reason'
import { useToast } from '../toastContext'
import type { AttachmentMenu } from './messageActionItems'
import { downloadSendFiles } from './messageAlbumDownload'

/** What a press that opens a message's menu landed on: a link, and one of the message's files (its row's id). */
export type MessagePress = { link: HTMLAnchorElement | null; file: string | null }
export const NO_PRESS: MessagePress = { link: null, file: null }

export function messagePressAt(target: EventTarget | null): MessagePress {
  if (!isDom(target, 'Element')) return NO_PRESS
  return { link: target.closest<HTMLAnchorElement>('a[href]'), file: target.closest<HTMLElement>('[data-message-file], [data-message-words]')?.dataset.messageFile ?? null }
}

/**
 * @@@message-menu-file - Download and Save as sticker belong to a file: a press on one picture or file acts on that one,
 * a press on the words offers neither. The toolbar's menu is the right-click menu of the message's words, or of its only file;
 * a wordless album's is the one beside its pictures, which acts on all of them.
 */
function pressedFile(rows: readonly MessageItem[], press: MessagePress | undefined, hasWords: boolean): string | null {
  return press ? press.file : !hasWords && rows.length === 1 ? rows[0]!.id : null
}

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

export function messageFileActions(rows: readonly MessageItem[], { press, hasWords, mobile, streaming, failed, close, copy }: {
  press?: MessagePress; hasWords: boolean; mobile: boolean; streaming: boolean;
  failed: (error: unknown) => void; close: () => void; copy: (read: () => Promise<Blob>) => void;
}) {
  const file = pressedFile(rows, press, hasWords)
  const files = file ? rows.filter(row => row.id === file) : hasWords ? [] : rows
  const first = files[0], media = first ? parseAttachmentContent(first.content, first) : null
  if (!first || !media) return {}
  const image = isRenderableImage(media.fileName, media.mimeType)
  // A file with no words is the whole message: its menu keeps the message actions (a picture's extra ones, a file's all).
  const attachmentMenu: AttachmentMenu | undefined = !file ? undefined
    : image ? hasWords ? 'image' : 'image-only'
    : mobile || !hasWords ? undefined : 'file'
  return {
    attachmentMenu,
    copyAttachment: attachmentMenu && image && media.source.kind !== 'gone' ? () => copy(() => originalImage(media.source)) : undefined,
    stickerSource: { message: first, media, streaming },
    onDownload: media.source.kind === 'gone' ? undefined : () => { void downloadSendFiles(files).catch(failed); close() },
  }
}
