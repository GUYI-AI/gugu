import { useReadContacts } from '@/hooks/useReadContacts'
import { useGroupMemberships } from './groupMemberships'
import { useSharedGroupAgents } from '@/store/sharedGroupAgents'
import type { ContactGroupChat } from '@gugu/core/shared/types/contacts'

/** What the contacts panel reads while it shows: my contacts, the rosters of my groups, and the agents
 * met in them. Nothing of it is read before the panel opens. */
export function useContactsPanelReads(groupChats: readonly ContactGroupChat[]) {
  useReadContacts()
  const memberships = useGroupMemberships(groupChats)
  const sharedGroupAgents = useSharedGroupAgents(true)
  return { memberships, sharedGroupAgents }
}
