import { TeamApiError } from './errors'
import { invitationSettled, readInvitationReceipt } from './invitation-receipt'
import type { TeamInvitationReceipt } from './types'

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'>
/** A resend names its seat; an invite only the address. */
interface TeamInviteResend { member_id: string; expected_revision: number }
interface TeamInviteIntent { email: string; role: 'member'; idempotency_key: string; receipt: TeamInvitationReceipt | null; resend?: TeamInviteResend }
interface TeamInviteRecord extends TeamInviteIntent { version: number; team_id: string; actor_id: string }
const listeners = new Set<() => void>()
export const subscribeInviteIntents = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
const publish = () => { for (const listener of listeners) listener() }
const canonical = (email: string) => email.trim().toLowerCase()
const validEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)

/**
 * Original commands and safe receipts only. Capability links never enter this store.
 * A command is kept only while its outcome is unknown, so a retry repeats it with the same key and creates nothing twice.
 * Once an answer settles it (`invitationSettled`: a receipt that says whether it was created, or a refusal without one), the command is dropped: the next send is a new one.
 */
export function createTeamInviteIntentStore(storage: Storage, teamId: string, actorId: string, newKey: () => string = () => crypto.randomUUID()) {
  const { raw, decode, save, settle, active, setActive } = inviteRecordStore(storage, teamId, actorId)
  return {
    raw, decode,
    active,
    /** The address's unsettled command, or a new one (a resend when `resend` names the seat). */
    prepare(email: string, resend?: TeamInviteResend) {
      if (!teamId || !actorId || !validEmail(email.trim())) throw new TeamApiError('invalid_request')
      const existing = decode(raw(email), email)
      const command = existing ?? { email: email.trim(), role: 'member' as const, idempotency_key: newKey(), receipt: null, ...(resend ? { resend } : {}) }
      if (!existing) save(command)
      setActive(command)
      return command
    },
    /** A refusal that came without a receipt and settles the command (see `invitationSettled`). */
    noteRefusal(email: string, key: string, error: unknown) {
      const command = decode(raw(email), email)
      if (!command || command.idempotency_key !== key) throw new TeamApiError('version_conflict')
      if (invitationSettled(null, error)) settle(email)
    },
    noteReceipt(email: string, key: string, value: TeamInvitationReceipt) {
      const command = decode(raw(email), email), next = readInvitationReceipt(value)
      if (!command || command.idempotency_key !== key) throw new TeamApiError('version_conflict')
      if (invitationSettled(next)) { settle(email); return }
      save({ ...command, receipt: mergeInviteReceipts(command.receipt, next) })
    },
  }
}

function inviteRecordStore(storage: Storage, teamId: string, actorId: string) {
  const scope = `gugu:team-invite:v1:${encodeURIComponent(teamId)}:${encodeURIComponent(actorId)}`
  const recordKey = (email: string) => `${scope}:${encodeURIComponent(canonical(email))}`
  const activeKey = `${scope}:active`
  function raw(email: string) { try { return email ? storage.getItem(recordKey(email)) : null } catch { return 'unavailable' } }
  function decode(value: string | null, email: string) { return decodeTeamInviteIntent(value, email, teamId, actorId) }
  function save(command: TeamInviteIntent) {
    const value = JSON.stringify({ version: 1, team_id: teamId, actor_id: actorId,
      email: command.email, role: 'member', idempotency_key: command.idempotency_key,
      receipt: command.receipt === null ? null : readInvitationReceipt(command.receipt), ...(command.resend ? { resend: command.resend } : {}) })
    decode(value, command.email)
    try { storage.setItem(recordKey(command.email), value) } catch { throw new TeamApiError('invitation_storage_unavailable') }
    publish()
  }
  /** Nothing left to repeat with this command's key. */
  function settle(email: string) {
    try {
      storage.removeItem(recordKey(email))
      if (storage.getItem(activeKey) === canonical(email)) storage.removeItem(activeKey)
    } catch { throw new TeamApiError('invitation_storage_unavailable') }
    publish()
  }

  const active = () => {
    try {
      const email = storage.getItem(activeKey)
      if (email === null) return null
      const command = decode(raw(email), email)
      if (!command) throw new Error('Missing active command')
      return command
    } catch { throw new TeamApiError('invitation_storage_unavailable') }
  }
  function setActive(command: TeamInviteIntent) {
    try { storage.setItem(activeKey, canonical(command.email)) } catch { throw new TeamApiError('invitation_storage_unavailable') }
  }
  return { raw, decode, save, settle, active, setActive }
}

function decodeTeamInviteIntent(value: string | null, email: string, teamId: string, actorId: string): TeamInviteIntent | null {
  if (value === null) return null
  try {
    const row: TeamInviteRecord = JSON.parse(value)
    if (!matchesInviteRecord(row, email, teamId, actorId) || !validInviteResend(row.resend)) throw new Error('Invalid invitation command')
    return { email: row.email, role: 'member', idempotency_key: row.idempotency_key,
      receipt: row.receipt === null ? null : readInvitationReceipt(row.receipt),
      ...(row.resend ? { resend: { member_id: row.resend.member_id, expected_revision: row.resend.expected_revision } } : {}) }
  } catch { throw new TeamApiError('invitation_storage_unavailable') }
}

function matchesInviteRecord(row: TeamInviteRecord, email: string, teamId: string, actorId: string): boolean {
  return row.version === 1 && row.team_id === teamId && row.actor_id === actorId && row.role === 'member'
    && typeof row.email === 'string' && validEmail(row.email) && row.email === row.email.trim()
    && canonical(row.email) === canonical(email) && typeof row.idempotency_key === 'string'
    && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(row.idempotency_key)
}

function validInviteResend(resend: TeamInviteResend | undefined): boolean {
  return resend === undefined || (typeof resend?.member_id === 'string' && Number.isSafeInteger(resend.expected_revision)
    && resend.expected_revision >= 1)
}

function mergeInviteReceipts(previous: TeamInvitationReceipt | null, next: TeamInvitationReceipt): TeamInvitationReceipt {
  if (previous?.operation_id && next.operation_id && previous.operation_id !== next.operation_id
    || previous?.delivery.operation_id && next.delivery.operation_id && previous.delivery.operation_id !== next.delivery.operation_id) throw new TeamApiError('invalid_response')
  return { ...next, operation_id: next.operation_id ?? previous?.operation_id ?? null,
    delivery: !next.delivery.operation_id && previous?.delivery.operation_id ? previous.delivery : next.delivery }
}
