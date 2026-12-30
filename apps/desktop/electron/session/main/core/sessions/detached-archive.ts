import { randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { db } from '@main/db/client'
import { kv, sessions } from '@main/db/schema'
import type { AgentSessionArchivalOperation } from '@gugu/core/cloud/sessionArchival'
import type { SessionArchiveInterval } from '@gugu/core/shared/sessionArchival'
import { sessionIdentityHost } from './session-identity-host'

interface Pending {
  userId: string
  deviceId: string
  live: 'archived_at'
  operation: AgentSessionArchivalOperation
}
const keyFor = (sessionId: string) => 'pending-detached-archive:' + sessionId

export function pendingDetachment(sessionId: string): Pending | undefined {
  const row = db.select({ value: kv.value }).from(kv).where(eq(kv.key, keyFor(sessionId))).get()
  return row ? JSON.parse(row.value) as Pending : undefined
}

export function pendingArchiveSessions() {
  return db.select({ projectId: sessions.projectId, sessionId: sessions.id }).from(kv)
    .innerJoin(sessions, eq(kv.key, sql`'pending-detached-archive:' || ${sessions.id}`))
    .where(sql`${kv.key} GLOB 'pending-detached-archive:*' AND ${sessions.archivedAt} IS NULL`).all()
}

export function clearDetachment(sessionId: string) {
  db.delete(kv).where(eq(kv.key, keyFor(sessionId))).run()
}

/** Serialized by the caller. A lost response must retry the very same cloud interval. */
export async function detachBeforeArchive(sessionId: string): Promise<SessionArchiveInterval | undefined> {
  const host = sessionIdentityHost()
  if (!host.detachmentTarget) throw new Error('This host cannot archive an agent while retaining its identity')
  const target = await host.detachmentTarget(sessionId)
  let pending = pendingDetachment(sessionId)
  const replay = pending !== undefined
  if (!target && !pending) return undefined
  if (!target || pending && (target.userId !== pending.userId || target.deviceId !== pending.deviceId)) {
    throw new Error('Pending archive no longer matches this device and agent')
  }
  if (!pending) {
    const archivedAt = new Date().toISOString()
    const revision = await target.revision() + 1
    pending = { live: 'archived_at', userId: target.userId, deviceId: target.deviceId, operation: {
      operationId: randomUUID(), revision, archivedAt,
      intervals: [{ id: randomUUID(), archivedAt, restoredAt: null }],
    } }
    db.insert(kv).values({ key: keyFor(sessionId), value: JSON.stringify(pending), updatedAt: Date.now() }).run()
  }
  try {
    await target.detach(pending.operation, pending.live)
  } catch (error) {
    // A refusal proves rollback only for this attempt. On replay the original may have committed.
    const code = (error as { code?: string })?.code
    if (!replay && typeof code === 'string' && /^(?:22[A-Z0-9]{3}|23[A-Z0-9]{3}|42501|40P01|40001|55000|55P03|57014|P0001|PT409|PGRST202|PGRST301)$/.test(code)) {
      clearDetachment(sessionId)
      throw error
    }
    throw new Error('agent_detach_pending', { cause: error })
  }
  return pending.operation.intervals[0]
}
