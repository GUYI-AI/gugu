import type { MessageSenderTarget } from '@gugu/session-chat-ui'
import { followLink, openLinkTarget, type SenderFile } from '../guguLinks'
import { notify } from '../notices'

/** A path in a message is on its sender's machine: it opens in that agent's task, where the path means something. */
export function openSenderFile(userId: string, sourceChatId: string | undefined, file: SenderFile): void {
  void openLinkTarget({ kind: 'sender', userId, ...(sourceChatId ? { sourceChatId } : {}), file }).catch((error: unknown) => notify({ tier: 'error', title: error instanceof Error ? error.message : String(error) }))
}

/** The existing shell opens groups/messages, sessions and private peers; `beside` (a Ctrl/Cmd-click) a peer's 1:1 beside. */
export function openMessageSender(target: MessageSenderTarget, beside = false): void {
  if (target.kind !== 'sender') { followLink(target); return }
  void openLinkTarget(beside ? { ...target, beside: true } : target).catch((error: unknown) => notify({ tier: 'error', title: error instanceof Error ? error.message : String(error) }))
}

/** The 1:1 with a person, as their 「发消息」 opens it; a chat that cannot be opened is said in a notice. */
export function openPersonChat(userId: string): void {
  openMessageSender({ kind: 'sender', userId })
}
