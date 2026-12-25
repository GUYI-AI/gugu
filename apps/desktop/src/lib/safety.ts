/**
 * @@@safety — the China edition's report and IP region. Everything here is reached only when `CN_BUILD`.
 */
import { useSyncExternalStore } from 'react'
import { CN_BUILD } from '@gugu/core/shared/region'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { replica, useReplica, valueOf } from './replica'
import { dataClient } from './supabase'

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
