import { agentChatIn, useChatSummariesSelect } from '@/lib/chatSummariesBridge'
import { useConversationSessionSummary } from './useConversationSessionSummary'

/** Sidebar selection follows the visible task workspace, including its browser and App tabs. */
export function useNativeConversationChat(sessionId: string | undefined): string | null {
  const agentId = useConversationSessionSummary(sessionId, undefined, (summary) => summary?.agent?.userId)
  return useChatSummariesSelect((chats) => agentId ? agentChatIn(chats, agentId)?.chatId ?? null : null)
}
