import type { ContactUser } from '@gugu/core/shared/types/contacts'

/** Friends and the human address book share the same people-only boundary. */
export function peopleContacts(contacts: readonly ContactUser[]): ContactUser[] {
  return contacts.filter(contact => contact.type !== 'agent')
}

/**
 * The contacts page lists my own agents only. Somebody else's agent stays reachable inside the groups it is in
 * (member lists, profile cards, pickers); on the contacts page it had no action of its own.
 */
export function myAgents(contacts: readonly ContactUser[], myId: string | null | undefined): ContactUser[] {
  return contacts.filter((contact) => contact.type === 'agent' && (!myId || !contact.owner_user_id || contact.owner_user_id === myId))
}
