/** A chat's kind never changes: the list says it for every chat it writes (`writeChatRows`), so it is answered here. */
const kinds = new Map<string, string>()
export function noteChatKinds(chats: readonly { id: string; kind: string }[]): void {
  for (const chat of chats) kinds.set(chat.id, chat.kind)
}
export function knownChatKind(chatId: string): string | undefined { return kinds.get(chatId) }
