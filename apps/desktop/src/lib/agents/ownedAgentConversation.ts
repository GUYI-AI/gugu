import type { NativeComposerDraft } from '../nativeComposerHandoff'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import type { SessionDirectoryRow } from '@/session/renderer/lib/remote-sessions/session-directory'
import type { SessionpageAgentContext } from '../sessionpageAgentProjection'
import type { SenderFile } from '../guguLinks'
import { useSyncExternalStore } from 'react'

const ENTRY = '__GUGU_OWNED_AGENT_ENTRY__'
const CHANGED = 'gugu:owned-agent-entries'
export type OwnedAgentOpenReceipt = { resolve(): void; reject(error: unknown): void }
/** Where the agent's task opens instead of in front: `beside` what the screen view shows (a Ctrl/Cmd-click), or in a `window` of its own (a double-click). */
export type OwnedAgentPlace = 'beside' | 'window'
type Entry = { open(chatId: string | undefined, peerId?: string, draft?: string | NativeComposerDraft, sourceChatId?: string, purpose?: 'resource', receipt?: OwnedAgentOpenReceipt, file?: SenderFile, place?: OwnedAgentPlace): boolean; owns(peerId: string): boolean }
export function installOwnedAgentEntry(entry: Entry): () => void {
  const host = window as unknown as Record<string, unknown>
  host[ENTRY] = entry
  window.dispatchEvent(new Event(CHANGED))
  return () => { if (host[ENTRY] === entry) { delete host[ENTRY]; window.dispatchEvent(new Event(CHANGED)) } }
}
function entry(): Entry | undefined { return typeof window === 'undefined' ? undefined : (window as unknown as Record<string, Entry>)[ENTRY] }
/** `place`: beside what the screen view shows, or in a window of its own, as any session row's does (OwnedAgentPlace). */
export function openOwnedAgentEntry(chatId: string, peerId?: string, draft?: string | NativeComposerDraft, sourceChatId?: string, purpose?: 'resource', place?: OwnedAgentPlace): boolean { return entry()?.open(chatId, peerId, draft, sourceChatId, purpose, undefined, undefined, place) ?? false }
/** A file must wait for the existing native conversation, including its failure. */
export function openOwnedAgentResource(chatId: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    if (!entry()?.open(chatId, undefined, undefined, undefined, 'resource', { resolve: () => resolve(true), reject })) resolve(false)
  })
}
/** False: not an agent of this person's. */
export function openOwnedAgentFile(agentId: string, sourceChatId: string | undefined, file: SenderFile): boolean { return entry()?.open(undefined, agentId, undefined, sourceChatId, undefined, undefined, file) ?? false }
export function isOwnedAgentPeer(peerId: string | null | undefined): boolean { return Boolean(peerId && entry()?.owns(peerId)) }
/** A conversation as either side holds it: the shell's chat row, or the session page's summary of it. */
type ChatRef = { readonly kind: string | null; readonly peer_user_id?: string | null } | { readonly kind: string | null; readonly peerUserId?: string | null }
/**
 * The one rule: a DM whose peer is an agent of mine is that agent's conversation (its task), not an IM chat. Returns the
 * agent, or null for an IM conversation. The sidebar, every open, a block restored after a restart, unread and "my agent's
 * chat" all ask here. Nothing stores the answer: it changes while the chat row does not (the entry installs, the peer's
 * identity or contact arrives, the retired assistant is read).
 */
export function agentConversationOf(chat: ChatRef | null | undefined): string | null {
  const peer = chat?.kind === 'dm' ? peerOf(chat) : null
  return peer && isOwnedAgentPeer(peer) ? peer : null
}
/**
 * The same rule read the other way: whether this chat is the conversation of `agentId`. `agentId` comes from what is
 * already mine (a pin, my session's agent), so ownership is not asked again: the answer does not wait for the entry.
 */
export function isConversationOf(chat: ChatRef | null | undefined, agentId: string): boolean {
  return chat?.kind === 'dm' && peerOf(chat) === agentId
}
function peerOf(chat: ChatRef): string | null | undefined { return 'peerUserId' in chat ? chat.peerUserId : chat.peer_user_id }
export function useOwnedAgentEntries(): boolean {
  return Boolean(useSyncExternalStore(listener => { window.addEventListener(CHANGED, listener); return () => window.removeEventListener(CHANGED, listener) }, entry, () => undefined))
}

export function isOwnedAgent(contact: Pick<ContactUser, 'type' | 'owner_user_id'> | undefined, ownerId: string): boolean {
  return contact?.type === 'agent' && contact.owner_user_id === ownerId
}

/** All personal entry points name the existing session, never a second chat workspace. */
export async function ownedAgentConversation(agentId: string, deps: {
  rows: readonly SessionDirectoryRow[]
  localContext: () => Promise<SessionpageAgentContext | null>
}): Promise<{ kind: 'local'; projectId: string; sessionId: string } | ({ kind: 'remote' } & SessionDirectoryRow)> {
  const local = await deps.localContext()
  if (local && !local.projectionError) return { kind: 'local', projectId: local.projectId, sessionId: local.sessionId }
  const rows = deps.rows.filter(row => row.session.agent?.userId === agentId)
  rows.sort((a, b) => (b.session.lastInteractedAt ?? '').localeCompare(a.session.lastInteractedAt ?? ''))
  if (rows[0]) return { kind: 'remote', ...rows[0] }
  throw new Error(local?.projectionError ?? 'Agent conversation is not in the account session directory')
}
