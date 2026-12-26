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

/** What is known of an identity: its directory row or its member model, whichever the caller holds. */
type KnownIdentity = { type: string; ownerUserId?: string | null }

/**
 * @@@one-to-one — whether `id` has a 1:1 of mine: a person other than me, or one of my own agents (its task). Someone
 * else's agent has none (the server refuses that DM); nor do I with myself; an identity not known yet is not assumed to
 * have one. Every "open this identity's 1:1" (an avatar's Ctrl/Cmd-click, a name picked in search or Go to) asks this; the
 * rest open the identity's card.
 */
export function hasOneToOneOfMine(id: string, known: KnownIdentity | null | undefined, selfId: string | null | undefined): boolean {
  if (!known || !selfId || id === selfId) return false
  return known.type !== 'agent' || known.ownerUserId === selfId
}
