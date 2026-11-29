/** Archive intervals describe refusal, independently of message read receipts. */
export interface SessionArchiveInterval {
  id: string
  archivedAt: string
  restoredAt: string | null
  serverArchivedAt?: string
  serverRestoredAt?: string
}

export interface SessionArchivalTransition {
  sessionId: string
  revision: number
  intervalId: string
  edge: 'archive' | 'restore'
}

export interface SessionArchivalReceipt {
  id: string
  server_archived_at: string | null
  server_restored_at: string | null
}

/** Cloud receipt for the identity removed by this archive, retained until identity replacement succeeds. */
export interface RemovedSessionIdentity {
  userId: string
  removedAt: string
}

export interface SessionArchivalState {
  sessionId: string
  archivedAt: string | null
  revision: number
  cloudPending?: boolean
  intervals: SessionArchiveInterval[]
  removedIdentity?: RemovedSessionIdentity | null
}

export class SessionArchivedError extends Error {
  readonly code = 'SESSION_ARCHIVED'
  constructor() { super('Recipient is archived'); this.name = 'SessionArchivedError' }
}

/** SQLite's legacy CURRENT_TIMESTAMP is UTC although it carries no zone. */
export function archiveTimestamp(value: string): number {
  const text = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(value)
    ? value.replace(' ', 'T') + 'Z'
    : value
  if (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(text)) {
    throw new Error('Session archival timestamp has no explicit UTC offset')
  }
  const timestamp = Date.parse(text)
  if (!Number.isFinite(timestamp)) throw new Error('Session archival timestamp is invalid')
  // PostgreSQL sends microseconds. Date.parse alone merges either side of a sub-millisecond boundary.
  const fraction = text.match(/\.(\d+)/)?.[1] ?? ''
  return timestamp * 1000 + Number(fraction.slice(3, 6).padEnd(3, '0'))
}

export function sessionArchiveRefusesMessage(state: SessionArchivalState | null, createdAt?: string, deviceTime = false): boolean {
  if (!state) return false
  if (state.archivedAt !== null || (!deviceTime && state.cloudPending)) return true
  if (state.intervals.length === 0) return false
  // No timestamp while historical intervals exist is unknown, not permission.
  if (!createdAt) throw new Error('Message timestamp is required for session archival admission')
  const timestamp = archiveTimestamp(createdAt)
  return state.intervals.some((interval) => {
    const start = archiveTimestamp((!deviceTime && interval.serverArchivedAt) || interval.archivedAt)
    const restoredAt = (!deviceTime && interval.serverRestoredAt) || interval.restoredAt
    const end = restoredAt === null ? Infinity : archiveTimestamp(restoredAt)
    if (end < start && (deviceTime || Boolean(interval.serverArchivedAt) === Boolean(interval.serverRestoredAt))) throw new Error('Session archival clock moved backwards')
    return timestamp >= start && timestamp < end
  })
}
