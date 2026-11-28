import type { ChatItem } from '@gugu/core/shared/types/chat'
import type { AssistantShellSnapshot } from './assistantShellBridge'

/** The dedicated assistant DM; groups the assistant is in remain visible. */
export function isDuplicateAssistantChat(
  chat: Pick<ChatItem, 'id' | 'kind' | 'peer_user_id'>,
  shell: AssistantShellSnapshot | null,
): boolean {
  if (shell?.assistantState !== 'found' || !shell.assistant) return false
  return chat.kind === 'dm' && chat.peer_user_id === shell.assistant.id && chat.id === shell.chatId
}
