import { list, record, text } from './chat-list/wire'

/**
 * @@@account-log-wire - the account log as the server sends it: `im_revision_advanced` on the account's own topic says
 * only that a number was reached, chat.sync_since answers what the rows up to it say. Read by the page
 * (apps/desktop/src/lib/account/accountLog.ts) and by a server, which has none (sessionpage/server-agent-changes.ts).
 */
export type AccountRevisionOperation = {
  revision: string
  event: string
  payload: unknown
}

/** chat.sync_since answers at most this many rows. */
export const PAGE = 500

/** A page of the log, gapless from just after `cursor`. */
export function readPage(data: unknown, cursor: string): { operations: AccountRevisionOperation[]; hasMore: boolean } {
  const raw = record(data, 'sync_since')
  if (typeof raw.has_more !== 'boolean') throw new Error('sync_since requires has_more')
  let last = BigInt(cursor)
  const operations = list(raw, 'operations', 'sync_since').map((value): AccountRevisionOperation => {
    const operation = record(value, 'sync_since operation'), revision = text(operation, 'revision', 'sync_since operation')
    last += 1n
    if (revision !== String(last)) throw new Error(`sync_since answered revision ${revision} where ${last} comes next`)
    return { revision, event: text(operation, 'event', 'sync_since operation'), payload: operation.payload }
  })
  return { operations, hasMore: raw.has_more }
}

/** The server no longer holds the rows after this number. */
export const isGap = (error: unknown): boolean => /^revision gap after \d+, first available (?:\d+|<NULL>)$/.test(String((error as { message?: unknown } | null)?.message))

/** The number an announcement carries; null: it carries none this can read, so it is asked for. */
export function headOf(payload: unknown): string | null {
  const revision = (payload as { revision?: unknown } | null)?.revision
  const said = typeof revision === 'number' && Number.isSafeInteger(revision) ? String(revision) : revision
  return typeof said === 'string' && /^(0|[1-9]\d*)$/.test(said) ? said : null
}

/**
 * An identity's removal reaches the account log as agent_changed carrying removed_at: the event writes the value, it is
 * not a hint to read the identity. Null: not a removal.
 */
export function readIdentityRemoval(payload: unknown): string | null {
  const raw = payload as { removed_at?: unknown } | null
  if (raw?.removed_at === undefined || raw.removed_at === null) return null
  if (typeof raw.removed_at !== 'string' || !Number.isFinite(Date.parse(raw.removed_at))) throw new Error('an identity removal requires its removed_at')
  return raw.removed_at
}
