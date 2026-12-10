import { isDom } from '@shared/dom-realm'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { parseAttachmentContent } from '@gugu/core/shared/ui/attachmentModels'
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
export function pressedFiles(rows: readonly MessageItem[], { file }: MessagePress, hasWords: boolean): readonly MessageItem[] {
  return file ? rows.filter(row => row.id === file) : hasWords ? [] : rows
}

export function messageFileActions(rows: readonly MessageItem[], streaming: boolean, failed: (error: unknown) => void, close: () => void) {
  const first = rows[0], media = first ? parseAttachmentContent(first.content, first) : null
  if (!first || !media) return {}
  return {
    stickerSource: { message: first, media, streaming },
    onDownload: media.source.kind === 'gone' ? undefined : () => { void downloadSendFiles(rows).catch(failed); close() },
  }
}
