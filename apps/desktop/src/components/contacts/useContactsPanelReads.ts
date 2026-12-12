import { useMemo } from 'react'
import { useReadContacts } from '@/hooks/useReadContacts'
import { contactGroups } from '@/lib/contactsReplicas'
import { useReplica } from '@/lib/replica'
import { useRosters } from '@/lib/rosterChanges'
import { useSharedGroupAgents } from '@/store/sharedGroupAgents'
import type { ContactGroupChat } from '@gugu/core/shared/types/contacts'

/** What the contacts panel reads while it shows: my contacts and their groups, the rosters of my groups, and the agents
 * met in them. Nothing of it is read before the panel opens. */
export function useContactsPanelReads(groupChats: readonly ContactGroupChat[]) {
  useReadContacts()
  useReplica(contactGroups, [])
  const rosterIds = useRosters(useMemo(() => groupChats.map((group) => group.id), [groupChats]))
  const sharedGroupAgents = useSharedGroupAgents(true)
  return { rosterIds, sharedGroupAgents }
}
