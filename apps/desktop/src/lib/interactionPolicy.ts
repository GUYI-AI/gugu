import { useSyncExternalStore } from 'react'

export type MessageOperation = { label: string; run: () => void }
export type InteractionPolicy = {
  accountId: string
  preview: 'full' | 'sender' | 'hidden'
  compactAttribution: boolean
  exportRoster: MessageOperation['label']
  exportGroup: (id: string) => void
  messageActions: (message: { id: string; chat_id: string; content: string | null; content_type: string; edited_at?: string | null; created_at: string }) =>
    { change?: MessageOperation }
  /** The organization records the files this person keeps (`tellFileSaved`). */
  recordsSaves?: true
  refuseCopy?: () => string
  refuseDownload?: () => boolean
  checkDownload?: (filename:string, message:string|null, item:string|null) => Promise<boolean>
  checkSend?: (chat: string, text: string, file: boolean) => Promise<boolean>
  checkLink?: (hostname: string, external: boolean) => Promise<boolean>
}
let active: InteractionPolicy | undefined
const listeners = new Set<() => void>()
function publish(policy: InteractionPolicy | undefined) {
  active = policy
  for (const refresh of listeners) refresh()
}
export function installInteractionPolicy(policy: InteractionPolicy) {
  publish(policy)
  return () => { if (active === policy) publish(undefined) }
}
function subscribe(refresh: () => void) {
  listeners.add(refresh)
  return () => { listeners.delete(refresh) }
}
export const currentInteractionPolicy = () => active
export const useInteractionPolicy = () => useSyncExternalStore(subscribe, currentInteractionPolicy, () => undefined)

/** Allow a policy to delay an opener. Its answer leaves with the account that asked. */
export function checkedLink(url: string, external: boolean, open: () => void) {
  const policy = active
  if (!policy?.checkLink) { open(); return }
  void policy.checkLink(new URL(url).hostname, external).then(ok => { if (ok && policy === active) open() })
}
