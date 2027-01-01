import { useMemo } from 'react'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { useAuth } from '../store/auth'
import { useContactsStore } from '../store/contactsContext'
import { compareByRecentActivity } from '@gugu/core/shared/ui/chatModels'
import { useAgentActivityMs } from '@/hooks/useAgentActivityMs'
import { useReadContacts } from '@/hooks/useReadContacts'

/** 自己名下的 agent,按智能体的那一种次序(compareByRecentActivity);`shown: false` = 没人看:不读,也不登记它们的状态。 */
export function useOwnedAgents(shown = true): ContactUser[] {
  const { user } = useAuth()
  useReadContacts(shown)
  const { contacts } = useContactsStore()
  const owned = useMemo(
    () => (shown ? contacts : []).filter((contact) => contact.type === 'agent' && user?.id && contact.owner_user_id === user.id),
    [shown, contacts, user?.id],
  )
  const byId = useMemo(() => Object.fromEntries(owned.map((agent) => [agent.id, agent])), [owned])
  const activityMs = useAgentActivityMs(useMemo(() => owned.map((agent) => agent.id), [owned]), byId)
  return useMemo(() => [...owned].sort((a, b) => compareByRecentActivity({ id: a.id, activityMs: activityMs(a.id) }, { id: b.id, activityMs: activityMs(b.id) })), [owned, activityMs])
}
