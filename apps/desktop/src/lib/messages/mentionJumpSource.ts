import { useEffect, useRef, useState } from 'react'
import type { ChatMessagePosition } from '@gugu/core/shared/types/chat'
import { chatChannel, userChannel } from '../chatChannelNames'
import { rendererLogger } from '../log'
import { subscribePrivateTopic, unsubscribePrivateTopic } from '../realtimeChannel'
import { chatDb } from '../supabase'

const log = rendererLogger('chat/mention-jumps')
const EMPTY = { count: 0, oldest: null }
export type MentionJumpTarget = ChatMessagePosition & { anchor?: ChatMessagePosition }
export type MentionJumpSnapshot = { count: number; oldest: MentionJumpTarget | null }
export type MentionAttention = MentionJumpSnapshot & { acknowledge: (target: ChatMessagePosition) => Promise<void> }
export type MentionJumpPort = {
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
  const { count, oldest } = (value ?? {}) as Partial<MentionJumpSnapshot>
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0 || count > 100
    || (count === 0 ? oldest !== null : !isPosition(oldest) || (oldest.anchor !== undefined && !isPosition(oldest.anchor)))) {
    throw new Error('Invalid mention jump snapshot')
  }
  return { count, oldest: oldest ?? null }
}

function isDenied(error: unknown) {
  return !!error && typeof error === 'object' && 'code' in error && error.code === '42501'
}

const port: MentionJumpPort = {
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
    // Unsequenced owner-only invalidation, not an account journal event. Existing
    // message/roster events cover new mentions or a target that ceases to be visible.
    const mine = subscribePrivateTopic(userChannel(userId), 'mention_jumps_changed', forThisChat, { onSubscribed: refresh })
    const deletedForMe = subscribePrivateTopic(userChannel(userId), 'row', forThisChat)
    const room = (['message', 'hidden', 'room'] as const).map((event, index) =>
      subscribePrivateTopic(chatChannel(chatId), event, refresh, index === 0 ? { onSubscribed: refresh } : undefined))
    return () => { [mine, deletedForMe, ...room].forEach(unsubscribePrivateTopic) }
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
  let stopped = false, generation = 0, queued = false
  const live = () => !stopped && input.current()
  const invalidate = () => {
    if (queued || !live()) return
    queued = true
    queueMicrotask(() => {
      queued = false
      if (!live()) return
      const request = ++generation
      void api.read(input.chatId).then(snapshot => {
        if (live() && generation === request) input.publish(snapshot)
      }).catch((error: unknown) => {
        if (!live() || generation !== request) return
        if (isDenied(error)) input.publish(EMPTY)
        else input.failed(error)
      })
    })
  }
  const unsubscribe = api.subscribe(input.accountId, input.chatId, invalidate)
  invalidate()
  return {
    async acknowledge(target: ChatMessagePosition) {
      if (!live()) return
      const request = ++generation
      try {
        const snapshot = await api.acknowledge(input.chatId, target)
        if (live() && generation === request) input.publish(snapshot)
        else invalidate() // a racing read may predate the server's commit
      } catch (error) {
        if (live()) {
          invalidate()
          throw error
        }
      }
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
