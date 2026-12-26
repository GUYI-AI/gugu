import { useEffect } from 'react'
import { useChatStoreReader } from '../store/chatContext'
import { notify, withdrawNotice, type TransientNoticeSpec } from './notices'

type ReadStore = ReturnType<typeof useChatStoreReader>
/** Built for the store that is up: putting the words back goes into it, not into the one they were sent from. */
type Unsent = (readStore: ReadStore, drop: () => void) => TransientNoticeSpec
// One per account, outside the chat store: a switch of accounts builds that store anew.
const held = new Map<string, Map<string, Unsent>>()
let shown: { account: string; read: ReadStore } | null = null

function raise(account: string, key: string, unsent: Unsent) {
  if (shown?.account !== account) return
  const drop = () => { held.get(account)?.delete(key) }
  notify({ ...unsent(shown.read, drop), onDismiss: drop, key })
}

/** What a failed send could not put back, in memory until put back or closed: up only while the account that wrote it is. */
export function holdUnsent(account: string, key: string, unsent: Unsent) {
  held.set(account, (held.get(account) ?? new Map<string, Unsent>()).set(key, unsent))
  raise(account, key, unsent)
}

export function useUnsentNotices(account: string) {
  const read = useChatStoreReader()
  useEffect(() => {
    shown = { account, read }
    held.get(account)?.forEach((unsent, key) => raise(account, key, unsent))
    return () => { shown = null; held.get(account)?.forEach((_, key) => withdrawNotice(key)) }
  }, [account, read])
}
