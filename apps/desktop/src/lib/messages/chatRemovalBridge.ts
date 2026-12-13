import { replicaAccount } from '../replica'
import { rendererLogger } from '../log'

type RemovalFacts = { accountId: string; isRemoved: (chatId: string) => boolean; readRestored?: (chatIds: readonly string[]) => Promise<void> }
const KEY = '__GUGU_CHAT_REMOVAL_FACTS__'
const EVENT = 'gugu:chat-removal-facts'
const state = () => window as unknown as Record<string, RemovalFacts | undefined>

/** What left my list for good, as its cell table has it (lib/sync/accountList.ts); being absent from the drawn list says nothing. */
export function publishChatRemovalFacts(accountId: string, isRemoved: RemovalFacts['isRemoved'], readRestored?: RemovalFacts['readRestored']): void {
  state()[KEY] = { accountId, isRemoved, readRestored }
  window.dispatchEvent(new Event(EVENT))
}

export function clearChatRemovalFacts(): void { delete state()[KEY] }

/** Screen and parked groups supply their own ids; no second list or tombstone cache. */
export function subscribeChatRemovals(candidates: () => readonly string[], remove: (chatId: string) => void, restored: () => readonly string[] = candidates): () => void {
  const check = () => {
    const accountId = replicaAccount().id
    const facts = state()[KEY]
    if (!facts || facts.accountId !== accountId) return
    for (const id of candidates()) if (facts.isRemoved(id)) remove(id)
    void facts.readRestored?.(restored()).catch(error => rendererLogger('chat/layout-removal').error({ error, accountId }, 'restored layout membership read failed; layout retained'))
  }
  window.addEventListener(EVENT, check)
  check()
  return () => window.removeEventListener(EVENT, check)
}
