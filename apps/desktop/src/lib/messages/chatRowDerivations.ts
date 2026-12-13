import type { ChatItem } from '@gugu/core/shared/types/chat'
import type { IdentityDirectorySnapshot } from '../identityDirectoryBridge'
import { replaceEqualDeep } from '@tanstack/react-query'
import { memoizeByReference } from '../memoizeByReference'

type MembershipParts = { peer: string | null }

/** Activity can reorder rows without changing any membership. Only rebuild aggregate strings/ids when parts change. */
export function createChatMembershipProjection() {
  let held: Record<string, MembershipParts> = {}
  const partsOf = memoizeByReference((chat: ChatItem, directory: IdentityDirectorySnapshot) => {
    const peer = chat.peer_user_id
    return replaceEqualDeep(held[chat.id], { peer: chat.kind === 'dm' && peer && directory[peer]?.type === 'agent' ? peer : null })
  })
  let result = { agentIds: [] as string[] }
  return (chats: readonly ChatItem[], directory: IdentityDirectorySnapshot) => {
    const next = Object.fromEntries(chats.map(chat => [chat.id, partsOf(chat, directory)]))
    if (replaceEqualDeep(held, next) !== held) {
      held = next
      const parts = Object.values(next)
      result = { agentIds: parts.flatMap(part => part.peer ?? []).sort() }
    }
    return result
  }
}
