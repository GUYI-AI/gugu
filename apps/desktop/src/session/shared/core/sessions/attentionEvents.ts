/**
 * The bell's feed from a host (sessions.attentionEvents): each failure and wait its activity journal recorded, once.
 * `seq` is the journal's own order; `cursor` is where the next read starts.
 */
import type { AgentFailureReason } from '@gugu/core/shared/agentQuotaReason'

export type AttentionEvent = {
  event_id: string
  seq: number
  at: number
  session_id: string
  status: 'error' | 'needs_user'
  detail: string | null
  /** Written unread at that moment; null = recorded before hosts said so (born read). */
  unseen: boolean | null
  title: string | null
  agentUserId: string | null
  /** Why the session failed, told while it is still stopped on this failure; never stored. Absent: not known. */
  reason?: AgentFailureReason | null
}
export type AttentionPage = { events: AttentionEvent[]; cursor: number; more: boolean }

/** The error a host gives a cursor beyond its journal (the journal was replaced): the bell meets that host afresh. */
export const ATTENTION_CURSOR_AHEAD = 'attention_cursor_ahead'
