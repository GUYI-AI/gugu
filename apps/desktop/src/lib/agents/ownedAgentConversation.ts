import type { NativeComposerDraft } from '../nativeComposerHandoff'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import type { Profile } from '../displayIdentity'
import type { SessionDirectoryRow } from '@/session/renderer/lib/remote-sessions/session-directory'
import type { SessionpageAgentContext } from '../sessionpageAgentProjection'
import type { SenderFile } from '../guguLinks'
import { useSyncExternalStore } from 'react'

const ENTRY = '__GUGU_OWNED_AGENT_ENTRY__'
const CHANGED = 'gugu:owned-agent-entries'
/** `shown`: the agent's page has come over what a phone showed (a draft may still be on its way into it). Without `reject` a
 *  failure is told to the person, as it is without a receipt. `missing`: there is no conversation to open, and the asker
 *  says so, or shows what it wanted, by itself. */
export type OwnedAgentOpenReceipt = { shown?(): void; resolve?(): void; reject?(error: unknown): void; missing?(error: unknown): void }
/** Where the agent's task opens instead of in front: `beside` what the screen view shows (a Ctrl/Cmd-click), or in a `window` of its own (a double-click). */
export type OwnedAgentPlace = 'beside' | 'window'
type Entry = { open(chatId: string | undefined, peerId?: string, draft?: string | NativeComposerDraft, sourceChatId?: string, purpose?: 'resource' | 'details', receipt?: OwnedAgentOpenReceipt, file?: SenderFile, place?: OwnedAgentPlace): boolean; owns(peerId: string): boolean }
/** Something else was opened, or the account changed, before this conversation was found. */
export class OpeningSuperseded extends Error { override name = 'OpeningSuperseded' }
export function installOwnedAgentEntry(entry: Entry): () => void {
  const host = window as unknown as Record<string, unknown>
  host[ENTRY] = entry
  window.dispatchEvent(new Event(CHANGED))
  return () => { if (host[ENTRY] === entry) { delete host[ENTRY]; window.dispatchEvent(new Event(CHANGED)) } }
}
function entry(): Entry | undefined { return typeof window === 'undefined' ? undefined : (window as unknown as Record<string, Entry>)[ENTRY] }
/** `place`: beside what the screen view shows, or in a window of its own, as any session row's does (OwnedAgentPlace). */
export function openOwnedAgentEntry(chatId: string, peerId?: string, draft?: string | NativeComposerDraft, sourceChatId?: string, purpose?: 'resource', place?: OwnedAgentPlace): boolean { return entry()?.open(chatId, peerId, draft, sourceChatId, purpose, undefined, undefined, place) ?? false }
/** The same for the block of an agent's own chat, which says itself that there is no conversation. */
export function openOwnedAgentBlock(chatId: string, receipt: OwnedAgentOpenReceipt): boolean { return entry()?.open(chatId, undefined, undefined, undefined, undefined, receipt) ?? false }
/** The agent's conversation with its 详情 open beside it (contacts 「详情」, desktop). `missing`: it has none to open (it ran
 *  on a phone, or its computer never listed one). False: not an agent of this person's. */
export function openOwnedAgentDetails(agentId: string, missing: () => void): boolean { return entry()?.open(undefined, agentId, undefined, undefined, 'details', { missing }) ?? false }
/** A file must wait for the existing native conversation, including its failure. */
export function openOwnedAgentResource(chatId: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    if (!entry()?.open(chatId, undefined, undefined, undefined, 'resource', { resolve: () => resolve(true), reject })) resolve(false)
  })
}
/** False: not an agent of this person's. */
export function openOwnedAgentFile(agentId: string, sourceChatId: string | undefined, file: SenderFile): boolean { return entry()?.open(undefined, agentId, undefined, sourceChatId, undefined, undefined, file) ?? false }
export function isOwnedAgentPeer(peerId: string | null | undefined): boolean { return Boolean(peerId && entry()?.owns(peerId)) }
/** The one rule: a DM whose peer is an agent of mine is that agent's conversation (its task), not an IM chat; null = IM. Not stored: ownership can arrive after the chat row. */
export function agentConversationOf(kind: string | null | undefined, peer: string | null | undefined): string | null { return kind === 'dm' && peer && isOwnedAgentPeer(peer) ? peer : null }
/** The same rule from an agent already known to be mine (a pin, my session's agent), so ownership is not asked again. */
export function isConversationOf(kind: string | null | undefined, peer: string | null | undefined, agentId: string): boolean { return kind === 'dm' && peer === agentId }
export function useOwnedAgentEntries(): boolean {
  return Boolean(useSyncExternalStore(listener => { window.addEventListener(CHANGED, listener); return () => window.removeEventListener(CHANGED, listener) }, entry, () => undefined))
}

export function isOwnedAgent(contact: Pick<ContactUser, 'type' | 'owner_user_id'> | undefined, ownerId: string | null | undefined): boolean {
  return !!ownerId && contact?.type === 'agent' && contact.owner_user_id === ownerId
}

/**
 * The committed identity, not a possibly stale task/IM row, decides whether my agent still has a live conversation.
 * Removal is in its identity cell, archiving in its profile cell (@@@profile-cell).
 */
export function isArchivedOwnedAgent(peer: Pick<ContactUser, 'type' | 'owner_user_id' | 'removed_at'> | undefined, profile: Pick<Profile, 'session_archived_at'> | undefined, ownerId: string | null | undefined): boolean {
  return isOwnedAgent(peer, ownerId) && !!(profile?.session_archived_at || peer?.removed_at)
}

const MISSING_CONVERSATION = ['agent_conversation_missing', 'phone_agent_conversation_missing']
export function isMissingConversation(error: unknown): boolean { return MISSING_CONVERSATION.includes((error as { code?: string } | null)?.code ?? '') }

/** All personal entry points name the existing session, never a second chat workspace. */
export async function ownedAgentConversation(agentId: string, deps: {
  rows: readonly SessionDirectoryRow[]
  localContext: () => Promise<SessionpageAgentContext | null>
  /** The agent ran on a phone: only that phone's app kept its conversation, so a reinstall leaves none to find. */
  onPhone: () => boolean | Promise<boolean>
}): Promise<{ kind: 'local'; projectId: string; sessionId: string } | ({ kind: 'remote' } & SessionDirectoryRow)> {
  const local = await deps.localContext()
  if (local && !local.projectionError) return { kind: 'local', projectId: local.projectId, sessionId: local.sessionId }
  const rows = deps.rows.filter(row => row.session.agent?.userId === agentId)
  rows.sort((a, b) => (b.session.lastInteractedAt ?? '').localeCompare(a.session.lastInteractedAt ?? ''))
  if (rows[0]) return { kind: 'remote', ...rows[0] }
  if (local?.projectionError) throw new Error(local.projectionError)
  throw Object.assign(new Error('Agent conversation is not in the account session directory'),
    { code: await deps.onPhone() ? 'phone_agent_conversation_missing' : 'agent_conversation_missing' })
}
