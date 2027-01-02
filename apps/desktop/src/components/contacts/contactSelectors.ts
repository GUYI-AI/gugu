import type { ContactUser } from '@gugu/core/shared/types/contacts'

/** Friends and the human address book share the same people-only boundary. */
export function peopleContacts(contacts: readonly ContactUser[]): ContactUser[] {
  return contacts.filter(contact => contact.type !== 'agent')
}

/** Private groups require confirmed ownership even while the device list is still resolving. */
export function ownedAgents(contacts: readonly ContactUser[], owner: string | null | undefined): ContactUser[] {
  return owner ? contacts.filter(contact => contact.type === 'agent' && contact.owner_user_id === owner) : []
}

/**
 * The contacts page lists my own agents only. Somebody else's agent stays reachable inside the groups it is in
 * (member lists, profile cards, pickers); on the contacts page it had no action of its own.
 */
export function myAgents(contacts: readonly ContactUser[], myId: string | null | undefined): ContactUser[] {
  return contacts.filter((contact) => contact.type === 'agent' && (!myId || !contact.owner_user_id || contact.owner_user_id === myId))
}
