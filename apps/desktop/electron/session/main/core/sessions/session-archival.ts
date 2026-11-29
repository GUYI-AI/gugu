import { randomUUID } from 'node:crypto'
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm'
import { db } from '@main/db/client'
import { kv, sessions } from '@main/db/schema'
import { archiveTimestamp, sessionArchiveRefusesMessage, type RemovedSessionIdentity, type SessionArchivalState, type SessionArchivalTransition, type SessionArchivalReceipt } from '@gugu/core/shared/sessionArchival'

const keyFor = (sessionId: string) => `session-archival:${sessionId}`
const operations = new Map<string, Promise<void>>()

type PublishTransition = (event: SessionArchivalTransition) => Promise<void>
let publishTransition: PublishTransition | undefined

export function onSessionArchivalTransition(publish: PublishTransition): () => void {
  publishTransition = publish
  return () => { if (publishTransition === publish) publishTransition = undefined }
}

export async function publishSessionArchivalTransition(sessionId: string): Promise<void> {
  if (!publishTransition) return
  const state = sessionArchivalState(sessionId)
  const interval = state?.intervals.at(-1)
  if (state?.cloudPending && interval) {
    await publishTransition({ sessionId, revision: state.revision, intervalId: interval.id, edge: interval.restoredAt === null ? 'archive' : 'restore' })
  }
}

/** Serialize stop/restore as well as the synchronous SQLite transitions. */
export function serializeSessionArchival<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
  const pending = (operations.get(sessionId) ?? Promise.resolve()).then(operation, operation)
  const settled = pending.then(() => {}, () => {})
  operations.set(sessionId, settled)
  void settled.then(() => { if (operations.get(sessionId) === settled) operations.delete(sessionId) })
  return pending
}

/** Read failure must never turn an archived session into an admissible target. */
export function sessionArchivalState(sessionId: string): SessionArchivalState | null {
  const row = db.select({ archivedAt: sessions.archivedAt }).from(sessions).where(eq(sessions.id, sessionId)).get()
  if (!row) return null
  const record = db.select({ value: kv.value }).from(kv).where(eq(kv.key, keyFor(sessionId))).get()
  return archivalStateOf(sessionId, row.archivedAt, record?.value ?? null)
}

/** A session's state from its row's archivedAt and its journal record (null: never journaled). */
function archivalStateOf(sessionId: string, archivedAt: string | null, journal: string | null): SessionArchivalState {
  if (journal === null) return { sessionId, archivedAt, revision: 0, intervals: [] }
  const value = JSON.parse(journal) as SessionArchivalState
  if (value.sessionId !== sessionId || !Number.isSafeInteger(value.revision) || value.revision < 0 || !Array.isArray(value.intervals)) {
    throw new Error(`Session archival journal is invalid: ${sessionId}`)
  }
  for (const interval of value.intervals) {
    if (typeof interval.id !== 'string') throw new Error(`Session archival interval has no id: ${sessionId}`)
    const start = archiveTimestamp(interval.archivedAt)
    if (interval.restoredAt !== null && archiveTimestamp(interval.restoredAt) < start) {
      throw new Error(`Session archival clock moved backwards: ${sessionId}`)
    }
  }
  if (value.removedIdentity) {
    if (!value.removedIdentity.userId) throw new Error(`Removed session identity has no id: ${sessionId}`)
    archiveTimestamp(value.removedIdentity.removedAt)
  }
  return { ...value, archivedAt }
}

/** The row and its refusal interval commit together, before runtime teardown. */
export function setSessionArchival(sessionId: string, archived: boolean, at = new Date().toISOString(), removedIdentity?: RemovedSessionIdentity | null): string | null {
  archiveTimestamp(at)
  return db.transaction((tx) => {
    const row = tx.select({ archivedAt: sessions.archivedAt }).from(sessions).where(eq(sessions.id, sessionId)).get()
    if (!row) throw new Error(`Session not found: ${sessionId}`)
    const prior = sessionArchivalState(sessionId)!
    if (Boolean(row.archivedAt) === archived && removedIdentity === undefined) return row.archivedAt
    const intervals = prior.intervals.map((interval) => ({ ...interval }))
    if (archived && !row.archivedAt) intervals.push({ id: randomUUID(), archivedAt: at, restoredAt: null })
    else if (!archived && row.archivedAt) {
      // Pre-upgrade archives have no journal yet. Preserve their original start.
      const open = intervals.findLast((interval) => interval.restoredAt === null)
      const start = open?.archivedAt ?? row.archivedAt!
      if (archiveTimestamp(at) < archiveTimestamp(start)) throw new Error('Session archival clock moved backwards')
      if (open) open.restoredAt = at
      else intervals.push({ id: randomUUID(), archivedAt: start, restoredAt: at })
    }
    const archivedAt = archived ? row.archivedAt ?? at : null
    const state: SessionArchivalState = { sessionId, archivedAt, revision: prior.revision + 1, intervals,
      ...(publishTransition && !removedIdentity && !prior.removedIdentity ? { cloudPending: true } : {}),
      removedIdentity: archived ? removedIdentity ?? prior.removedIdentity : null }
    tx.insert(kv).values({ key: keyFor(sessionId), value: JSON.stringify(state), updatedAt: Date.now() })
      .onConflictDoUpdate({ target: kv.key, set: { value: JSON.stringify(state), updatedAt: Date.now() } }).run()
    tx.update(sessions).set({ archivedAt, updatedAt: sql`CURRENT_TIMESTAMP` }).where(eq(sessions.id, sessionId)).run()
    return archivedAt
  })
}

/** Merge into the current journal. A receipt for an earlier archive can arrive after a local restore. */
export function reconcileSessionArchivalReceipt(sessionId: string, revision: number, receipts: SessionArchivalReceipt[], complete: boolean): void {
  db.transaction((tx) => {
    const state = sessionArchivalState(sessionId)
    if (!state) return
    const byId = new Map(receipts.map(receipt => [receipt.id, receipt]))
    for (const interval of state.intervals) {
      const receipt = byId.get(interval.id)
      if (receipt?.server_archived_at) interval.serverArchivedAt = receipt.server_archived_at
      if (receipt?.server_restored_at) interval.serverRestoredAt = receipt.server_restored_at
    }
    if (complete && revision === state.revision) delete state.cloudPending
    tx.update(kv).set({ value: JSON.stringify(state), updatedAt: Date.now() }).where(eq(kv.key, keyFor(sessionId))).run()
  })
}

const journalKey = sql`'session-archival:' || ${sessions.id}`

/** Give pre-upgrade archives a stable interval before the host starts delivery. */
export function initializeSessionArchival(): void {
  db.transaction((tx) => {
    // Only archived rows without a journal: one read of the archived slice, ❌ a lookup per session on every inventory.
    for (const row of tx.select({ id: sessions.id, archivedAt: sessions.archivedAt }).from(sessions)
      .leftJoin(kv, eq(kv.key, journalKey)).where(and(isNotNull(sessions.archivedAt), isNull(kv.key))).all()) {
      archiveTimestamp(row.archivedAt!)
      const state: SessionArchivalState = { sessionId: row.id, archivedAt: row.archivedAt, revision: 1,
        intervals: [{ id: randomUUID(), archivedAt: row.archivedAt!, restoredAt: null }] }
      tx.insert(kv).values({ key: keyFor(row.id), value: JSON.stringify(state), updatedAt: Date.now() }).run()
    }
  })
}

/** Existence inventory, shared by the desktop and server host: every session with its journal, in one read. */
export function sessionArchivalInventory(): SessionArchivalState[] {
  initializeSessionArchival()
  return db.select({ id: sessions.id, archivedAt: sessions.archivedAt, journal: kv.value }).from(sessions)
    .leftJoin(kv, eq(kv.key, journalKey)).all()
    .map((row) => archivalStateOf(row.id, row.archivedAt, row.journal))
}

/** A refused message ID is permanent even if a later envelope supplies another time. */
export function sessionMessageRefused(sessionId: string, messageId: string, createdAt: string, deviceTime = false): boolean {
  if (!messageId) throw new Error('Session archival admission requires a message id')
  const key = `session-archival-refusal:${sessionId}:${messageId}`
  if (db.select({ key: kv.key }).from(kv).where(eq(kv.key, key)).get()) return true
  const state = sessionArchivalState(sessionId)
  // A response may have been lost after commit. Leave cloud rows unread until its durable receipt is known.
  if (!deviceTime && state?.cloudPending) return true
  if (!sessionArchiveRefusesMessage(state, createdAt, deviceTime)) return false
  db.insert(kv).values({ key, value: 'agent_archived', updatedAt: Date.now() }).onConflictDoNothing().run()
  return true
}
