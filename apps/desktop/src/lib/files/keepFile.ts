import type { FileActor } from '@gugu/core/shared/fileResolver'
import type { KeptFile, Keeping } from '../../../shared/keeping'
import { currentInteractionPolicy } from '../interactionPolicy'
import { tellFileSaved } from '../fileAccess'
import { getRendererSession } from '../sessionPublication'

/** @@@kept-by - A save can end after another account signed in here, so whose it is, is fixed when it starts. */
function startedBy(): FileActor | undefined {
  const id = getRendererSession()?.user.id
  return id ? { accountId: id, actorId: id } : undefined
}

/** Recorded for whoever started it; once that account is no longer the one here, dropped. */
function record(files: readonly KeptFile[], by: FileActor | undefined): void {
  const here = getRendererSession()?.user.id
  for (const { ref, actor = by } of files) if (ref && actor && actor.accountId === here) tellFileSaved(ref, actor)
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
  const by = startedBy()
  if (!await mayKeep(files)) return { saved: false }
  const result = await run({} as Keeping)
  if (result.saved) record(files, by)
  return result
}

// The desktop's main saves from its own menus and for an App (`keepInWindow`): it asks here and says here.
const main = globalThis.window?.electronAPI
main?.eventOn?.('files:may-keep', data => {
  const { id, files } = data as { id: string; files: KeptFile[] }
  const by = startedBy()
  void mayKeep(files).catch(() => false).then(ok => main.eventSend('files:may-keep:answer', { id, ok, by }))
})
main?.eventOn?.('files:saved', data => {
  const { files, by } = data as { files: KeptFile[]; by?: FileActor }
  record(files, by)
})
