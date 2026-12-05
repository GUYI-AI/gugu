import type { ChatItem } from '@gugu/core/shared/types/chat'
import { isConversationOf } from '../agents/ownedAgentConversation'
import type { SessionDirectoryRow } from '@/session/renderer/lib/remote-sessions/session-directory'

export type NativeUnreadTarget = {
  deviceId: string | null
  conversationId: string
  itemIds: readonly string[]
  /** The native task and its personal DM count as one failed conversation. */
  chatId?: string
}

/** Read the existing account directory, keeping the exact identities present at the click. */
export function nativeUnreadTargets(rows: readonly SessionDirectoryRow[], chats: readonly ChatItem[], all: boolean, localDeviceId?: string): NativeUnreadTarget[] {
  return rows.flatMap(({ deviceId, session }) => {
    const agent = session.agent?.userId
    const chatId = agent ? chats.find(chat => isConversationOf(chat, agent))?.id : undefined
    if ((!all && !chatId) || !session.nativeUnreadKeys?.length) return []
    return [{ deviceId: deviceId === localDeviceId ? null : deviceId, conversationId: session.conversationId,
      itemIds: [...session.nativeUnreadKeys], ...(chatId ? { chatId } : {}) }]
  })
}
