import { getCurrentAuthUserId } from '@/lib/supabase'
import { SessionInputFailureError, withSessionInputDeadline } from '@/lib/sessionInput'
import { invokePhoneHost } from './phoneHostRpc'
import { sessionFlowText } from '@/components/session-watch/session-flow-catalog'

export type StoredPhoneSessionSend = { version: 1; id: string; text: string }
export interface PhoneSessionComposer {
  getState(): { text: string; attachments?: readonly unknown[] }
  setText(text: string): void
}
/** Restore only an empty composer. New words or selected attachments always belong to the user. */
export function restorePhoneSessionDraft(composer: PhoneSessionComposer, text: string): boolean {
  const current = composer.getState()
  if (current.text.length || current.attachments?.length) return false
  composer.setText(text)
  return true
}
type StorageLike = Pick<Storage, 'getItem' | 'removeItem'>
const listeners = new Set<(key: string) => void>()
export const phoneSessionSendKey = (ownerId: string, deviceId: string, sessionId: string): string => `gugu:phone-task-send:v1:${ownerId}:${deviceId}:${sessionId}`

export function readPhoneSessionSend(ownerId: string, deviceId: string, sessionId: string, storage: StorageLike = window.localStorage): StoredPhoneSessionSend | null {
  const raw = storage.getItem(phoneSessionSendKey(ownerId, deviceId, sessionId))
  if (raw === null) return null
  let pending: Partial<StoredPhoneSessionSend> | null
  try { pending = JSON.parse(raw) as Partial<StoredPhoneSessionSend> | null }
  catch { throw new Error(sessionFlowText('errors.sendRecordIncomplete')) }
  if (!pending || pending.version !== 1 || typeof pending.id !== 'string' || !pending.id || typeof pending.text !== 'string' || !pending.text.trim()) throw new Error(sessionFlowText('errors.sendRecordIncomplete'))
  return pending as StoredPhoneSessionSend
}

export function subscribePhoneSessionSend(listener: (key: string) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
const changed = (key: string) => { for (const listener of listeners) listener(key) }

/** An explicit retry confirms the saved admission without adding another optimistic user message. */
export async function retryPhoneSessionSend(ownerId: string, deviceId: string, sessionId: string, id: string, invoke = invokePhoneHost, storage: StorageLike = window.localStorage): Promise<void> {
  if (await getCurrentAuthUserId() !== ownerId) throw new Error(sessionFlowText('errors.accountChanged'))
  const pending = readPhoneSessionSend(ownerId, deviceId, sessionId, storage)
  if (!pending || pending.id !== id) throw new Error(sessionFlowText('errors.pendingDraftChanged'))
  // The retry waits a bounded time, while admission keeps observing the original receipt.
  try { await withSessionInputDeadline(confirmPhoneSessionSend(ownerId, deviceId, sessionId, pending, invoke, storage), 12_000) }
  catch (error) {
    if (error instanceof SessionInputFailureError) throw Object.assign(new Error(sessionFlowText('errors.noResult')), { code: 'host_call_timeout' })
    throw error
  }
}

async function confirmPhoneSessionSend(ownerId: string, deviceId: string, sessionId: string, request: StoredPhoneSessionSend, invoke: typeof invokePhoneHost, storage: StorageLike): Promise<void> {
  const result = await invoke<{ accepted?: unknown }>(deviceId, 'sessionTimeline.sessionSend', [{ conversationId: sessionId, text: request.text, clientRequestId: request.id }], request.id)
  if (result?.accepted !== true) throw new Error(sessionFlowText('errors.sendUnconfirmed'))
  if (await getCurrentAuthUserId() === ownerId) {
    const key = phoneSessionSendKey(ownerId, deviceId, sessionId)
    const current = storage.getItem(key)
    if (current && (JSON.parse(current) as StoredPhoneSessionSend).id === request.id) { storage.removeItem(key); changed(key) }
  }
}
