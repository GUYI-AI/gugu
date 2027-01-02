import type { ChatFile, Keeping } from '../../../shared/keeping'
import { currentInteractionPolicy } from '../interactionPolicy'
import { tellFileSaved } from '../fileAccess'

/** Whether the team lets this person put these files outside gugu; the policy says why when it does not. */
export async function mayKeep(files: readonly ChatFile[]): Promise<boolean> {
  const policy = currentInteractionPolicy()
  if (policy?.refuseDownload?.()) return false
  if (!policy?.checkDownload) return true
  for (const { ref, name } of files) {
    if (!await policy.checkDownload(name, 'message_id' in ref ? ref.message_id : null, 'item_id' in ref ? ref.item_id : null) || policy !== currentInteractionPolicy()) return false
  }
  return true
}

/** The window's one way out (@@@keeping): asked first, said after. `saved: false`: refused, or the person cancelled. */
export async function keepFile<R extends { saved: boolean }>(files: readonly ChatFile[], run: (leave: Keeping) => Promise<R>): Promise<R | { saved: false }> {
  if (!await mayKeep(files)) return { saved: false }
  const result = await run({} as Keeping)
  if (result.saved) for (const file of files) tellFileSaved(file.ref, file.actor)
  return result
}

// The desktop's main saves from its own menus and for an App (`keepInWindow`): it asks here and says here.
const main = globalThis.window?.electronAPI
main?.eventOn?.('files:may-keep', data => {
  const { id, files } = data as { id: string; files: ChatFile[] }
  void mayKeep(files).catch(() => false).then(ok => main.eventSend('files:may-keep:answer', { id, ok }))
})
main?.eventOn?.('files:saved', data => { for (const file of (data as { files: ChatFile[] }).files) tellFileSaved(file.ref, file.actor) })
