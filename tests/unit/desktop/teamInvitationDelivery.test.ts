import { describe, expect, it, vi } from 'vitest'
import { createTeamApi, type TeamRequest } from '../../../apps/desktop/src/session/shared/team/api'
import { invitationFailure, invitationSettled, readInvitationReceipt } from '../../../apps/desktop/src/session/shared/team/invitation-receipt'
import { TeamApiError } from '../../../apps/desktop/src/session/shared/team/errors'
import { createTeamInviteIntentStore } from '../../../apps/desktop/src/features/team/inviteIntentStore'
import { teamInvitationFixture, teamInvitationCapability } from '../../fixtures/teamEdition'
import type { TeamInvitationReceipt } from '../../../apps/desktop/src/session/shared/team/types'

const key = '00000000-0000-4000-8000-000000000001'
function memory() {
  const values = new Map<string, string>()
  return { values, getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => { values.set(name, value) }, removeItem: (name: string) => { values.delete(name) } }
}
const unknown: TeamInvitationReceipt = { operation_id: null, invitation_created: null,
  delivery: { operation_id: null, state: 'unknown', reason_code: 'invitation_outcome_unknown' } }

describe('invitation delivery HTTP receipt', () => {
  it('keeps identity and mail operation IDs distinct and preserves the complete original command', async () => {
    const row = teamInvitationFixture(), transport = vi.fn(async (_request: TeamRequest) => ({ ok: true, data: row }))
    const result = await createTeamApi(transport).invite('Member@example.test', key)
    expect(result.operation_id).toBe('identity-operation-fixture')
    expect(result.delivery.operation_id).toBe('mail-operation-fixture')
    expect(result.delivery.state).toBe('accepted')
    expect(transport).toHaveBeenCalledExactlyOnceWith({ endpoint: 'team-accounts', action: 'invite', method: 'POST',
      body: { email: 'Member@example.test', role: 'member', idempotency_key: key } })
  })
  it.each([true, false, null])('reads partial failed data with invitation_created=%s without demanding links or expiry', async invitation_created => {
    const data = { ...unknown, invitation_created }
    const api = createTeamApi(async () => ({ ok: false, status: 503, data, error: { code: 'dependency_unavailable', message: 'private backend detail' } }))
    const error = await api.invite('member@example.test', key).catch(error => error)
    expect(error).toMatchObject({ code: 'dependency_unavailable', status: 503 })
    expect(invitationFailure(error)).toEqual({ receipt: data, invitation: null })
    expect(error.message).not.toContain('private backend detail')
  })
  it('makes verified failure links available only to the feature, never serialized errors', async () => {
    const data = { ...teamInvitationFixture(), delivery: { operation_id: 'mail-operation-fixture', state: 'failed', reason_code: 'smtp_rejected' } }
    const api = createTeamApi(async () => ({ ok: false, status: 503, data, error: { code: 'dependency_unavailable' } }))
    const error = await api.invite('member@example.test', key).catch(error => error)
    expect(invitationFailure(error)?.invitation?.invitation_url).toBe(data.invitation_url)
    expect(invitationFailure(error)?.receipt.delivery.state).toBe('failed')
    expect(JSON.stringify(error)).not.toContain(teamInvitationCapability)
    expect(JSON.stringify(error)).not.toContain('invitation_url')
  })
  it('does not invent links when the backend has not established an anchor', async () => {
    const data = { operation_id: 'identity-operation-fixture', invitation_created: true,
      delivery: { operation_id: 'mail-operation-fixture', state: 'failed', reason_code: 'identity_unavailable' } }
    const error = await createTeamApi(async () => ({ ok: false, status: 503, data, error: { code: 'dependency_unavailable' } })).invite('member@example.test', key).catch(error => error)
    expect(invitationFailure(error)?.receipt).toEqual(data)
    expect(invitationFailure(error)?.invitation).toBeNull()
  })
  it.each([
    { ...unknown, invitation_created: false, delivery: { ...unknown.delivery, state: 'accepted' } },
    { ...unknown, delivery: { ...unknown.delivery, state: 'delivered' } },
    { ...unknown, delivery: { ...unknown.delivery, reason_code: 'human readable server detail' } },
  ])('does not trust malformed delivery evidence %#', async data => {
    expect(() => readInvitationReceipt(data)).toThrow()
    const error = await createTeamApi(async () => ({ ok: false, status: 503, data, error: { code: 'dependency_unavailable' } })).invite('member@example.test', key).catch(error => error)
    expect(invitationFailure(error)).toBeUndefined()
  })
  it('rejects inconsistent link regions while retaining a valid minimal failed receipt', async () => {
    const data = teamInvitationFixture(); data.app_deep_links.beta = data.app_deep_links.beta.replace('region=cn', 'region=hk')
    await expect(createTeamApi(async () => ({ ok: true, data })).invite('member@example.test', key)).rejects.toMatchObject({ code: 'invalid_response' })
    const error = await createTeamApi(async () => ({ ok: false, status: 503, data, error: { code: 'dependency_unavailable' } })).invite('member@example.test', key).catch(error => error)
    expect(invitationFailure(error)?.receipt.invitation_created).toBe(true)
    expect(invitationFailure(error)?.invitation).toBeNull()
  })
  it('preserves authorization errors without treating missing receipt data as success', async () => {
    const error = await createTeamApi(async () => ({ ok: false, status: 403, error: { code: 'forbidden' } })).invite('member@example.test', key).catch(error => error)
    expect(error).toMatchObject({ code: 'forbidden', status: 403 })
    expect(invitationFailure(error)).toBeUndefined()
  })
})

describe('durable identity-scoped invitation commands', () => {
  it('recovers the exact key, original email case and receipt of an unknown outcome after closing or restarting', () => {
    const storage = memory(), newKey = vi.fn(() => key)
    const store = createTeamInviteIntentStore(storage, 'team-a', 'actor-a', newKey)
    const original = store.prepare(' Member@example.test ')
    store.noteReceipt(original.email, key, { ...unknown, delivery: { ...unknown.delivery, operation_id: 'mail-operation-fixture' } })
    const reopened = createTeamInviteIntentStore(storage, 'team-a', 'actor-a', newKey)
    expect(reopened.active()).toMatchObject({ email: 'Member@example.test', idempotency_key: key,
      receipt: { invitation_created: null, delivery: { operation_id: 'mail-operation-fixture' } } })
    expect(reopened.prepare('member@EXAMPLE.test').email).toBe('Member@example.test')
    expect(reopened.prepare('member@EXAMPLE.test').idempotency_key).toBe(key)
    expect(newKey).toHaveBeenCalledOnce()
    expect(JSON.stringify([...storage.values])).not.toContain(teamInvitationCapability)
    expect(JSON.stringify([...storage.values])).not.toContain('invitation_url')
  })
  it.each([true, false])('drops the command once a receipt settles it (created=%s), so the next send has a new key', invitation_created => {
    const storage = memory(), keys = [key, '00000000-0000-4000-8000-000000000002'], newKey = vi.fn(() => keys.shift()!)
    const store = createTeamInviteIntentStore(storage, 'team-a', 'actor-a', newKey)
    store.prepare('member@example.test')
    store.noteReceipt('member@example.test', key, invitation_created ? teamInvitationFixture()
      : { ...unknown, invitation_created, delivery: { ...unknown.delivery, state: 'pending', reason_code: 'rate_limited' } })
    expect(store.active()).toBeNull(); expect(storage.values.size).toBe(0)
    expect(store.prepare('member@example.test').idempotency_key).not.toBe(key)
  })
  it.each([
    ['400 from a backend without the action', new TeamApiError('invalid_request', 400), true],
    ['401 after the session expired', new TeamApiError('unauthenticated', 401), true],
    ['403 after the role changed', new TeamApiError('forbidden', 403), true],
    ['409 refusal', new TeamApiError('version_conflict', 409), true],
    ['429 without a receipt', new TeamApiError('rate_limited', 429), true],
    ['no response', new TeamApiError('dependency_unavailable'), false],
    ['408', new TeamApiError('request_timeout', 408), false],
    ['503 without a receipt', new TeamApiError('dependency_unavailable', 503), false],
    ['a non-team error', new Error('synthetic response loss'), false],
  ] as const)('a refusal without a receipt (%s) settles the command: %s', (_name, error, settled) => {
    const storage = memory(), keys = [key, '00000000-0000-4000-8000-000000000002'], newKey = vi.fn(() => keys.shift()!)
    const store = createTeamInviteIntentStore(storage, 'team-a', 'actor-a', newKey)
    store.prepare('member@example.test', { member_id: 'seat-a', expected_revision: 3 })
    expect(invitationSettled(null, error)).toBe(settled)
    store.noteRefusal('member@example.test', key, error)
    expect(store.prepare('member@example.test').idempotency_key === key).toBe(!settled)
  })
  it('keeps the original key while the outcome is unknown', () => {
    const storage = memory(), newKey = vi.fn(() => key), store = createTeamInviteIntentStore(storage, 'team-a', 'actor-a', newKey)
    store.prepare('member@example.test'); store.noteReceipt('member@example.test', key, unknown)
    expect(createTeamInviteIntentStore(storage, 'team-a', 'actor-a', newKey).active()?.idempotency_key).toBe(key)
    expect(store.prepare('member@example.test').idempotency_key).toBe(key)
    expect(newKey).toHaveBeenCalledOnce()
  })
  it('keeps a resend\'s seat with its unknown command, so Continue repeats the resend', () => {
    const storage = memory(), store = createTeamInviteIntentStore(storage, 'team-a', 'actor-a', () => key)
    store.prepare('member@example.test', { member_id: 'seat-a', expected_revision: 3 }); store.noteReceipt('member@example.test', key, unknown)
    expect(createTeamInviteIntentStore(storage, 'team-a', 'actor-a').prepare('member@example.test'))
      .toMatchObject({ idempotency_key: key, resend: { member_id: 'seat-a', expected_revision: 3 } })
  })
  it('keeps another address as a separate command without replacing the uncertain original', () => {
    const storage = memory(), keys = [key, '00000000-0000-4000-8000-000000000002'], next = vi.fn(() => keys.shift()!)
    const store = createTeamInviteIntentStore(storage, 'team-a', 'actor-a', next)
    store.prepare('first@example.test'); store.noteReceipt('first@example.test', key, unknown)
    expect(store.prepare('second@example.test').idempotency_key).not.toBe(key)
    expect(store.prepare('first@example.test').idempotency_key).toBe(key)
    expect(next).toHaveBeenCalledTimes(2)
  })
  it('never restores another actor or team command', () => {
    const storage = memory(), store = createTeamInviteIntentStore(storage, 'team-a', 'actor-a', () => key)
    store.prepare('member@example.test')
    expect(createTeamInviteIntentStore(storage, 'team-b', 'actor-a').active()).toBeNull()
    expect(createTeamInviteIntentStore(storage, 'team-a', 'actor-b').active()).toBeNull()
    expect(store.active()?.idempotency_key).toBe(key)
  })
  it('refuses unavailable storage and corrupt commands before a replacement key can be created', () => {
    const storage = memory(), next = vi.fn(() => key), store = createTeamInviteIntentStore(storage, 'team-a', 'actor-a', next)
    store.prepare('member@example.test')
    const record = [...storage.values.keys()].find(name => !name.endsWith(':active'))!
    storage.values.set(record, 'corrupt')
    expect(() => store.prepare('member@example.test')).toThrow(expect.objectContaining({ code: 'invitation_storage_unavailable' }))
    expect(next).toHaveBeenCalledOnce()
    const blocked = createTeamInviteIntentStore({ ...storage, setItem() { throw new Error('quota') } }, 'team-b', 'actor-b', () => key)
    expect(() => blocked.prepare('member@example.test')).toThrow(expect.objectContaining({ code: 'invitation_storage_unavailable' }))
  })
  it('does not exchange the mail operation ID of an unknown outcome', () => {
    const storage = memory(), store = createTeamInviteIntentStore(storage, 'team-a', 'actor-a', () => key)
    store.prepare('member@example.test')
    store.noteReceipt('member@example.test', key, { ...unknown, delivery: { ...unknown.delivery, operation_id: 'mail-a' } })
    expect(() => store.noteReceipt('member@example.test', key, { ...unknown, delivery: { ...unknown.delivery, operation_id: 'mail-b' } })).toThrow()
    expect(store.active()?.receipt?.delivery.operation_id).toBe('mail-a')
  })
})
