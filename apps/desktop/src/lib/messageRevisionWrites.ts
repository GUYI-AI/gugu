import type { ImMessageBatch, ImMessageWrite } from '../session/shared/core/im-messages'
import type { AccountRevisionOperation } from './accountRevisionRuntime'
import { readMemberRosterRevision, readRevisionResourceKey } from './accountRevisionCoordinator'
import { entityKey, membershipId, splitMembershipId, type ProjectionCache } from './chatProjectionAlgebra'

/** Parse server facts directly, before any IndexedDB delivery-queue or cursor commit. */
export function messageRevisionWrites(accountId: string, operations: readonly AccountRevisionOperation[], throughRevision: string): ImMessageBatch {
  return { writes: [], throughRevision, revisions: operations.map(operation => {
    const writes: ImMessageWrite[] = []
    // Messages reach the store from the conversation channels (chat:<id>); the account says only what changes access.
    if (operation.event === 'chat_members_changed') {
      const member = readMemberRosterRevision(operation.payload)
      if (member.memberId === accountId) writes.push({ type: 'chatAccess', access: {
        chatId: member.chatId, ownMember: !member.left, membershipRevoked: member.left,
      } })
    } else if (operation.event === 'chat_changed' && (operation.payload as { tombstone?: unknown } | null)?.tombstone === true) {
      writes.push({ type: 'deleteChat', chatId: readRevisionResourceKey(operation.payload, 'chat_changed').chatId })
    }
    return { revision: operation.revision, writes }
  }) }
}

/**
 * Access facts of the chats these keys name (a chat row, or my own membership row), read from authoritative cells,
 * including known null memberships; never infer access from list absence.
 */
export function messageAccessWrites(cells: ProjectionCache, accountId: string, keys: Iterable<string>): ImMessageWrite[] {
  const chatIds = new Set<string>()
  for (const key of keys) {
    if (key.startsWith('chat:')) chatIds.add(key.slice('chat:'.length))
    else if (key.startsWith('membership:')) {
      const { chatId, userId } = splitMembershipId(key.slice('membership:'.length))
      if (userId === accountId) chatIds.add(chatId)
    }
  }
  const writes: ImMessageWrite[] = []
  for (const chatId of chatIds) {
    const cell = cells.get(entityKey('chat', chatId))
    if (!cell?.value) continue
    const chat = cell.value as unknown as { id: string; source_chat_id?: string | null; status?: string }
    const member = cells.get(entityKey('membership', membershipId(chat.id, accountId)))
    writes.push({ type: 'chatAccess', access: { chatId: chat.id, sourceChatId: chat.source_chat_id ?? null,
      archived: chat.status === 'archived', revision: cell.stamp } })
    if (member) writes.push({ type: 'chatAccess', access: { chatId: chat.id,
      ownMember: member.value !== null, revision: member.stamp,
      clearedAt: (member.value as { conversation_cleared_at?: string | null } | null)?.conversation_cleared_at } })
  }
  return writes
}
