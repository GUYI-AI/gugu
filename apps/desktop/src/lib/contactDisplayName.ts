import type { ContactUser } from '@gugu/core/shared/types/contacts'

/** What I see someone called: my alias for them, else `name`. For what only I read: ❌ in anything sent, copied or shared. */
export function shownAs(name: string, alias: string | null | undefined): string {
  return alias?.trim() || name
}

export function displayName(contact: ContactUser): string {
  return shownAs(contact.display_name, contact.alias)
}
