import { cloudReadTarget, nativeItemId, writeRead } from './readWriter'
import type { NativeUnreadTarget } from './nativeUnreadTargets'
import { captureBulkReadIntent, manualUnreadAfterBulkReads } from './bulkReadIntent'
import { UI_EVENTS } from './uiEvents'
import type { ChatItem, MessageItem } from '@gugu/core/shared/types/chat'
import { chatHasUnread } from '@gugu/core/shared/ui/chatModels'
import { persistManualUnread } from '../store/chatRealtimeMutations'
import { rendererLogger } from './log'
import type { UnreadLocatorCommit } from './chatUnreadLocatorWindow'

const unreadLocatorLog = rendererLogger('chat/unread-locator')

/** Where an unread opening lands: the first unread of the main line, and the first message there that calls on you. */
export type UnreadLocator = {
  stream_id: string
  stream_kind: 'main' | 'thread'
  thread_root_id: string | null
  message_id: string
  message_seq: number
  first_addressed_message_id: string | null
}

export function unreadLocatorOf(chat: Pick<ChatItem, 'id' | 'first_unread' | 'first_call'> | undefined): UnreadLocator | null {
  if (!chat?.first_unread) return null
  return {
    stream_id: `main:${chat.id}`, stream_kind: 'main', thread_root_id: null,
    message_id: chat.first_unread.message_id, message_seq: chat.first_unread.seq,
    first_addressed_message_id: chat.first_call?.message_id ?? null,
  }
}

export function markThreadStreamRead(chatId: string, rootId: string, seq: number): void {
  void writeRead(cloudReadTarget(chatId, rootId, seq))
    .catch((err) => unreadLocatorLog.error({ error: String(err) }, 'mark thread read failed'))
}

export function markLatestThreadRead(chatId: string, rootId: string, messages: readonly MessageItem[]): void {
  const latest = messages.filter((message) => message.seq >= 0).sort((a, b) => b.seq - a.seq)[0]
  if (latest) markThreadStreamRead(chatId, rootId, latest.seq)
}

export function markManualUnreadAndRefresh(
  chatId: string,
  deps: {
    chats: Parameters<typeof persistManualUnread>[0]
    patchChat: Parameters<typeof persistManualUnread>[2]
    toast: Parameters<typeof persistManualUnread>[3]
    refresh: (options?: { acceptEmpty?: boolean }) => Promise<void>
  },
): Promise<void> {
  return manualUnreadAfterBulkReads(chatId, () => persistManualUnread(deps.chats, chatId, deps.patchChat, deps.toast))
    .then(() => deps.refresh({ acceptEmpty: true }))
}

// @@@mark-all-read — 范围内每个有未读(或标了未读)的会话,把主线读到点击那一刻 store 里知道的最新一条
// (next_message_seq-1)。不先问服务端:store 若落后于服务端,就少标几条、剩下的照旧是未读,❌ 不会标到比本地知道的更靠后。
// 点击之后到的消息都比它大,留作未读。部分失败不回滚,返回失败的会话数。
export async function markChatsReadAndRefresh(deps: {
  chats: readonly ChatItem[]
  nativeReads?: readonly NativeUnreadTarget[]
  refresh: (options?: { acceptEmpty?: boolean }) => Promise<void>
}): Promise<{ failedChats: number; error?: unknown }> {
  const targets = deps.chats.filter((chat) => chatHasUnread(chat) || chat.is_marked_unread)
    .map((chat) => ({ chatId: chat.id, seq: chat.next_message_seq - 1 }))
  const nativeReads = (deps.nativeReads ?? []).map(target => ({ ...target, itemIds: [...target.itemIds] }))
  const keyOf = (target: NativeUnreadTarget) => target.chatId ?? `native:${JSON.stringify([target.deviceId, target.conversationId])}`
  const intent = captureBulkReadIntent([...deps.chats.map((chat) => chat.id), ...nativeReads.map(keyOf)])
  try {
    const failedChatIds = new Set<string>()
    let failure: unknown
    await Promise.all([...targets.map(async ({ chatId, seq }) => {
      try {
        // The list is read again from the server below: wait for its answer (the write itself retries if it failed).
        await intent.run(chatId, () => writeRead(cloudReadTarget(chatId, null, seq), { answered: true }))
      } catch (err) {
        failedChatIds.add(chatId)
        failure ??= err
        unreadLocatorLog.error({ error: String(err), chatId }, 'mark all read failed')
      }
    }), ...nativeReads.map(async target => {
      const id = keyOf(target)
      try {
        for (let offset = 0; offset < target.itemIds.length; offset += 500) {
          await intent.run(id, async () => {
            await writeRead({ kind: 'native',
              deviceId: target.deviceId, conversationId: target.conversationId, itemIds: target.itemIds.slice(offset, offset + 500).map(nativeItemId) })
          })
        }
      } catch (err) {
        failedChatIds.add(id)
        failure ??= err
        unreadLocatorLog.error({ error: String(err), deviceId: target.deviceId, conversationId: target.conversationId }, 'mark native conversation read failed')
      }
    })])
    await deps.refresh({ acceptEmpty: true })
    return { failedChats: failedChatIds.size, ...(failedChatIds.size ? { error: failure } : {}) }
  } finally { intent.release() }
}

export type OpenableUnreadTarget = {
  chatId: string
  locator: UnreadLocator
}

/** consume: ends this opening's entry (seen, jumped to, or no longer presented); a newer entry for the chat survives it. */
export type CapturedUnreadEntry = OpenableUnreadTarget & { consume: () => void }

export type UnreadMessageRevealRequest = {
  token: string
  commit?: UnreadLocatorCommit
  viewport?: HTMLElement | 'primary' | null
  chatId: string
  streamId: string
  streamKind: 'main' | 'thread'
  threadRootId: string | null
  messageId: string
  messageSeq: number
  isCurrent?: () => boolean
  confirm: (messageId: string) => void
  reject: (reason: unknown) => void
}

export function requestUnreadMessageReveal(target: OpenableUnreadTarget, isCurrent?: () => boolean, viewport?: HTMLElement | 'primary' | null, commit?: UnreadLocatorCommit): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false
    const token = crypto.randomUUID()
    const finish = (error?: unknown) => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      if (error === undefined) resolve()
      else reject(error)
    }
    const timer = window.setTimeout(() => finish(new Error(`Unread locator ${target.locator.message_id} was not rendered`)), 5000)
    const detail: UnreadMessageRevealRequest = {
      token, commit, viewport: viewport ?? 'primary',
      chatId: target.chatId,
      streamId: target.locator.stream_id,
      streamKind: target.locator.stream_kind,
      threadRootId: target.locator.thread_root_id,
      messageId: target.locator.message_id,
      messageSeq: target.locator.message_seq,
      isCurrent,
      confirm: (messageId) => {
        if (isCurrent && !isCurrent()) {
          finish(new DOMException('Unread navigation was superseded', 'AbortError'))
          return
        }
        if (messageId !== target.locator.message_id) {
          finish(new Error(`Unread locator rendered the wrong message ${messageId}`))
          return
        }
        finish()
      },
      reject: (reason) => finish(reason instanceof Error ? reason : new Error(String(reason))),
    }
    window.dispatchEvent(new CustomEvent(UI_EVENTS.openUnreadMessage, { detail }))
  })
}

// @@@4258 — `markRead` 收的是 `ensureMessageLoaded` 真正提交下来的那份 commit，不是 locator 自己。
// locator 只说"从哪条开始未读"；水位提交的是"这次真拉进行集的最大已落定 seq"，两者被当成同一个数用
// 就是 #4258 的形状（badge 前进了一条、那条之后的消息却不在行集里）。顺序仍是硬约束：呈现确认
// (revealMessage) 在提交水位之前，任一步失败都保留未读。
export async function openStreamAtLocator(
  target: OpenableUnreadTarget,
  deps: {
    activateChat: (chatId: string) => Promise<void>
    ensureMessageLoaded: (target: OpenableUnreadTarget) => Promise<UnreadLocatorCommit>
    revealMessage: (target: OpenableUnreadTarget, commit: UnreadLocatorCommit) => Promise<void>
    markRead: (target: OpenableUnreadTarget, commit: UnreadLocatorCommit) => Promise<void>
    refreshChats: () => Promise<void>
  },
): Promise<void> {
  await deps.activateChat(target.chatId)
  const commit = await deps.ensureMessageLoaded(target)
  await deps.revealMessage(target, commit)
  await deps.markRead(target, commit)
  await deps.refreshChats()
}
