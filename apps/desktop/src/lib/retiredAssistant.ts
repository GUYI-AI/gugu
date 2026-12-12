// gugu-dev#1708 The retired personal assistant, as the renderer meets it. Accounts that had one still have that agent and
// its chat; nothing starts it again (the main process refuses), and nothing here offers one. What stays is recognising it:
// - who it was (`retiredAssistant`, the `gugu-assistant` App's binding — never a name or a device guess);
// - its chat, which every old route to it opens as any chat (lib/retiredAssistantRoutes.ts, light enough for the session page);
// - its own sessions and the sessions it spawned, which stay out of the task area (the predicates are in
//   @gugu/core/shared/retiredAssistant, beside the identity reading, so pure session code needs nothing of this module);
// - the note its chat shows once (RetiredAssistantNotice).
// Accounts that never had one read `agentId: null` and every branch here is inert for them.
import { messageForUser } from '@/lib/userFacingError'
import { useEffect, useRef } from 'react'
import { createOptimisticDmChat } from '@gugu/core/shared/ui/chatModels'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { ASSISTANT_BINDING_ARGS, ASSISTANT_BINDING_RPC, pickAssistant } from '@gugu/core/shared/retiredAssistant'
import { identityDb } from './supabase'
import { rendererLogger } from './log'
import { replica, useReplica, type Reading } from './replica'
import { subscribePrivateUserEventBus, unsubscribePrivateUserEventBus } from './realtimeChannel'
import { chatService } from './chat'
import type { ShellIdentity } from './shellIdentity'
import { useAuth } from '../store/auth'
import { useChatStore, useChatStoreSelect } from '../store/chatContext'
import type { ContactsLoadStatus } from '../store/contactsContext'

export { ASSISTANT_APP_ID } from '@gugu/core/shared/retiredAssistant'

// ── Who it was ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** `agentId: null` = read, and this account has none; `provisionDeviceId` = the device it was bound on. */
type RetiredAssistant = { agentId: string | null; provisionDeviceId: string | null }

const log = rendererLogger('assistant/identity')

async function readRetiredAssistant(_owner: string): Promise<RetiredAssistant> {
  const { data, error, status } = await identityDb.rpc(ASSISTANT_BINDING_RPC, ASSISTANT_BINDING_ARGS)
  if (error) {
    // Unreadable ≠ none: the reading is the error, and whoever shows it says so (with code / status).
    log.error({ error: error.message }, 'read assistant binding failed')
    throw Object.assign(new Error(error.message), { code: error.code, status })
  }
  const pick = pickAssistant(data)
  return { agentId: pick?.agentId ?? null, provisionDeviceId: pick?.deviceId ?? null }
}

/**
 * @@@client-state-model, signal tier: the binding writes no account revision. Read again on focus, bus resubscribe and
 * `agent_changed` (store/contacts). Kept for the first frame (persist name unchanged: an existing copy stays readable).
 */
export const retiredAssistant = replica({
  name: 'myAssistantAppBinding',
  scope: 'account',
  read: (owner: string): Promise<RetiredAssistant> => readRetiredAssistant(owner),
  fresh: 60_000,
  refreshOnFocus: true,
  // A network blip is not an answer: asked twice more before the reading is an error.
  retry: 2,
  // `{agentId, provisionDeviceId}`: two uuids, ~120 B.
  persist: { maxBytes: 256, maxEntries: 1 },
  // One bus listener per account while anything shows it; only its resubscription matters (the first is not a resume).
  watch: {
    start: (owner) => {
      let resumed = false
      const onSubscribed = () => { if (resumed) void retiredAssistant.refresh(); resumed = true }
      const handle = subscribePrivateUserEventBus(owner, 'im_revision_advanced', () => undefined, { onSubscribed })
      return () => unsubscribePrivateUserEventBus(handle)
    },
  },
})

/** This account's retired assistant: unknown until read, then who it was (or none), or why it could not be read. */
export function useRetiredAssistant(): Reading<RetiredAssistant> {
  const ownerUserId = useAuth().user?.id ?? null
  return useReplica(retiredAssistant, ownerUserId ? [] : null)
}

/** Its id once read; null while unknown and for an account that had none. Who to leave out of «send to» and «add to a group». */
export function useRetiredAssistantId(): string | null {
  const reading = useRetiredAssistant()
  return reading.state === 'value' ? reading.value.agentId : null
}

/** The contact it is (avatar, name), recognised by the binding. */
export function useRetiredAssistantContact(contacts: readonly ContactUser[]) {
  const reading = useRetiredAssistant()
  const agentId = reading.state === 'value' ? reading.value.agentId : null
  const contact = agentId ? contacts.find((c) => c.id === agentId) ?? null : null
  return { reading, contact }
}

/** #7408 Recognised but contacts not read: unreadable, ❌ loading forever. */
export function retiredAssistantState(
  inContacts: boolean,
  mine: Reading<RetiredAssistant>,
  contactsStatus: ContactsLoadStatus,
): ShellIdentity['retiredAssistantState'] {
  if (inContacts) return 'found'
  if (mine.state === 'unknown') return 'loading'
  if (mine.state === 'error') return 'unreadable'
  if (mine.value.agentId) return contactsStatus === 'error' ? 'unreadable' : 'loading'
  // "None" kept from an earlier read whose read again failed: not known now.
  return mine.error ? 'unreadable' : 'none'
}

// ── Its chat ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The chat with it (rpc `open_dm`); it never changes. Kept across restarts (persist name unchanged). */
const retiredAssistantDm = replica({
  name: 'assistantDm',
  scope: 'account',
  read: (owner: string, assistantId: string): Promise<string> => chatService.getOrCreateDM(owner, assistantId),
  fresh: Infinity,
  persist: { maxBytes: 256, maxEntries: 2 },
})

/** Its chat id: the list's own row when it has one (❌ asked again), else `open_dm`, put into the list as every caller does. */
export function useRetiredAssistantDm(assistantId: string | null): { chatId: string | null; failed: { error: string } | null } {
  // Only this chat's id: the chat list changes with every message, ❌ re-render the shell on each.
  const existing = useChatStoreSelect((store) => assistantId
    ? store.chats.find((chat) => chat.kind === 'dm' && chat.peer_user_id === assistantId)?.id ?? null
    : null)
  const reading = useReplica(retiredAssistantDm, assistantId && !existing ? [assistantId] : null)
  const chatId = existing ?? (reading.state === 'value' ? reading.value : null)
  const { upsertChat, refreshChats } = useChatStore('upsertChat', 'refreshChats')
  const listed = useRef<string | null>(null)
  const unlisted = !existing && assistantId && reading.state === 'value' ? reading.value : null
  useEffect(() => {
    if (!unlisted || !assistantId || listed.current === unlisted) return
    listed.current = unlisted
    upsertChat(createOptimisticDmChat(unlisted, assistantId))
    void refreshChats()
  }, [unlisted, assistantId, upsertChat, refreshChats])
  return { chatId, failed: chatId === null && reading.state === 'error' ? { error: messageForUser(reading.error) } : null }
}

// ── Its note ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Its chat says once per device that it is retired (key unchanged: renaming it would show the note again). */
export const retiredNoteSeenKey = (userId: string) => `gugu:assistant-retired-note:${userId}`
