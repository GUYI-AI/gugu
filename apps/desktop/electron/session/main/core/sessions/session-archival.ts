import { randomUUID } from 'node:crypto'
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm'
import { db } from '@main/db/client'
import { kv, sessions } from '@main/db/schema'
import { archiveTimestamp, sessionArchiveRefusesMessage, type RemovedSessionIdentity, type SessionArchivalState } from '@gugu/core/shared/sessionArchival'

const keyFor = (sessionId: string) => `session-archival:${sessionId}`
const operations = new Map<string, Promise<void>>()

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

/** Plan the exact interval to submit while the session still refuses delivery. */
export function restoredArchivalState(prior: SessionArchivalState, at = new Date().toISOString()): SessionArchivalState {
  if (!prior.archivedAt) throw new Error('Cannot restore a session that is not archived')
  const intervals = prior.intervals.map((interval) => ({ ...interval }))
  const open = intervals.findLast((interval) => interval.restoredAt === null)
  const start = open?.archivedAt ?? prior.archivedAt
  if (archiveTimestamp(at) < archiveTimestamp(start)) throw new Error('Session archival clock moved backwards')
  if (open) open.restoredAt = at
  else intervals.push({ id: randomUUID(), archivedAt: start, restoredAt: at })
  return { sessionId: prior.sessionId, archivedAt: null, revision: prior.revision + 1, intervals, removedIdentity: null }
}

/** Called inside the same transaction as the lifecycle transition. */
export function writeSessionArchival(state: SessionArchivalState): string | null {
  const { sessionId, archivedAt } = state
  db.insert(kv).values({ key: keyFor(sessionId), value: JSON.stringify(state), updatedAt: Date.now() })
    .onConflictDoUpdate({ target: kv.key, set: { value: JSON.stringify(state), updatedAt: Date.now() } }).run()
  db.update(sessions).set({ archivedAt, updatedAt: sql`CURRENT_TIMESTAMP` }).where(eq(sessions.id, sessionId)).run()
  return archivedAt
}

/** Both sides archived it: the cloud's interval replaces the one only this journal holds. */
export function adoptOpenInterval(sessionId: string, id: string, archivedAt: string): void {
  db.transaction(() => {
    const prior = sessionArchivalState(sessionId)!
    writeSessionArchival({ ...prior, revision: prior.revision + 1,
      intervals: [...prior.intervals.filter((interval) => interval.restoredAt !== null), { id, archivedAt, restoredAt: null }] })
  })
}

/** The row and its refusal interval commit together, before runtime teardown. */
export function setSessionArchival(sessionId: string, archived: boolean, at = new Date().toISOString(), removedIdentity?: RemovedSessionIdentity | null, intervalId?: string, detached = intervalId !== undefined): string | null {
  archiveTimestamp(at)
  return db.transaction(() => {
    const prior = sessionArchivalState(sessionId)
    if (!prior) throw new Error(`Session not found: ${sessionId}`)
    if (Boolean(prior.archivedAt) === archived && removedIdentity === undefined) return prior.archivedAt
    if (!archived) return writeSessionArchival(restoredArchivalState(prior, at))
    const intervals = prior.intervals.map((interval) => ({ ...interval }))
    if (!prior.archivedAt) intervals.push({ id: intervalId ?? randomUUID(), archivedAt: at, restoredAt: null })
    return writeSessionArchival({ sessionId, archivedAt: prior.archivedAt ?? at, revision: prior.revision + 1, intervals,
      ...(detached && { detached: true }),
      removedIdentity: removedIdentity ?? prior.removedIdentity })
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
export function sessionMessageRefused(sessionId: string, messageId: string, createdAt: string, cloudRevision?: number): boolean {
  if (!messageId) throw new Error('Session archival admission requires a message id')
  const key = `session-archival-refusal:${sessionId}:${messageId}`
  if (db.select({ key: kv.key }).from(kv).where(eq(kv.key, key)).get()) return true
  if (!sessionArchiveRefusesMessage(sessionArchivalState(sessionId), createdAt, cloudRevision)) return false
  db.insert(kv).values({ key, value: 'agent_archived', updatedAt: Date.now() }).onConflictDoNothing().run()
  return true
}
