/** Whose agent a contact or identity is: the one place "my agent" and "someone else's agent" are answered (gugu-dev#2277). */
type Owned = { type?: string | null; owner_user_id?: string | null } | null | undefined

/** An agent this person owns. */
export function isOwnedAgent(contact: Owned, ownerId: string | null | undefined): boolean {
  return !!ownerId && contact?.type === 'agent' && contact.owner_user_id === ownerId
}

/** An agent someone else owns. An agent with no owner is neither this person's nor someone else's. */
export function isOthersAgent(contact: Owned, ownerId: string | null | undefined): boolean {
  return contact?.type === 'agent' && !!contact.owner_user_id && contact.owner_user_id !== ownerId
}
