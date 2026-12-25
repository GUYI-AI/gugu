import { and, eq, isNull } from 'drizzle-orm'
import { db } from '@main/db/client'
import { sessions } from '@main/db/schema'
import type { PasswordGrantCandidate } from '@gugu/core/shared/passwordBetaProtocol'
import { boundSessionName, knownSessionName } from './session-name'

const readable = (value: string | undefined, fallback: string) => {
  const name = value?.trim()
  return name && !/^(?:(?:user|agent|session):)?[0-9a-f-]{36}$/i.test(name) ? name : fallback
}

/** Presentation only, read from the same native session/roster as the transcript header. Never an approval. */
export function passwordRequestPresentation(ownerId: string, agentId: string, sessionId: string) {
  const row = db.select().from(sessions).where(eq(sessions.id, sessionId)).get()
  if (!row || row.archivedAt || row.runtime !== 'acp') throw new Error('password_presentation_unavailable')
  const bound = boundSessionName(sessionId)
  if (bound && (bound.ownerUserId !== ownerId || bound.agentUserId !== agentId)) throw new Error('password_presentation_unavailable')
  return {
    agentName: readable(bound?.name, '此智能体'),
    sessionTitle: readable(knownSessionName(row), '当前会话'),
  }
}

/** Grant subjects that identify this caller: its bound Agent. */
export function passwordGrantSubjects(ownerId: string, agentId: string, sessionId: string): string[] {
  const row = db.select().from(sessions).where(eq(sessions.id, sessionId)).get()
  if (!row || row.archivedAt || row.runtime !== 'acp') return []
  const bound = boundSessionName(sessionId)
  if (bound && (bound.ownerUserId !== ownerId || bound.agentUserId !== agentId)) return []
  return [`agent:${agentId}`]
}

/** Who the person can authorize on a credential: their bound task Agents. Presentation only. */
export function passwordGrantCandidates(ownerId: string): PasswordGrantCandidate[] {
  const out = new Map<string, PasswordGrantCandidate>()
  for (const row of db.select({ id: sessions.id }).from(sessions).where(and(isNull(sessions.archivedAt), eq(sessions.runtime, 'acp'))).all()) {
    const bound = boundSessionName(row.id)
    if (!bound || bound.pending || bound.ownerUserId !== ownerId) continue
    const subject = `agent:${bound.agentUserId}`
    if (!out.has(subject)) out.set(subject, { subject, name: readable(bound.name, '未命名智能体') })
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh'))
}
