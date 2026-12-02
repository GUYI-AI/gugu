import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import {
  getAgentPresenceSnapshot,
  prewarmAgentPresence,
  refreshObservedAgentPresenceFromRevision,
  setPresenceBusContext,
  subscribeAgentPresence,
} from '../../../../apps/desktop/src/lib/agentPresenceStore'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({
  dataClient: { schema: () => ({ rpc }) },
}))
vi.mock('../../../../apps/desktop/src/platform/desktopIpc', () => ({ desktopIpc: () => undefined }))
vi.mock('../../../../apps/desktop/src/lib/perfCounters', () => ({ recordPresenceBatch: vi.fn() }))

function wirePresence(id: string, updatedAt = '2026-11-27T01:00:00Z', model = 'Fixture model') {
  return {
    agent_user_id: id, account_status: 'active', updated_at: updatedAt,
    desired_status: 'online', device_status: 'online', agent_type: 'codex', model_name: model,
  }
}

function snapshot(id: string, updatedAt?: string, model?: string) {
  return { status: 'presence', presence: wirePresence(id, updatedAt, model) }
}

function response(results: Record<string, unknown>) {
  return { data: { results }, error: null }
}

beforeEach(() => {
  rpc.mockReset()
  setPresenceBusContext({ currentUserId: 'fixture-owner' })
})

afterEach(() => {
  setPresenceBusContext({ currentUserId: null })
})

it('settles one batched read per identity, retaining distinct errors and valid values', async () => {
  const ids = ['ready', 'missing', 'denied', 'not-found', 'unknown', 'malformed']
  rpc.mockResolvedValueOnce(response({
    ready: snapshot('ready'),
    denied: { status: 'unauthorized' },
    'not-found': { status: 'not_found' },
    unknown: { status: 'unexpected' },
    malformed: { status: 'presence', presence: { agent_user_id: 'malformed' } },
  }))
  prewarmAgentPresence(ids)
  await vi.waitFor(() => expect(getAgentPresenceSnapshot('ready')).toMatchObject({
    source: 'snapshot', error: null, payload: { modelName: 'Fixture model' },
  }))
  expect(rpc).toHaveBeenCalledExactlyOnceWith('get_agent_presence_batch', { p_agent_user_ids: ids })
  expect(ids.slice(1).map(id => getAgentPresenceSnapshot(id)?.error)).toEqual([
    'Agent presence batch omitted missing',
    'Agent presence is not viewable by current user',
    'Agent presence not found: not-found',
    'Unknown agent presence batch status for unknown',
    'Invalid agent presence snapshot',
  ])
})

it('applies the latest carried revision after an earlier in-flight snapshot settles', async () => {
  const id = 'racing'
  const started = Promise.withResolvers<void>()
  const pending = Promise.withResolvers<ReturnType<typeof response>>()
  rpc.mockImplementationOnce(() => { started.resolve(); return pending.promise })
  prewarmAgentPresence([id])
  await started.promise

  const first = wirePresence(id, '2026-11-27T02:00:00Z', 'First revision')
  const last = wirePresence(id, '2026-11-27T03:00:00Z', 'Latest revision')
  const refresh = refreshObservedAgentPresenceFromRevision([
    { agent_user_id: id, presence: first }, { agent_user_id: id, presence: last },
  ])
  expect(getAgentPresenceSnapshot(id)?.source).toBe('pending')
  pending.resolve(response({ [id]: snapshot(id) }))
  await refresh
  expect(getAgentPresenceSnapshot(id)).toMatchObject({ source: 'event', payload: { modelName: 'Latest revision' } })

  await refreshObservedAgentPresenceFromRevision([{ agent_user_id: id, presence: first }])
  expect(getAgentPresenceSnapshot(id)?.payload?.modelName).toBe('Latest revision')
  expect(rpc).toHaveBeenCalledOnce()
})

it('defers a cooled legacy revision until a listener observes the same agent again', async () => {
  const id = 'cooled'
  rpc.mockResolvedValueOnce(response({ [id]: snapshot(id) }))
  rpc.mockResolvedValueOnce(response({ [id]: snapshot(id, '2026-11-27T02:00:00Z', 'After subscribing') }))
  prewarmAgentPresence([id])
  await vi.waitFor(() => expect(getAgentPresenceSnapshot(id)?.source).toBe('snapshot'))
  await refreshObservedAgentPresenceFromRevision([{ agent_user_id: id }])
  expect(rpc).toHaveBeenCalledOnce()

  const unsubscribe = subscribeAgentPresence(id, vi.fn())
  try {
    await vi.waitFor(() => expect(getAgentPresenceSnapshot(id)?.payload?.modelName).toBe('After subscribing'))
    expect(rpc).toHaveBeenCalledTimes(2)
  } finally {
    unsubscribe()
  }
})

it('rejects malformed or mismatched revision facts before attempting a read', async () => {
  await expect(refreshObservedAgentPresenceFromRevision([{ agent_user_id: '  ' }])).rejects.toThrow('requires agent_user_id')
  await expect(refreshObservedAgentPresenceFromRevision([{
    agent_user_id: 'expected', presence: wirePresence('different'),
  }])).rejects.toThrow('has malformed presence')
  expect(rpc).not.toHaveBeenCalled()
})
