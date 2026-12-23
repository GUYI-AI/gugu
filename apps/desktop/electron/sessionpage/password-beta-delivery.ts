import { createHash } from 'node:crypto'
import { buildSystemNoticeEnvelope, buildSystemTaskEnvelope, formatDeliveryTimestamp } from '@gugu/core/local/agent/deliveryEnvelope'
import { eq } from 'drizzle-orm'
import { db } from '@main/db/client'
import { sessions } from '@main/db/schema'
import { sendMessage } from '../session/main/core/sessions/sendMessage'
import { sessionHostCopy, type SessionHostCopy } from '../session/main/core/host-copy'
import { endPasswordRequest } from '../password-vault/beta-messages'

/** Fixed native host only. The password authority passes metadata, never a capability or field value. */
export async function deliverPasswordBetaDecision(sessionId: string, requestId: string, status: string): Promise<void> {
  // Every outcome ends the request where the person was asked (its Ask), even when the session can no longer be told.
  endPasswordRequest(requestId)
  if (!['approved', 'filled', 'unavailable', 'rejected', 'expired', 'invalidated', 'cancelled'].includes(status)) throw new Error('password_delivery_unavailable')
  const row = db.select().from(sessions).where(eq(sessions.id, sessionId)).get()
  if (!row || row.archivedAt || row.runtime !== 'acp') throw new Error('password_delivery_unavailable')
  const text = sessionHostCopy().passwordRequest[status as keyof SessionHostCopy['passwordRequest']]
  const messageId = decisionMessageId(requestId, status)
  await sendMessage({ sessionId, projectId: row.projectId, clientMessageId: messageId, kind: 'session-direct',
    text: envelope(messageId, text, `requestId ${requestId}`, status === 'filled') })
}

/** From 咕咕系统, not the person: the person sees a readable system notice, and an approval reads as something to do now.
 * The ids are for the agent, so they ride in the envelope's context, ❌ in the words the person reads. */
function envelope(messageId: string, content: string, context: string, task: boolean): string {
  const input = { messageId, content, context, at: formatDeliveryTimestamp(new Date().toISOString()) }
  return task ? buildSystemTaskEnvelope(input) : buildSystemNoticeEnvelope(input)
}

function decisionMessageId(requestId: string, status: string): string {
  const hex = createHash('sha256').update(JSON.stringify(['password-decision', requestId, status])).digest('hex')
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-4${hex.slice(13,16)}-a${hex.slice(17,20)}-${hex.slice(20,32)}`
}

/** Outcome of an Agent's save request. Metadata only: the stored values never travel back. */
export async function deliverPasswordBetaSaveResult(sessionId: string, requestId: string, status: string, credentialId?: string): Promise<void> {
  endPasswordRequest(requestId)
  if (!['saved', 'rejected', 'expired', 'invalidated'].includes(status)) throw new Error('password_delivery_unavailable')
  const row = db.select().from(sessions).where(eq(sessions.id, sessionId)).get()
  if (!row || row.archivedAt || row.runtime !== 'acp') throw new Error('password_delivery_unavailable')
  const text = sessionHostCopy().passwordSave[status as keyof SessionHostCopy['passwordSave']]
  const messageId = decisionMessageId(requestId, `save:${status}`)
  await sendMessage({ sessionId, projectId: row.projectId, clientMessageId: messageId, kind: 'session-direct',
    text: envelope(messageId, text, `requestId ${requestId}${credentialId ? `, credentialId ${credentialId}` : ''}`, false) })
}
