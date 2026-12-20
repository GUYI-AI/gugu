import { useEffect, useMemo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useCapability } from '@/lib/installationCapabilities'
import { replica, useReplica, valueOf } from '@/lib/replica'
import { dataClient } from '@/lib/supabase'
import { useChatStore } from '@/store/chatContext'
import { readCustomerSupport, type CustomerSupport } from './customerSupport'
import { SupportContext } from './supportContext'

const support = replica<[], CustomerSupport | null>({
  name: 'customerSupport',
  scope: 'account',
  networkRead: async ({ postgrest }) => {
    const { data, error } = await postgrest(dataClient.schema('support_dm').rpc('support_whoami'))
    if (error) throw new Error(error.message)
    return readCustomerSupport(data)
  },
  // Closing a question elsewhere need not add a message to this chat.
  refreshEvery: (state, error) => error || state?.questions.length ? 30_000 : false,
})

export function SupportProvider({ active, children }: { active: boolean; children: ReactNode }) {
  const offered = useCapability('support')
  const { t } = useTranslation('messaging')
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
  const value = useMemo(() => customer ? {
    customer, name: t('customerSupport.name'), reread: () => support.reread(),
  } : null, [customer, t])
  return <SupportContext.Provider value={value}>{children}</SupportContext.Provider>
}
