import { TeamApiError } from '../../session/shared/team/errors'
import { object, revision } from '../../session/shared/team/readers'
import { invitationSettled, readInvitationReceipt } from '../../session/shared/team/invitation-receipt'
import type { TeamInvitationReceipt } from '../../session/shared/team/types'

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'>
/** A resend names its seat; an invite only the address. */
interface TeamInviteResend { member_id: string; expected_revision: number }
interface TeamInviteIntent { email: string; role: 'member'; idempotency_key: string; receipt: TeamInvitationReceipt | null; resend?: TeamInviteResend }
const listeners = new Set<() => void>()
export const subscribeInviteIntents = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
const publish = () => { for (const listener of listeners) listener() }
const canonical = (email: string) => email.trim().toLowerCase()
const inviteKey = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const validEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)

/** Keep unsettled commands and safe receipts so retries reuse the same key. */
// Persist commands only while their outcome is unknown, using safe receipts. Capability links must remain out of this store.
export function createTeamInviteIntentStore(storage: Storage, teamId: string, actorId: string, newKey: () => string = () => crypto.randomUUID()) {
  const scope = `gugu:team-invite:v1:${encodeURIComponent(teamId)}:${encodeURIComponent(actorId)}`
  const recordKey = (email: string) => `${scope}:${encodeURIComponent(canonical(email))}`
  const activeKey = `${scope}:active`
  function raw(email: string) { try { return email ? storage.getItem(recordKey(email)) : null } catch { return 'unavailable' } }
  function decode(value: string | null, email: string): TeamInviteIntent | null {
    if (value === null) return null
    try {
      const row = object(JSON.parse(value), 'stored invitation')
      if (row.version !== 1 || row.team_id !== teamId || row.actor_id !== actorId || row.role !== 'member'
        || typeof row.email !== 'string' || !validEmail(row.email) || row.email !== row.email.trim()
        || row.email.toLowerCase() !== canonical(email) || typeof row.idempotency_key !== 'string'
        || !inviteKey.test(row.idempotency_key)) throw new Error('Invalid invitation command')
      let resend: TeamInviteResend | undefined
      if (row.resend !== undefined) {
        const { member_id, expected_revision } = object(row.resend, 'stored resend')
        const version = revision(expected_revision, 'expected_revision')
        if (!version || typeof member_id !== 'string') throw new Error('Invalid invitation command')
        resend = { member_id, expected_revision: version }
      }
      return { email: row.email, role: 'member', idempotency_key: row.idempotency_key,
        receipt: row.receipt === null ? null : readInvitationReceipt(row.receipt), ...(resend ? { resend } : {}) }
    } catch { throw new TeamApiError('invitation_storage_unavailable') }
  }
  function save(command: TeamInviteIntent) {
    const value = JSON.stringify({ version: 1, team_id: teamId, actor_id: actorId,
      email: command.email, role: 'member', idempotency_key: command.idempotency_key,
      receipt: command.receipt === null ? null : readInvitationReceipt(command.receipt), ...(command.resend ? { resend: command.resend } : {}) })
    decode(value, command.email)
    try { storage.setItem(recordKey(command.email), value) } catch { throw new TeamApiError('invitation_storage_unavailable') }
    publish()
  }
  function settle(email: string) {
    try {
      storage.removeItem(recordKey(email))
      if (storage.getItem(activeKey) === canonical(email)) storage.removeItem(activeKey)
    } catch { throw new TeamApiError('invitation_storage_unavailable') }
    publish()
  }
  return {
    raw, decode,
    active() {
      try {
        const email = storage.getItem(activeKey)
        if (email === null) return null
        const command = decode(raw(email), email)
        if (!command) throw new Error('Missing active command')
        return command
      } catch { throw new TeamApiError('invitation_storage_unavailable') }
    },
    prepare(email: string, resend?: TeamInviteResend) {
      if (!teamId || !actorId || !validEmail(email.trim())) throw new TeamApiError('invalid_request')
      const existing = decode(raw(email), email)
      const command = existing ?? { email: email.trim(), role: 'member' as const, idempotency_key: newKey(), receipt: null, ...(resend ? { resend } : {}) }
      if (!existing) save(command)
      try { storage.setItem(activeKey, canonical(command.email)) } catch { throw new TeamApiError('invitation_storage_unavailable') }
      return command
    },
    noteRefusal(email: string, key: string, error: unknown) {
      const command = decode(raw(email), email)
      if (!command || command.idempotency_key !== key) throw new TeamApiError('version_conflict')
      if (invitationSettled(null, error)) settle(email)
    },
    noteReceipt(email: string, key: string, value: TeamInvitationReceipt) {
      const command = decode(raw(email), email), next = readInvitationReceipt(value)
      if (!command || command.idempotency_key !== key) throw new TeamApiError('version_conflict')
      if (invitationSettled(next)) { settle(email); return }
      const previous = command.receipt
      if (previous?.operation_id && next.operation_id && previous.operation_id !== next.operation_id
        || previous?.delivery.operation_id && next.delivery.operation_id && previous.delivery.operation_id !== next.delivery.operation_id) throw new TeamApiError('invalid_response')
      save({ ...command, receipt: { ...next, operation_id: next.operation_id ?? previous?.operation_id ?? null,
        delivery: !next.delivery.operation_id && previous?.delivery.operation_id ? previous.delivery : next.delivery } })
    },
  }
}
