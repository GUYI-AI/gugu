import type { ChatItem } from '@gugu/core/shared/types/chat'
import { replica, replicaAccount, valueOf } from '../replica'
import { noteConversationGroup } from '../conversationChannel'
import { chatDb } from '../supabase'

// The inbox contains joined conversations. An open topic also has an identity when the reader
// belongs to its source group. Read that identity under the viewer's RLS without publishing an inbox row.
export const readableTopic = replica({
  name: 'readableTopic',
  scope: 'account',
  networkRead: async ({ signal }, _owner: string, chatId: string): Promise<ChatItem | null> => {
    const query = chatDb.from('chats')
      .select('id, public_id, name, created_at, last_message_at, next_message_seq, pinned_message_id, source_chat_id, source_message_id')
      .eq('kind', 'topic').eq('status', 'active').abortSignal(signal)
    const { data, error } = await (/^\d+$/.test(chatId) ? query.eq('public_id', Number(chatId)) : query.eq('id', chatId)).maybeSingle()
    if (error) throw new Error(error.message)
    return data && {
      ...data, name: data.name ?? '', kind: 'topic', status: 'active',
      last_message_preview: null, last_read_seq: 0, first_unread: null, calls: 0, first_call: null,
    }
  },
})

// @@@head-gaps - a topic read without a seat is kept by its group's head channel: a gap there owes its line a read. Its
// group is told once it is held (a line attached before hears it here, one attached after looks it up), by its own id: one
// read by its public id is held under its id too.
readableTopic.subscribe([], ({ args: [asked], reading }) => {
  const topic = valueOf(reading), viewer = replicaAccount().id
  if (!topic || !viewer) return
  if (asked !== topic.id) readableTopic.set([topic.id], topic)
  else if (topic.source_chat_id) noteConversationGroup(viewer, topic.id, topic.source_chat_id)
})
