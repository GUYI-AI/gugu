import { useSyncExternalStore } from 'react'

// A declared attachment's bytes arrived (or were refused) after its message, counted per message for this account's run:
// - `local`: this device's own copy of a file it is sending became readable (attachmentUploads);
// - `account`: the server says the bytes arrived (message_file_changed, a durable account revision, replayed after being
//   offline). An open conversation's bubble does not listen to it: its row comes again on chat:<id> with the file's new
//   state (file_metadata). A reader drawn outside a conversation (a task's transcript) waits for either.
// None of them asks on a timer.
const local = new Map<string, number>()
const any = new Map<string, number>()
const listeners = new Set<() => void>()
// The account's revisions were skipped (a whole read replaced a replay the server no longer holds, @@@page-catch-up): any waiting file may have changed.
let skipped = 0

export function noteAttachmentChanged(messageId: string, from: 'local' | 'account'): void {
  if (from === 'local') local.set(messageId, (local.get(messageId) ?? 0) + 1)
  any.set(messageId, (any.get(messageId) ?? 0) + 1)
  for (const listener of listeners) listener()
}

/** The account skipped its revisions: every reader waiting on a file reads it again (and waits again if it is still coming). */
export function noteAttachmentChangesSkipped(): void {
  skipped += 1
  for (const listener of listeners) listener()
}

/** How many times this device's copy of this message's file changed since the run began: 0 means none. */
export function attachmentChangeCount(messageId: string | undefined): number {
  return messageId ? local.get(messageId) ?? 0 : 0
}

/** The next time this message's file changes, either way: a reader drawn outside React (a task's transcript) reads it again then. */
export function nextAttachmentChange(messageId: string): Promise<void> {
  const seen = any.get(messageId) ?? 0
  const seenSkipped = skipped
  return new Promise(resolve => {
    const listener = () => { if ((any.get(messageId) ?? 0) !== seen || skipped !== seenSkipped) { listeners.delete(listener); resolve() } }
    listeners.add(listener)
  })
}

export function useAttachmentChange(messageId: string | undefined): number {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener) } }, () => attachmentChangeCount(messageId))
}
