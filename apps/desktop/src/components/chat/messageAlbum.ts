import type { MessageItem } from '@gugu/core/shared/types/chat'
import { isStickerImage } from './messageStickerPresentation'
import { parseAttachmentContent } from '@gugu/core/shared/ui/attachmentModels'

// #2581 Files sent at once are one message: each file keeps its own row (upload, failure, resend stay per file) and the
// rows of one send share send_group_id. The list draws a send as its first row, which stands for all of them.

/** Which send a row belongs to: same sender, same conversation, same send. None for a message sent on its own. */
function sendKey(message: MessageItem): string | null {
  if (!message.send_group_id || !message.send_group_size || !message.sender_user_id || message.content_type !== 'attachment') return null
  return `${message.chat_id}\u0000${message.sender_user_id}\u0000${message.send_group_id}`
}

/** Every drawn send by the id of the row that stands for it, its rows in the order they were sent. */
export type MessageAlbums = ReadonlyMap<string, readonly MessageItem[]>
const NO_ALBUMS: MessageAlbums = new Map()

/** Exact members in the painted row; a jump cannot settle against another album or a missing tile. */
export const albumMemberPosition = (id: string, seq: number) => encodeURIComponent(id) + '@' + seq

/** The history anchor names the called file; its painted row may be the first tile of a loaded send. */
export function messageRowElement(surface: HTMLElement, id: string, seq?: number) {
  const direct = Array.from(surface.querySelectorAll<HTMLElement>('[data-msg-id]')).find(row => row.dataset.msgId === id)
  if (direct) return direct
  const token = encodeURIComponent(id) + '@'
  return Array.from(surface.querySelectorAll<HTMLElement>('[data-mention-album-members]'))
    .find(node => node.dataset.mentionAlbumMembers?.split(' ').some(value => seq === undefined ? value.startsWith(token) : value === token + seq))
    ?.closest<HTMLElement>('[data-msg-id]')
}

/** The words a file was sent with and the row that carries them (the rows of a send carry them on the last one, where
 *  MessageAlbumBubble draws them). */
export function sendWords(rows: readonly MessageItem[]): { row: MessageItem; caption: string } | undefined {
  return rows.flatMap(row => {
    const caption = row.content_type === 'attachment' ? parseAttachmentContent(row.content, row)?.caption : undefined
    return caption ? [{ row, caption }] : []
  }).at(-1)
}

/** A send whose files are still arriving: its sender declared them and is uploading their bytes (the rows come within a moment). */
export function sendStillArriving(members: readonly MessageItem[]): boolean {
  return members.length < (members[0]?.send_group_size ?? 0) && members.some(member => member.file_metadata?.status === 'pending')
}

/**
 * The order of a send's files, the same before and after its rows are confirmed: on the device that sent them, each
 * file's place in the send (local_send_index, kept on its confirmed row); read from the server, their seq, which the
 * server gives in the send's file order. Never the list's order: that puts confirmed rows before unconfirmed ones, so a
 * send half confirmed would show its files out of order until the rest are.
 */
function inSendOrder(a: MessageItem, b: MessageItem): number {
  return a.local_send_index !== undefined && b.local_send_index !== undefined ? a.local_send_index - b.local_send_index : a.seq - b.seq
}

/**
 * Collapses the rows of each send into its first one. That row is replaced by the send as a whole: its send state is the
 * worst of the files' (one failed ⇒ failed). A send of which only one row is here is drawn as that row, unless the rest
 * are still arriving: then it is already the album, which keeps their places (its height does not change as they land).
 */
export function collapseSendGroups<Row extends { type: string; message: MessageItem }>(rows: readonly Row[]): { rows: readonly Row[]; albums: MessageAlbums } {
  const byKey = new Map<string, MessageItem[]>()
  const stickerSends = new Set<string>()
  let grouped = false
  for (const row of rows) {
    const key = row.type === 'message' ? sendKey(row.message) : null
    if (!key) continue
    if (isStickerImage(row.message)) stickerSends.add(key)
    const members = byKey.get(key)
    if (members) { members.push(row.message); grouped = true } else byKey.set(key, [row.message])
  }
  if (!grouped && ![...byKey.values()].some(sendStillArriving)) return { rows, albums: NO_ALBUMS }
  const albums = new Map<string, readonly MessageItem[]>()
  const drawn: Row[] = []
  for (const row of rows) {
    const key = row.type === 'message' ? sendKey(row.message) : null
    // Forwarding still writes one send. Draw a marked image and its neighbours as separate rows, not album tiles.
    const members = key && !stickerSends.has(key) ? byKey.get(key)! : null
    if (!members || (members.length < 2 && !sendStillArriving(members))) { drawn.push(row); continue }
    if (members[0] !== row.message) continue
    const ordered = [...members].sort(inSendOrder)
    albums.set(ordered[0]!.id, ordered)
    drawn.push({ ...row, message: sendAsOneMessage(ordered) })
  }
  return { rows: drawn, albums }
}

/** The send drawn as one message: its first row, with the send state of all its files. */
function sendAsOneMessage(members: readonly MessageItem[]): MessageItem {
  const first = members[0]!
  const failed = members.filter(member => member.local_send_state === 'failed')
  if (failed.length) {
    return { ...first, local_send_state: 'failed', local_send_error: failed[0]!.local_send_error ?? null,
      local_send_retryable: failed.some(member => member.local_send_retryable !== false) }
  }
  if (members.some(member => member.local_send_state === 'sending')) return { ...first, local_send_state: 'sending' }
  return first
}

/** The row that marks the send read: the last one that reached the conversation. */
export function newestDelivered(members: readonly MessageItem[]): MessageItem {
  return members.reduce((newest, member) => member.seq > newest.seq ? member : newest, members[0]!)
}

/** The same sends with the same rows: the list keeps the albums it had, so a new message elsewhere re-renders no album. */
export function sameAlbums(a: MessageAlbums, b: MessageAlbums): boolean {
  if (a === b) return true
  if (a.size !== b.size) return false
  for (const [id, members] of a) {
    const next = b.get(id)
    if (!next || next.length !== members.length || next.some((member, index) => member !== members[index])) return false
  }
  return true
}
