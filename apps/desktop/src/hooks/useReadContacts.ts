import { contactAliases, friends } from '@/lib/contactsReplicas'
import { ownedAgents } from '@/lib/ownedAgents'
import { useReplica } from '@/lib/replica'

/**
 * @@@contacts-read-on-show — a surface that lists my contacts (friends and my agents, by the names I gave them) reads them
 * while it is `shown`, and takes them from the contacts store as every other. Read once a run: the account log tells of
 * each change after. A surface about one person asks `useContact`.
 */
export function useReadContacts(shown = true): void {
  useReplica(friends, shown ? [] : null)
  useReplica(ownedAgents, shown ? [] : null)
  useReplica(contactAliases, shown ? [] : null)
}
