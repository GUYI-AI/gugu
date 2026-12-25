import { hiddenSenders } from '../hiddenSenders'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { isPendingDelivery } from '@gugu/core/shared/ui/systemNotice'
import type { ChannelMessage } from '../channelMessageRow'
import type { Announced } from '../sync/listRead'

/**
 * @@@live-calls — the calls that land on an open conversation's channel, for the pill that steps through them. The
 * server's calls of an opening are read when it opens (@@@opening-calls); a call arriving afterwards also shows on this
 * channel, at once. The same calls as the list's: naming me, @all or replying to me, in the main line, not mine, readable
 * by me (a whisper to me is: its conversation's channel carries no row of it, so my own channel's first word of it is
 * the live call). The files of one send are one stop (`album`).
 */
export type LiveCall = { chatId: string; seq: number; album?: string }

export function callsMe(message: MessageItem, viewer: string): boolean {
  return !message.is_mine && !message.unreadable && !message.thread_root_id && !message.retracted_at
    && !message.client_message_id?.startsWith('session-import-root:') && !isPendingDelivery(message)
    // @@@safety: someone this person blocked does not call them.
    && !(message.sender_user_id && hiddenSenders().has(message.sender_user_id))
    && (!!message.to_user_ids?.includes(viewer) || !!message.to_user_ids?.includes('*') || message.reply_to_sender_user_id === viewer)
}

export function callAlbum(message: MessageItem): string | undefined {
  return message.content_type === 'attachment' && message.send_group_size && message.send_group_id
    ? message.sender_user_id + ':' + message.send_group_id : undefined
}

export function liveCallsOf(rows: readonly ChannelMessage[], viewer: string): LiveCall[] {
  return rows.flatMap(({ message, chat_id, seq }) => {
    if (!message || !callsMe(message, viewer)) return []
    const album = callAlbum(message)
    return [{ chatId: chat_id, seq, ...(album && { album }) }]
  })
}

export function whisperCallsOf(messages: readonly Announced[]): LiveCall[] {
  return messages.flatMap(({ id, message, first }) => first && message.whisper && message.call && !message.mine
    ? [{ chatId: id, seq: message.seq, ...(message.send_group_id && { album: message.preview?.sender_user_id + ':' + message.send_group_id }) }]
    : [])
}

const listeners = new Set<(calls: readonly LiveCall[]) => void>()

export function watchLiveCalls(listener: (calls: readonly LiveCall[]) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function announceLiveCalls(calls: readonly LiveCall[]): void {
  if (calls.length) for (const listener of [...listeners]) listener(calls)
}
