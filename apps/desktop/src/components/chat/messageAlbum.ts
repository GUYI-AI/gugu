import type { MessageItem } from '@gugu/core/shared/types/chat'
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

/** The words a file was sent with (the rows of a send carry them on the last one, where MessageAlbumBubble draws them). */
export function sendCaption(rows: readonly MessageItem[]): string | undefined {
  return rows.map(row => row.content_type === 'attachment' ? parseAttachmentContent(row.content, row)?.caption : undefined).findLast(Boolean)
}

/** How long a send whose files are not all here waits before it is drawn as it is. */
export const SEND_ARRIVAL_WAIT_MS = 30_000

/**
 * @@@whole-send - a send is drawn only once it is whole, so the first frame it is drawn in is its final shape: its rows
 * commit one after another and would otherwise land one by one (one picture, then an album, then a file card under it).
 * Whole: every file it declared is here, or none of the missing ones can come any more — its sender has sent something
 * after it (a sender's sends go out in order), or its newest row is SEND_ARRIVAL_WAIT_MS old (a file that never went up).
 * `wakeAt`: when the oldest held send reaches that age, for the list to look again.
 */
function sendWhole(members: readonly MessageItem[], sentAfter: boolean, now: number): { whole: boolean; wakeAt: number | null } {
  if (sentAfter || members.length >= (members[0]?.send_group_size ?? 0)) return { whole: true, wakeAt: null }
  const due = Math.max(...members.map(member => Date.parse(member.created_at))) + SEND_ARRIVAL_WAIT_MS
  return due <= now ? { whole: true, wakeAt: null } : { whole: false, wakeAt: due }
}

/**
 * Collapses the rows of each send into its first one. That row is replaced by the send as a whole: its send state is the
 * worst of the files' (one failed ⇒ failed). A send is not drawn until it is whole (@@@whole-send); a whole send of which
 * only one row is here is drawn as that row.
 */
export function collapseSendGroups<Row extends { type: string; message: MessageItem }>(rows: readonly Row[], now: number): { rows: readonly Row[]; albums: MessageAlbums; wakeAt: number | null } {
  const byKey = new Map<string, MessageItem[]>()
  // Walking from the newest row: whose messages are newer than this one, and whether each send's sender had sent
  // something after it by the time its newest row is reached.
  const sentSince = new Set<string>()
  const sentAfter = new Map<string, boolean>()
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]!
    if (row.type !== 'message') continue
    const { sender_user_id: sender } = row.message
    const key = sendKey(row.message)
    if (key) {
      if (!byKey.has(key)) sentAfter.set(key, sentSince.has(sender!))
      byKey.set(key, [row.message, ...(byKey.get(key) ?? [])])
    }
    if (sender) sentSince.add(sender)
  }
  if (!byKey.size) return { rows, albums: NO_ALBUMS, wakeAt: null }
  let wakeAt: number | null = null
  const whole = new Map<string, boolean>()
  for (const [key, members] of byKey) {
    const send = sendWhole(members, sentAfter.get(key)!, now)
    whole.set(key, send.whole)
    if (send.wakeAt !== null) wakeAt = Math.min(wakeAt ?? send.wakeAt, send.wakeAt)
  }
  const albums = new Map<string, readonly MessageItem[]>()
  const drawn: Row[] = []
  for (const row of rows) {
    const key = row.type === 'message' ? sendKey(row.message) : null
    const members = key ? byKey.get(key)! : null
    if (!members) { drawn.push(row); continue }
    if (!whole.get(key!)) continue
    if (members.length < 2) { drawn.push(row); continue }
    if (members[0] !== row.message) continue
    albums.set(row.message.id, members)
    drawn.push({ ...row, message: sendAsOneMessage(members) })
  }
  return { rows: drawn, albums: albums.size ? albums : NO_ALBUMS, wakeAt }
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
