/**
 * @@@safety — the China edition's report, block and IP region. Everything here is reached only when `CN_BUILD`.
 *
 * A block is a row of `chat.contacts` (`state = 'blocked'`). The server ends the friendship and refuses direct messages
 * both ways; what stays readable (groups the two share, the direct conversation's history) this client hides: a hidden
 * sender's message reads as one that was taken back (`hideBlocked`), so it cannot be copied, forwarded, starred or
 * quoted anywhere a retracted one cannot. A block is between accounts, so it covers the blocked person's agents too.
 */
import { useSyncExternalStore } from 'react'
import { CN_BUILD } from '@gugu/core/shared/region'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { provideHiddenSenders } from './hiddenSenders'
import { replica, useReplica, valueOf } from './replica'
import { chatDb, dataClient, getCurrentAuthUserId, identityDb } from './supabase'

export type BlockedPerson = { id: string; name: string; avatar: string | null }
/** `hidden`: whose messages are not shown, the blocked people and their agents. */
export type BlockList = { people: BlockedPerson[]; hidden: string[] }

export const blockList = replica({
  name: 'safetyBlockList',
  scope: 'account',
  fresh: 60_000,
  // What is hidden must be hidden from the first frame of the next start, before the server answers.
  persist: { maxBytes: 64 * 1024, maxEntries: 1 },
  networkRead: async ({ signal }, accountId: string): Promise<BlockList> => {
    const contacts = await chatDb.from('contacts').select('contact_user_id')
      .eq('owner_user_id', accountId).eq('state', 'blocked').abortSignal(signal)
    if (contacts.error) throw contacts.error
    const ids = (contacts.data as { contact_user_id: string }[]).map(row => row.contact_user_id)
    if (!ids.length) return { people: [], hidden: [] }
    const list = ids.map(id => `"${id}"`).join(',')
    const users = await identityDb.from('users').select('id, display_name, avatar, owner_user_id')
      .or(`id.in.(${list}),owner_user_id.in.(${list})`).abortSignal(signal)
    if (users.error) throw users.error
    const rows = users.data as { id: string; display_name: string | null; avatar: string | null; owner_user_id: string | null }[]
    const named = new Map(rows.map(row => [row.id, row]))
    return {
      people: ids.map(id => ({ id, name: named.get(id)?.display_name ?? '', avatar: named.get(id)?.avatar ?? null })),
      hidden: [...new Set([...ids, ...rows.map(row => row.id)])],
    }
  },
})

const NOBODY: ReadonlySet<string> = new Set()
const sets = new WeakMap<BlockList, ReadonlySet<string>>()
const hiddenOf = (list: BlockList | undefined): ReadonlySet<string> => {
  if (!list?.hidden.length) return NOBODY
  let set = sets.get(list)
  if (!set) sets.set(list, set = new Set(list.hidden))
  return set
}

// For code outside components (`lib/hiddenSenders`).
provideHiddenSenders(() => CN_BUILD ? hiddenOf(blockList.peekValue()) : NOBODY)

export const useBlockList = (): BlockList | undefined => valueOf(useReplica(blockList, CN_BUILD ? [] : null))
export const useHiddenSenders = (): ReadonlySet<string> => hiddenOf(useBlockList())
export const useIsBlocked = (userId: string | null | undefined): boolean => !!useBlockList()?.people.some(one => one.id === userId)

const masks = new WeakMap<ReadonlySet<string>, WeakMap<MessageItem, MessageItem>>()

function masked(message: MessageItem, hidden: ReadonlySet<string>): MessageItem {
  // A system line is the server's, not the sender's words.
  if (message.content_type === 'system') return message
  if (message.sender_user_id && hidden.has(message.sender_user_id)) {
    const { is_sticker: _sticker, ...kept } = message
    return {
      ...kept, blocked: true, content: '', content_type: 'text', annotations: null,
      file_item_id: null, file_blob_id: null, file_metadata: null, send_group_id: null, send_group_size: null,
      reply_to_message_id: null, reply_to_sender_user_id: null, reply_to_content: null,
      // Whom they addressed is theirs too (no 「→ 我」 over the line); a whisper keeps it, or it reads as one to nobody.
      to_user_ids: message.is_whisper ? message.to_user_ids : null,
      retracted_at: message.retracted_at ?? message.created_at,
    }
  }
  if (message.reply_to_sender_user_id && hidden.has(message.reply_to_sender_user_id)) {
    return { ...message, reply_blocked: true, reply_to_content: null }
  }
  return message
}

/** The messages as this person may see them: the same array, and the same rows, where nothing is hidden. */
export function hideBlocked(messages: MessageItem[], hidden: ReadonlySet<string>): MessageItem[] {
  if (!hidden.size) return messages
  let cache = masks.get(hidden)
  if (!cache) masks.set(hidden, cache = new WeakMap())
  let changed = false
  const shown = messages.map(message => {
    let out = cache.get(message)
    if (!out) cache.set(message, out = masked(message, hidden))
    if (out !== message) changed = true
    return out
  })
  return changed ? shown : messages
}

export async function block(userId: string): Promise<void> {
  const owner = await getCurrentAuthUserId()
  const { error } = await chatDb.from('contacts').upsert(
    { owner_user_id: owner, contact_user_id: userId, state: 'blocked', updated_at: new Date().toISOString() },
    { onConflict: 'owner_user_id,contact_user_id' })
  if (error) throw error
  await blockList.refresh()
}

export async function unblock(userId: string): Promise<void> {
  const owner = await getCurrentAuthUserId()
  // Only a blocked row goes back: the same column also says `muted`.
  const { error } = await chatDb.from('contacts').update({ state: 'normal', updated_at: new Date().toISOString() })
    .eq('owner_user_id', owner).eq('contact_user_id', userId).eq('state', 'blocked')
  if (error) throw error
  await blockList.refresh()
}

export type ReportKind = 'message' | 'user' | 'group'
/** `agent`: an agent is reported as a user; only the sheet's title differs. */
export type ReportTarget = { kind: ReportKind; id: string; name: string; quote?: string; agent?: boolean }

let open: ReportTarget | null = null
const listeners = new Set<() => void>()
export const openReport = (target: ReportTarget | null): void => { open = target; listeners.forEach(listener => listener()) }
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
export const useReportTarget = (): ReportTarget | null => useSyncExternalStore(subscribe, () => open)

/** The menu's 「举报」 for a message: someone else's, already on the server. `said` is read when it is picked. */
export function messageReport(message: MessageItem, said: () => { name: string; quote?: string }, then: () => void): (() => void) | undefined {
  if (!CN_BUILD || message.is_mine || !message.sender_user_id || message.seq <= 0) return undefined
  return () => { openReport({ kind: 'message', id: message.id, ...said() }); then() }
}

export type ReportReason = { code: string; label: string }

/** The reasons are the server's to name and order. */
export const reportReasons = replica({
  name: 'safetyReportReasons',
  scope: 'account',
  fresh: 60 * 60_000,
  networkRead: async ({ signal }): Promise<ReportReason[]> => {
    const { data, error } = await dataClient.schema('moderation').rpc('report_reasons', {}).abortSignal(signal)
    if (error) throw error
    // An empty list is a failed read: the sheet says so and offers a retry, never a form with nothing to pick.
    const reasons = data as ReportReason[] | null
    if (!reasons?.length) throw new Error('report_reasons_empty')
    return reasons
  },
})

export async function submitReport(target: ReportTarget, reason: string, note: string): Promise<void> {
  const { error } = await dataClient.schema('moderation')
    .rpc('report', { p_kind: target.kind, p_target_id: target.id, p_reason: reason, p_note: note.trim() || null })
  if (error) throw error
}

/** Where a person was last seen from: a province, or a country abroad. `null`: nothing to show. */
export const ipRegion = replica({
  name: 'safetyIpRegion',
  scope: 'account',
  fresh: 60 * 60_000,
  keep: 60 * 60_000,
  networkRead: async ({ signal }, _accountId: string, userId: string): Promise<string | null> => {
    const { data, error } = await dataClient.schema('cn_profile').rpc('ip_region_of', { p_user_ids: [userId] }).abortSignal(signal)
    // PGRST106 / PGRST202: this backend does not carry IP regions yet.
    if (error) { if (error.code === 'PGRST106' || error.code === 'PGRST202') return null; throw error }
    return (data as { user_id: string; region: string }[]).find(row => row.user_id === userId)?.region ?? null
  },
})

export const useIpRegion = (userId: string | null | undefined): string | null =>
  valueOf(useReplica(ipRegion, CN_BUILD && userId ? [userId] : null)) ?? null
