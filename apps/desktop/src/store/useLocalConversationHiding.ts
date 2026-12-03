import { useCallback, useEffect, useMemo } from 'react'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { applyConversationHides, conversationHideMark, liveConversationHides, type LocalConversationHides } from '@gugu/core/shared/ui/chatModels'
import { useSelect } from '../lib/selectStore'
import { clearViewState, readPanelEntries, takeLegacyLocalStorage, writeViewState, type ViewPanel } from '../lib/viewStateTable'
import { viewStateCache } from '../session/renderer/lib/stores/view-state-cache'

type Entry = { mark: string }
const hiddenOf = (accountId: string, chatId: string): ViewPanel => ({ conversation: chatId, panel: 'hidden', account: accountId })

// The server-side hide, its undo and clear-history of older versions kept their pending operations and notices in
// localStorage (`conversation-hide`, `conversation-clear`, `conversation-hide:…`, `conversation-hide-undo:…`); the server
// no longer has those operations. A development build kept device-local hides there too (`conversation-hides:<account>`),
// never released. Nothing to move: the keys just go.
takeLegacyLocalStorage((key) => /^conversation-(hide|hides|clear|hide-undo)(:|$)/.test(key), () => {})

function readHides(accountId: string | null): LocalConversationHides {
  const hides: Record<string, string> = {}
  if (!accountId) return hides
  for (const [chatId, entry] of readPanelEntries<Entry>('hidden', accountId)) if (typeof entry.mark === 'string') hides[chatId] = entry.mark
  return hides
}

/**
 * Hiding a list row lives on this device only: view state (lib/viewStateTable, panel `hidden`, capped in
 * view-state-models.ts; a conversation left or deleted takes its entry, forgetConversation) that never reaches the server.
 * A hidden row comes back when it shows activity newer than what it showed when hidden (chatModels.liveConversationHides).
 */
export function useLocalConversationHiding(accountId: string | null, chats: readonly ChatItem[]) {
  const hides = useSelect(viewStateCache.changes, () => readHides(accountId))
  const live = useMemo(() => liveConversationHides(chats, hides), [chats, hides])
  useEffect(() => {
    if (!accountId || live === hides) return
    for (const chatId of Object.keys(hides)) if (!(chatId in live)) clearViewState(hiddenOf(accountId, chatId))
  }, [accountId, hides, live])
  const shown = useMemo(() => applyConversationHides(chats, live), [chats, live])
  const hideConversation = useCallback((chatId: string) => {
    if (!accountId) throw new Error('Not authenticated')
    writeViewState<Entry>(hiddenOf(accountId, chatId), { mark: conversationHideMark(chats, chatId) })
  }, [accountId, chats])
  return { chats: shown, hideConversation }
}
