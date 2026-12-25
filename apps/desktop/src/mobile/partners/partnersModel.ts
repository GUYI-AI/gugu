import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { groupContacts } from '@/lib/contactsListSort'
import { peopleContacts } from '@/components/contacts/contactSelectors'

/** 朋友只列加过的人,与桌面通讯录同一个 people-only selector。按读音排。 */
export function partnerFriends(contacts: readonly ContactUser[]): ContactUser[] {
  const byId = new Map(peopleContacts(contacts).map(contact => [contact.id, contact]))
  return groupContacts([...byId.values()]).flatMap((section) => section.items)
}
