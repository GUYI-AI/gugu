import { useEffect, useMemo, type ReactNode } from 'react'
import { useCapability } from '@/lib/installationCapabilities'
import { useReplica, valueOf } from '@/lib/replica'
import { useChatStore } from '@/store/chatContext'
import { support } from './supportApi'
import { SupportContext } from './supportContext'

export function SupportProvider({ active, children }: { active: boolean; children: ReactNode }) {
  const offered = useCapability('support')
  const { chats } = useChatStore('chats')
  const enabled = active && offered
  const reading = useReplica(support, enabled ? [] : null)
  const known = enabled ? valueOf(reading) : null
  const failed = reading.state === 'value' && !!reading.error
  const customer = useMemo(() => failed && known ? { ...known, questions: [] } : known, [known, failed])
  // An intake creates the DM asynchronously. A new row for this peer tells us to ask again,
  // but only the account's answer can identify a conversation or a pending question.
  const dm = customer && chats.find(chat => chat.kind === 'dm' && chat.peer_user_id === customer.serviceId)
  const chatId = dm?.id
  const next = dm?.next_message_seq
  useEffect(() => {
    if (chatId) void support.refresh()
  }, [chatId, next])
  return <SupportContext.Provider value={customer ?? null}>{children}</SupportContext.Provider>
}
