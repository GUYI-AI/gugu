/** Archive intervals describe refusal, independently of message read receipts. */
export interface SessionArchiveInterval {
  id: string
  archivedAt: string
  restoredAt: string | null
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
  /** Host projection of the durable outbox, sampled before fetching cloud rows. */
  cloudRevision?: number
  intervals: SessionArchiveInterval[]
  /** The current interval already removed group seats and kept the bound identity. */
  detached?: boolean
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
  return timestamp
}

export function sessionArchiveRefusesMessage(state: SessionArchivalState | null, createdAt?: string, cloudRevision?: number): boolean {
  if (!state) return false
  if (state.archivedAt !== null) return true
  if (cloudRevision === state.revision || state.intervals.length === 0) return false
  // No timestamp while historical intervals exist is unknown, not permission.
  if (!createdAt) throw new Error('Message timestamp is required for session archival admission')
  const timestamp = archiveTimestamp(createdAt)
  const refused = state.intervals.some((interval) => {
    const start = archiveTimestamp(interval.archivedAt)
    const end = interval.restoredAt === null ? Infinity : archiveTimestamp(interval.restoredAt)
    if (end < start) throw new Error('Session archival clock moved backwards')
    return timestamp >= start && timestamp < end
  })
  // A scan that predates synchronization must retry against the database before making a permanent refusal.
  if (refused && cloudRevision !== undefined) throw new Error('Session archival changed before cloud inbox delivery')
  return refused
}
