import { isDom } from '@shared/dom-realm'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { parseAttachmentContent, type AttachmentSource } from '@gugu/core/shared/ui/attachmentModels'
import { isRenderableImage } from '@gugu/core/shared/imageMime.mjs'
import { attachmentBytes } from '@/lib/attachmentBytes'
import { sentFileCopy } from '@/lib/sentFileCopies'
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
 * a press on the words offers neither, the toolbar's menu acts on the whole message.
 */
function pressedFiles(rows: readonly MessageItem[], press: MessagePress | undefined, hasWords: boolean): readonly MessageItem[] {
  return press?.file ? rows.filter(row => row.id === press.file) : press && hasWords ? [] : rows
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

export function messageFileActions(rows: readonly MessageItem[], { press, hasWords, mobile, streaming, failed, close, copy }: {
  press?: MessagePress; hasWords: boolean; mobile: boolean; streaming: boolean;
  failed: (error: unknown) => void; close: () => void; copy: (read: () => Promise<Blob>) => void;
}) {
  const files = pressedFiles(rows, press, hasWords)
  const first = files[0], media = first ? parseAttachmentContent(first.content, first) : null
  if (!first || !media) return {}
  const image = isRenderableImage(media.fileName, media.mimeType)
  // Toolbar actions have no MessagePress. On phones, only an image with no words needs the extra message actions.
  const attachmentMenu: AttachmentMenu | undefined = !press?.file ? undefined
    : image ? mobile && !hasWords ? 'image-only' : 'image'
    : mobile ? undefined : 'file'
  return {
    attachmentMenu,
    copyAttachment: attachmentMenu && image && media.source.kind !== 'gone' ? () => copy(() => originalImage(media.source)) : undefined,
    stickerSource: { message: first, media, streaming },
    onDownload: media.source.kind === 'gone' ? undefined : () => { void downloadSendFiles(files).catch(failed); close() },
  }
}
