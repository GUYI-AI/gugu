import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { db } from '@main/db/client'
import { kv } from '@main/db/schema'
import { kvKeyPrefix } from '@main/db/kv-key-prefix'
import type { PasswordRequestView, PasswordRunRequest } from '@gugu/core/shared/passwordBetaProtocol'

/**
 * @@@open-password-requests - The password requests whose Agent has not been told how they ended, in the session's own
 * database. The request itself lives in memory (its values, its card): when the process stops first (another account was
 * chosen, Gugu restarted or crashed) nothing is left of it, and the Agent would wait for good. The next process of the
 * account tells it (password-beta-delivery.ts `tellLapsedPasswordRequests`).
 *
 * Kept from before the person is asked until the result is in the session's queue. Of a run, what its card shows; never a
 * value. ❌ With the agent questions (agent-question-store.ts): those come back as cards that can still be answered.
 */
export type OpenPasswordRequest = { process: string; sessionId: string } & (
  | { kind: 'fill' } | { kind: 'save' }
  /** `starting`: allowed, so the command may have run. */
  | { kind: 'run'; request: PasswordRunRequest; starting?: true })
const PREFIX = 'open-password-request:'
const PROCESS = randomUUID()
const rowOf = (requestId: string) => eq(kv.key, `${PREFIX}${requestId}`)

export function rememberPasswordRequest(view: PasswordRequestView): void {
  const { sessionId, requestId } = view
  const kept: OpenPasswordRequest = view.kind === 'run' ? { process: PROCESS, sessionId, kind: 'run', request: view }
    : { process: PROCESS, sessionId, kind: view.kind === 'save' ? 'save' : 'fill' }
  db.insert(kv).values({ key: `${PREFIX}${requestId}`, value: JSON.stringify(kept), updatedAt: Date.now() }).run()
}
export function passwordRunStarting(requestId: string): void {
  const row = db.select({ value: kv.value }).from(kv).where(rowOf(requestId)).get()
  if (!row) throw new Error('password_run_unavailable')
  db.update(kv).set({ value: JSON.stringify({ ...JSON.parse(row.value) as object, starting: true }), updatedAt: Date.now() }).where(rowOf(requestId)).run()
}
export function forgetPasswordRequest(requestId: string): void {
  db.delete(kv).where(rowOf(requestId)).run()
}
/** Left by a process that is gone; this one's own are still open. */
export function lapsedPasswordRequests(): { requestId: string; kept: OpenPasswordRequest }[] {
  return db.select({ key: kv.key, value: kv.value }).from(kv).where(kvKeyPrefix(PREFIX)).all()
    .map(row => ({ requestId: row.key.slice(PREFIX.length), kept: JSON.parse(row.value) as OpenPasswordRequest }))
    .filter(({ kept }) => kept.process !== PROCESS)
}
