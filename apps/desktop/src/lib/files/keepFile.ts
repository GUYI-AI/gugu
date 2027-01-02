import type { KeptFile, Keeping } from '../../../shared/keeping'
import { currentInteractionPolicy } from '../interactionPolicy'
import { tellFileSaved } from '../fileAccess'
import { getRendererSession } from '../sessionPublication'

/** Recorded for the account that read the file (@@@kept-by); once another is the one here, dropped. */
function record(files: readonly KeptFile[]): void {
  const here = getRendererSession()?.user.id
  for (const file of files) if (file.ref && file.actor.accountId === here) tellFileSaved(file.ref, file.actor)
}

/** Whether the team lets this person put these files outside gugu; the policy says why when it does not. */
export async function mayKeep(files: readonly KeptFile[]): Promise<boolean> {
  const policy = currentInteractionPolicy()
  if (policy?.refuseDownload?.()) return false
  if (!policy?.checkDownload) return true
  for (const { ref, name } of files) {
    if (!await policy.checkDownload(name, ref && 'message_id' in ref ? ref.message_id : null, ref && 'item_id' in ref ? ref.item_id : null) || policy !== currentInteractionPolicy()) return false
  }
  return true
}

/** The window's one way out (@@@keeping): asked first, said after. `saved: false`: refused, or the person cancelled. */
export async function keepFile<R extends { saved: boolean }>(files: readonly KeptFile[], run: (leave: Keeping) => Promise<R>): Promise<R | { saved: false }> {
  if (!await mayKeep(files)) return { saved: false }
  const result = await run({} as Keeping)
  if (result.saved) record(files)
  return result
}

// The desktop's main saves from its own menus and for an App (`keepInWindow`): it asks here and says here.
const main = globalThis.window?.electronAPI
main?.eventOn?.('files:may-keep', data => {
  const { id, files } = data as { id: string; files: KeptFile[] }
  void mayKeep(files).catch(() => false).then(ok => main.eventSend('files:may-keep:answer', { id, ok }))
})
main?.eventOn?.('files:saved', data => record((data as { files: KeptFile[] }).files))
