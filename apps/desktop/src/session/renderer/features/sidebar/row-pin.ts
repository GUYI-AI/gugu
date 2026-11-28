import { messageForUser } from '@/lib/userFacingError';
import { agentChatOf, pinChatRow } from '@/lib/chatSummariesBridge';
import { sessionAgentBindings } from '@renderer/features/sessions/stores/session-agent-bindings';
import { toast } from '@renderer/lib/hooks/use-toast';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { log } from '@renderer/utils/logger';
/**
 * 置顶 acts on the row this session shows as in the left list (session/shared/session-menu.ts `SessionMenuPin`): a task
 * whose agent has a chat-list row is pinned among the conversations (the chat's pin); one with no identity yet has only
 * its own row (the session's pin). Every session menu reads it here, so 置顶 in the tab and in the chat list are one state.
 */
export type RowPin = { pinned: boolean; setPinned: (pinned: boolean) => void };
/** `session` = the session's own pin and how the caller writes it (its store), used when the row is the session's. */
export function rowPinOf(sessionId: string, session: RowPin): RowPin {
  const agentUserId = sessionAgentBindings.bindingFor(sessionId)?.agentUserId;
  const chat = agentUserId ? agentChatOf(agentUserId) : null;
  if (chat) {
    return {
      pinned: chat.summary.pinned === true,
      setPinned: (pinned) => void pinChatRow(chat.chatId, pinned).catch((error: unknown) => {
        log.error('[session-menu] pin chat row failed', { sessionId, chatId: chat.chatId, error: String(error) });
        toast({ title: translateSessionMessage('task.pinFailed'), description: messageForUser(error), variant: 'destructive' });
      }),
    };
  }
  return session;
}
