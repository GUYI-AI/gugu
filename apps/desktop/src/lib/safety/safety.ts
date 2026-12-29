/** Blocking a person, reporting a message or a person, and where an account was last seen from. */
import { onAccountChange, replica, valueOf } from '../replica'
import { chatDb, identityDb } from '../supabase'
import { setBlockedSenders } from './blockedSenders'

/** A person or agent I blocked; `sender_ids`: they and, for a person, their agents. */
export type Block = { user_id: string; display_name: string; avatar: string | null; sender_ids: string[] }

export const myBlocks = replica({
  name: 'myBlocks',
  scope: 'account',
  fresh: Infinity,
  toldBy: 'log',
  // Kept across restarts: a shared channel may speak before the first read answers.
  persist: { maxBytes: 64 * 1024, maxEntries: 1 },
  read: async (_owner: string): Promise<Block[]> => {
    const { data, error } = await chatDb.rpc('my_blocks')
    if (error) throw error
    return data as Block[]
  },
})

const applyBlocks = (blocks: readonly Block[] | undefined) => { setBlockedSenders((blocks ?? []).flatMap((block) => block.sender_ids)) }
onAccountChange(() => setBlockedSenders([]))
myBlocks.subscribe([], ({ reading }) => applyBlocks(valueOf(reading)))

/** Held while the account is open: what was kept from last time applies at once, and it is read again when told. */
export function holdBlocks(): () => void {
  applyBlocks(myBlocks.peekValue())
  return myBlocks.hold()
}

export async function setBlocked(me: string, userId: string, blocked: boolean): Promise<void> {
  const contacts = chatDb.from('contacts')
  const { error } = blocked
    ? await contacts.upsert({ owner_user_id: me, contact_user_id: userId, state: 'blocked', updated_at: new Date().toISOString() }, { onConflict: 'owner_user_id,contact_user_id' })
    : await contacts.update({ state: 'normal', updated_at: new Date().toISOString() }).eq('owner_user_id', me).eq('contact_user_id', userId).eq('state', 'blocked')
  if (error) throw error
  await myBlocks.reread()
}

export const REPORT_REASONS = ['spam', 'abuse', 'porn', 'fraud', 'illegal', 'other'] as const
export type ReportReason = typeof REPORT_REASONS[number]
export type ReportTarget = { kind: 'message' | 'user'; id: string; name: string }

export async function sendReport(target: ReportTarget, reason: ReportReason, note: string): Promise<void> {
  const { error } = await chatDb.rpc('report', { p_kind: target.kind, p_target_id: target.id, p_reason: reason, p_note: note })
  if (error) throw error
}

export type ReportResult = { id: string; kind: 'message' | 'user'; target_name: string | null; outcome: 'removed' | 'banned' | 'no_violation' }

/** My reports somebody has handled and I have not said 知道了 to. */
export const reportResults = replica({
  name: 'reportResults',
  scope: 'account',
  read: async (_owner: string): Promise<ReportResult[]> => {
    const { data, error } = await chatDb.rpc('my_report_results')
    if (error) throw error
    return data as ReportResult[]
  },
})

export async function acknowledgeReportResults(ids: readonly string[]): Promise<void> {
  const { error } = await chatDb.rpc('ack_report_results', { p_ids: [...ids] })
  if (error) throw error
  await reportResults.reread()
}

/** The IP region of a person's latest sign-in (identity.ip_region_of); null when the server gives none. */
export const ipRegion = replica({
  name: 'ipRegion',
  scope: 'account',
  fresh: 60 * 60_000,
  keep: 60 * 60_000,
  read: async (_owner: string, userId: string): Promise<string | null> => {
    const { data, error } = await identityDb.rpc('ip_region_of', { p_user_id: userId })
    if (error) throw error
    return data as string | null
  },
})
