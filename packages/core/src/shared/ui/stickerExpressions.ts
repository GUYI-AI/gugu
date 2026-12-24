import { parseAttachmentContent } from './attachmentModels.ts'
import { givenSendOption } from './agentStickerLibrary.ts'
import { conversationLink } from './guguLink.ts'

/** A visible message—not a private gallery item, file ID, URL, or path. Authority lives in the same-room SQL RPC. */
export function resolveStickerReuse(args: Record<string, unknown>): string | undefined {
  const id = args.reuse_sticker_from
  if (id === undefined) return undefined
  if (typeof id !== 'string' || !id.trim()) throw new Error('message_send: reuse_sticker_from must name one message from this chat')
  const others = ['reply_to_message_id', 'file', 'files', 'file_path', 'file_name', 'mime_type', 'folder', 'temporary', 'read_only', 'stamp', 'whisper'].filter(key => givenSendOption(args[key]))
  if (others.length) {
    throw new Error(`message_send: reuse_sticker_from is a main-timeline reply to that public image, but this call also gave ${others.join(', ')}. To send text, leave out reuse_sticker_from; to reuse the image, leave out ${others.join(', ')}. Nothing was sent.`)
  }
  return id
}

export function assertStickerReuseGroup(kind: unknown, reuse: string | undefined): void {
  if (reuse !== undefined && kind !== 'group') throw new Error('message_send: sticker reuse is available only in the same ordinary group, not a DM or topic. Nothing was sent.')
}

export const STICKER_REUSE_DESCRIPTION = 'Reuse one already-public image in the same ordinary group, replying to its msg: ID. The server checks the audience and reuses the existing file. No DM, private gallery, other room, topic, thread, or whisper.'

/** Receipt facts for the same confirmed group message, never inferred from the agent's tool arguments. */
export function confirmedStickerReceipt(row: Readonly<Record<string, unknown>>) {
  if (row.content_type !== 'attachment' || row.is_sticker !== true || typeof row.content !== 'string'
    || typeof row.id !== 'string' || typeof row.chat_id !== 'string' || typeof row.file_item_id !== 'string') return
  const attachment = parseAttachmentContent(row.content, { file_item_id: row.file_item_id })
  if (attachment) return { is_sticker: true as const, file_name: attachment.fileName, size_bytes: attachment.sizeBytes,
    mime_type: attachment.mimeType, source_link: conversationLink(row.chat_id, row.id) }
}
