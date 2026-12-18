import type { ContactUser } from '@gugu/core/shared/types/contacts'

export function displayName(contact: ContactUser): string {
  return contact.alias?.trim() || contact.display_name
}
