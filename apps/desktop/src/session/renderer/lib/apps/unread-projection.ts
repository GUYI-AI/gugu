import type { ChatItem } from '@gugu/core/shared/types/chat';
import { chatHasUnread } from '@gugu/core/shared/ui/chatModels';
import type { StoredUnreadBinding } from '@shared/extensions/unread-binding';

/** A projection of the original read source. Unknown is not a verified zero. */
export function conversationUnreadProjection(input: {
  ownerId: string | null;
  binding: StoredUnreadBinding | null | undefined;
  name: string;
  chats: readonly (Pick<ChatItem, 'first_unread' | 'calls'> & { id: string })[];
}): boolean | null {
  const { ownerId, binding, name, chats } = input;
  if (!ownerId || !binding || binding.ownerId !== ownerId || binding.name !== name) return null;
  const source = chats.find(chat => chat.id === binding.chatId);
  if (!source) return null;
  return chatHasUnread(source);
}
