import type { ChatItem } from '@gugu/core/shared/types/chat'
import { noteGroupArchived } from '../lib/archivedGroupsRead'
import { chatService } from '../lib/chat'
import { topicService } from '../lib/topics'

/** Publish only a confirmed dissolution for this account, before the chat leaves its projection. */
export async function archiveConversation(id: string, kind: ChatItem['kind'] | undefined, scope: { readonly disposed: boolean }) {
  if (kind === 'topic') await topicService.archiveTopic(id)
  else await chatService.archiveChat(id)
  if (scope.disposed) return false
  if (kind === 'group') noteGroupArchived(id, true)
  return true
}
