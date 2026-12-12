import { messageForUser } from '@/lib/userFacingError';
import { agentChatOf, pinChatRow } from '@/lib/chatSummariesBridge';
import { sessionAgentBindings } from '@renderer/features/sessions/stores/session-agent-bindings';
import { toast } from '@renderer/lib/hooks/use-toast';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { log } from '@renderer/utils/logger';
/**
 * 置顶 acts on the row this session shows as in the left list (session/renderer/lib/session-menu.ts `SessionMenuPin`): an
 * agent's task shows only as its agent's chat-list row, so it is pinned among the conversations (the chat's pin); a task
 * without an agent is pinned as itself (the session's pin).
 * Every session menu reads it here, so 置顶 in the tab and in the chat list are one state.
 */
type RowPin = { pinned: boolean; setPinned: (pinned: boolean) => void };
/** Which row 置顶 acts on. A chat-list row is already a row of the left list: 固定到左侧栏 has nothing to add there. */
type RowPinned = RowPin & { row: 'session' | 'chat' };

/** `session` = the session's own pin and how the caller writes it (its store), used when the row is the session's. */
export function rowPinOf(sessionId: string, session: RowPin): RowPinned {
  const agentUserId = sessionAgentBindings.bindingFor(sessionId)?.agentUserId;
  const chat = agentUserId ? agentChatOf(agentUserId) : null;
  if (chat) {
    return {
      row: 'chat',
      pinned: chat.summary.pinned === true,
      setPinned: (pinned) => void pinChatRow(chat.chatId, pinned).catch((error: unknown) => {
        log.error('[session-menu] pin chat row failed', { sessionId, chatId: chat.chatId, error: String(error) });
        toast({ title: translateSessionMessage('session.pinFailed'), description: messageForUser(error), variant: 'destructive' });
      }),
    };
  }
  return { ...session, row: 'session' };
}
