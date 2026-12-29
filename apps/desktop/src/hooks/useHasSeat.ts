import type { ChatItem } from '@gugu/core/shared/types/chat'
import { useRosters } from '../lib/rosterChanges'
import { useAuth } from '../store/auth'
import { useChatStoreSelect } from '../store/chatContext'

/** Whether the reader is in this conversation. Only a topic can be read without a seat (by its source group's members).
 *  The list holds joined conversations, and the roster answers for one this device has hidden; until either says yes, no. */
export function useHasSeat(chat: ChatItem): boolean {
  const topic = chat.kind === 'topic'
  const listed = useChatStoreSelect((store) => store.chats.some((row) => row.id === chat.id))
  const members = useRosters(topic ? [chat.id] : [])[chat.id]
  const me = useAuth().user?.id
  return !topic || listed || (!!me && !!members?.includes(me))
}
