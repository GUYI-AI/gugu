// #2548 The groups this account's chat list has read as archived (a dissolved group: its status is archived). The chat
// list drops such a group's conversation the moment it reads that status; whatever lists the group from another source
// asks here, so it does not show the group as a row that is merely not a conversation yet. The one list's project rows
// come from the account project list, which reads the dissolve on its own a moment later (or never, if that read fails).
//
// Only facts told are written: my list's word on the group (the server's out 'archived', or the group listed again;
// sync/accountList), and the group admin's answer to this account archiving it. One per account: the account list clears
// it when it stops.

// Shell and session UI are separate bundles in one document. Share the account's existing read, not a second cache.
type GroupReads = { read: ReadonlySet<string>; listeners: Set<() => void> }
const state = (globalThis as { __GUGU_ARCHIVED_GROUPS__?: GroupReads }).__GUGU_ARCHIVED_GROUPS__ ??=
  { read: new Set<string>(), listeners: new Set<() => void>() }

function replace(next: ReadonlySet<string>): void {
  state.read = next
  for (const listener of state.listeners) listener()
}

/** The chat list read this group's status: archived or not. Notifies only on a change. */
export function noteGroupArchived(chatId: string, archived: boolean): void {
  if (state.read.has(chatId) === archived) return
  const next = new Set(state.read)
  if (archived) next.add(chatId)
  else next.delete(chatId)
  replace(next)
}

/** Another account, or none: nothing read for the previous one applies. */
export function forgetArchivedGroups(): void {
  if (state.read.size > 0) replace(new Set())
}

export function readArchivedGroups(): ReadonlySet<string> {
  return state.read
}

export function subscribeArchivedGroups(listener: () => void): () => void {
  state.listeners.add(listener)
  return () => {
    state.listeners.delete(listener)
  }
}
