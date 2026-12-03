import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { applyConversationHides, conversationHideMark, liveConversationHides, type LocalConversationHides } from '@gugu/core/shared/ui/chatModels'

const storageKey = (accountId: string) => `conversation-hides:${accountId}`

function readHides(accountId: string | null): LocalConversationHides {
  if (!accountId) return {}
  const raw = localStorage.getItem(storageKey(accountId))
  if (raw === null) return {}
  const parsed: unknown = JSON.parse(raw)
  if (!parsed || typeof parsed !== 'object' || Object.values(parsed).some(mark => typeof mark !== 'string')) {
    throw new Error('Stored conversation hides are malformed')
  }
  return parsed as LocalConversationHides
}

function writeHides(accountId: string, hides: LocalConversationHides): void {
  if (Object.keys(hides).length === 0) localStorage.removeItem(storageKey(accountId))
  else localStorage.setItem(storageKey(accountId), JSON.stringify(hides))
}

/**
 * Hiding a list row lives on this device only (per account, in localStorage) and never reaches the server. A hidden row
 * comes back when it shows activity newer than what it showed when hidden (chatModels.liveConversationHides).
 */
export function useLocalConversationHiding(accountId: string | null, chats: readonly ChatItem[]) {
  const [held, setHeld] = useState(() => ({ accountId, hides: readHides(accountId) }))
  const hides = held.accountId === accountId ? held.hides : readHides(accountId)
  const live = useMemo(() => liveConversationHides(chats, hides), [chats, hides])
  useEffect(() => {
    if (!accountId || (held.accountId === accountId && live === held.hides)) return
    writeHides(accountId, live)
    setHeld({ accountId, hides: live })
  }, [accountId, held, live])
  const shown = useMemo(() => applyConversationHides(chats, live), [chats, live])
  const hideConversation = useCallback((chatId: string) => {
    if (!accountId) throw new Error('Not authenticated')
    const next = { ...live, [chatId]: conversationHideMark(chats, chatId) }
    writeHides(accountId, next)
    setHeld({ accountId, hides: next })
  }, [accountId, chats, live])
  return { chats: shown, hideConversation }
}
