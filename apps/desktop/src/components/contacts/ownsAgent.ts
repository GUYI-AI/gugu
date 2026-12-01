/** Its owner may change an agent's name and face; one shared with them, or removed, they only see. */
export const ownsAgent = (viewerId: string | null | undefined, ownerUserId: string | null | undefined, removed = false) =>
  !!viewerId && ownerUserId === viewerId && !removed
