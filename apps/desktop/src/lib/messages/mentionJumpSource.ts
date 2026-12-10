import { useEffect, useRef, useState } from 'react'
import type { ChatMessagePosition, MessageItem } from '@gugu/core/shared/types/chat'
import { chatChannel, userChannel } from '../chatChannelNames'
import { rendererLogger } from '../log'
import { subscribePrivateTopic, unsubscribePrivateTopic } from '../realtimeChannel'
import { chatDb } from '../supabase'

const log = rendererLogger('chat/mention-jumps')
const EMPTY: MentionJumpSnapshot = { count: 0, oldest: null, head_seq: null }
export type MentionJumpTarget = ChatMessagePosition & { anchor?: ChatMessagePosition }
export type MentionJumpSnapshot = { count: number; oldest: MentionJumpTarget | null; head_seq: number | null }
export type MentionAttention = MentionJumpSnapshot & { acknowledge: (target: ChatMessagePosition, stillInForeground?: () => boolean) => Promise<void> }
export type MentionJumpPort = {
  open: (chatId: string) => Promise<MentionJumpSnapshot>
  read: (chatId: string) => Promise<MentionJumpSnapshot>
  acknowledge: (chatId: string, target: ChatMessagePosition) => Promise<MentionJumpSnapshot>
  subscribe: (userId: string, chatId: string, refresh: () => void) => () => void
}

function isPosition(value: unknown): value is ChatMessagePosition {
  const row = value as Partial<ChatMessagePosition> | null
  return typeof row?.message_id === 'string' && !!row.message_id
    && typeof row.seq === 'number' && Number.isSafeInteger(row.seq) && row.seq > 0
}
export function parseMentionJumpSnapshot(value: unknown): MentionJumpSnapshot {
  const { count, oldest, head_seq } = (value ?? {}) as Partial<MentionJumpSnapshot>
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0 || count > 100
    || (head_seq === null ? count !== 0 : typeof head_seq !== 'number' || !Number.isSafeInteger(head_seq) || head_seq < 0)
    || (count === 0 ? oldest !== null : !isPosition(oldest) || (oldest.anchor !== undefined && !isPosition(oldest.anchor)))) {
    throw new Error('Invalid mention jump snapshot')
  }
  return { count, oldest: oldest ?? null, head_seq: head_seq! }
}

function isDenied(error: unknown) {
  return !!error && typeof error === 'object' && 'code' in error && error.code === '42501'
}

/** Only public, explicit @ (including @all), on this line. The server rechecks exact visibility and seat. */
export function visibleMentionTarget(message: MessageItem, accountId: string, chatId: string, head: number) {
  if (message.chat_id !== chatId || message.seq <= head || message.is_mine || message.is_whisper || message.unreadable
    || message.retracted_at || message.thread_root_id || message.local_send_state
    || message.client_message_id?.startsWith('session-import-root:')
    || !mentionsAccount(message.to_user_ids, accountId)) return null
  return { message_id: message.id, seq: message.seq }
}

function mentionsAccount(ids: unknown, accountId: string) {
  return Array.isArray(ids) && (ids.includes(accountId) || ids.includes('*'))
}

const port: MentionJumpPort = {
  async open(chatId) {
    const { data, error } = await chatDb.rpc('open_mention_jumps', { p_chat_id: chatId })
    if (error) throw Object.assign(new Error(error.message), { code: error.code })
    return parseMentionJumpSnapshot(data)
  },
  async read(chatId) {
    const { data, error } = await chatDb.rpc('read_mention_jumps', { p_chat_id: chatId })
    if (error) throw Object.assign(new Error(error.message), { code: error.code })
    return parseMentionJumpSnapshot(data)
  },
  async acknowledge(chatId, target) {
    const { data, error } = await chatDb.rpc('acknowledge_mention_jump', {
      p_chat_id: chatId, p_message_id: target.message_id, p_seq: target.seq,
    })
    if (error) throw Object.assign(new Error(error.message), { code: error.code })
    return parseMentionJumpSnapshot(data)
  },
  subscribe(userId, chatId, refresh) {
    const forThisChat = (payload: unknown) => {
      if ((payload as { chat_id?: unknown } | null)?.chat_id === chatId) refresh()
    }
    const mine = subscribePrivateTopic(userChannel(userId), 'mention_jumps_changed', forThisChat, { onSubscribed: refresh })
    const deletedForMe = subscribePrivateTopic(userChannel(userId), 'row', payload => {
      // A private hide has no sequence; normal delivery/head events do.
      const row = payload as { chat_id?: unknown; seq?: unknown } | null
      if (row?.chat_id === chatId && row.seq === undefined) refresh()
    })
    const room = subscribePrivateTopic(chatChannel(chatId), 'message', payload => {
      const row = (payload as { row?: Record<string, unknown> } | null)?.row
      if (row?.chat_id !== chatId || row.is_whisper !== false || row.thread_root_id != null) return
      if (row.deleted_at != null || row.retracted_at != null
        || (row.sender_user_id !== userId && mentionsAccount(row.to_user_ids, userId))) refresh()
    }, { onSubscribed: refresh })
    return () => { [mine, deletedForMe, room].forEach(unsubscribePrivateTopic) }
  },
}

/**
 * One lifecycle-bound listener per presented conversation. Read responses
 * cannot restore a marker after a newer refresh or an exact server ack.
 * Each private wake invalidates; it does not modify another device's count.
 */
export function openMentionJumpSource(input: {
  accountId: string; chatId: string; current: () => boolean
  publish: (snapshot: MentionJumpSnapshot) => void; failed: (error: unknown) => void
}, api: MentionJumpPort = port) {
  let stopped = false, generation = 0, queued = false, opening = false, dirtiedWhileOpening = false
  let head: number | null = null
  const offered = new Map<string, Promise<void>>()
  const seen = new Map<string, number>()
  let work = Promise.resolve()
  const live = () => !stopped && input.current()
  const publish = (snapshot: MentionJumpSnapshot) => {
    head = snapshot.head_seq
    for (const [id, seq] of seen) if (head === null || seq <= head) seen.delete(id)
    input.publish(snapshot)
  }
  const invalidate = () => {
    if (!live()) return
    if (opening) { dirtiedWhileOpening = true; return }
    if (queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      if (!live()) return
      const request = ++generation
      const activate = head === null
      if (activate) { opening = true; dirtiedWhileOpening = false }
      void (activate ? api.open(input.chatId) : api.read(input.chatId)).then(snapshot => {
        if (live() && generation === request) publish(snapshot)
      }).catch((error: unknown) => {
        if (!live() || generation !== request) return
        if (isDenied(error)) publish(EMPTY)
        else input.failed(error)
      }).finally(() => {
        if (!activate) return
        opening = false
        if (dirtiedWhileOpening) invalidate()
      })
    })
  }
  const unsubscribe = api.subscribe(input.accountId, input.chatId, invalidate)
  invalidate()
  return {
    acknowledge(target: ChatMessagePosition, stillInForeground: () => boolean = () => true) {
      if (!live() || head === null || target.seq <= head || seen.has(target.message_id)) return Promise.resolve()
      const pending = offered.get(target.message_id)
      if (pending) return pending
      const command = work.then(async () => {
        if (!live() || !stillInForeground() || head === null || target.seq <= head) return
        const request = ++generation
        try {
          const snapshot = await api.acknowledge(input.chatId, target)
          if (!live()) return
          if (seen.size >= 256) seen.delete(seen.keys().next().value!)
          seen.set(target.message_id, target.seq)
          if (generation === request) publish(snapshot)
          else invalidate() // a racing read may predate this server commit
        } catch (error) {
          if (!live()) return
          if (!isDenied(error)) throw error
          invalidate() // target was withdrawn or is no longer eligible
        }
      }).finally(() => { offered.delete(target.message_id) })
      work = command.catch(() => {})
      offered.set(target.message_id, command)
      return command
    },
    close() { stopped = true; unsubscribe() },
  }
}

export function useConversationMentionAttention(accountId: string | null | undefined, chatId: string | null | undefined, enabled: boolean): MentionAttention | null {
  const key = enabled && accountId && chatId ? JSON.stringify([accountId, chatId]) : null
  const currentKey = useRef(key)
  currentKey.current = key
  const [value, setValue] = useState<{ key: string; attention: MentionAttention } | null>(null)
  useEffect(() => {
    if (!key || !accountId || !chatId) return
    const source = openMentionJumpSource({
      accountId, chatId,
      current: () => currentKey.current === key,
      publish: snapshot => setValue({ key, attention: { ...snapshot, acknowledge: source.acknowledge } }),
      failed: error => log.warn({ chatId, error: String(error) }, 'Could not refresh pending conversation mentions'),
    })
    return () => { source.close(); setValue(previous => previous?.key === key ? null : previous) }
  }, [key, accountId, chatId])
  return value?.key === key ? value?.attention ?? null : null
}
