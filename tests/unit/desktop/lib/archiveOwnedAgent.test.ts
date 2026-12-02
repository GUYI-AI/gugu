// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  agent: { device_id: 'retired-host', removed_at: null, session_archived_at: null, session_lifecycle_revision: 3 } as { device_id: string | null; removed_at: string | null; session_archived_at: string | null; session_lifecycle_revision: number },
  registered: true,
  directoryError: null as { message: string } | null,
  binding: [] as unknown,
  bindingError: null as { message: string } | null,
  device: { device_id: 'retired-host', is_current_device: false, capabilities: { host_kind: 'server' } },
  rpc: vi.fn(),
  rpcOn: vi.fn(),
  machineRpc: vi.fn(),
  phone: vi.fn(),
  sessionOfAgent: vi.fn(),
  archiveSession: vi.fn(),
  confirmArchive: vi.fn(),
  listDevices: vi.fn(),
  platform: { kind: 'electron' },
}))

vi.mock('@/lib/supabase', () => ({
  getCurrentAuthUserId: async () => 'owner',
  identityDb: {
    rpc: mocks.rpc,
    from: (table: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        single: async () => ({ data: mocks.agent, error: null }),
        maybeSingle: async () => ({ data: mocks.registered ? { device_id: mocks.agent.device_id } : null, error: mocks.directoryError }),
      }
      if (!['users', 'gugu_devices'].includes(table)) throw new Error(`Unexpected table: ${table}`)
      return query
    },
  },
}))
vi.mock('@/lib/chat', () => ({ chatService: { listDevices: mocks.listDevices } }))
vi.mock('@renderer/lib/ipc', () => ({ rpcOn: mocks.rpcOn }))
vi.mock('@/components/session-watch/sessionpage-rpc', () => ({ machineRpc: mocks.machineRpc }))
vi.mock('@/mobile/local-agent/phoneHostRpc', () => ({ invokePhoneHost: mocks.phone }))
vi.mock('@/platform', () => ({ platform: mocks.platform }))
vi.mock('@renderer/features/sessions/archive-session-flow', () => ({ confirmArchive: mocks.confirmArchive }))
vi.mock('@/i18n', () => ({ i18n: { t: (key: string) => key } }))

const { archiveOwnedAgent, confirmOwnedAgentArchive } = await import('@/lib/agents/archiveOwnedAgent')

beforeEach(() => {
  vi.resetAllMocks()
  mocks.agent = { device_id: 'retired-host', removed_at: null, session_archived_at: null, session_lifecycle_revision: 3 }
  mocks.registered = true
  mocks.directoryError = null
  mocks.binding = []
  mocks.bindingError = null
  mocks.platform.kind = 'electron'
  mocks.device = { device_id: 'retired-host', is_current_device: false, capabilities: { host_kind: 'server' } }
  mocks.listDevices.mockImplementation(async () => [mocks.device])
  const host = { sessionTimeline: { sessionOfAgent: mocks.sessionOfAgent }, sessions: { archiveSession: mocks.archiveSession } }
  mocks.rpcOn.mockReturnValue(host)
  mocks.machineRpc.mockReturnValue(host)
  mocks.sessionOfAgent.mockRejectedValue(new Error('temporarily unreachable'))
  mocks.archiveSession.mockResolvedValue({ archived: [{ projectId: 'project', sessionId: 'session' }], unreached: [] })
  mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === 'my_app_agent') return { data: mocks.binding, error: mocks.bindingError }
    if (name === 'archive_user') return { data: { user_id: args.p_user_id, remove_social_identity: args.p_remove_social_identity, removed_at: args.p_remove_social_identity ? '2026-12-02T12:00:00Z' : null }, error: null }
    if (name === 'set_agent_session_archival') return { data: { agent_user_id: args.p_agent_user_id, operation_id: args.p_operation_id, revision: args.p_revision, archived_at: '2026-12-02T12:00:00Z' }, error: null }
    throw new Error(`Unexpected RPC: ${name}`)
  })
})

function retire(agentId = 'assistant') {
  mocks.binding = [{ agent_user_id: agentId, device_id: 'retired-host' }]
}

describe('owned agent archive host authority', () => {
  it('archives the retired assistant in the cloud while its permanently stopped host remains registered', async () => {
    retire()
    await archiveOwnedAgent('assistant')
    expect(mocks.rpc).toHaveBeenCalledWith('set_agent_session_archival', expect.objectContaining({ p_agent_user_id: 'assistant', p_device_id: 'retired-host', p_revision: 4,
      p_intervals: [expect.objectContaining({ restored_at: null, db_time: 'archived_at' })] }))
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'archive_user')).toBe(false)
    expect(mocks.rpcOn).not.toHaveBeenCalled()
    expect(mocks.sessionOfAgent).not.toHaveBeenCalled()
  })

  it('opens a retained-identity confirmation before any attempt to connect to a retired host', async () => {
    retire()
    mocks.confirmArchive.mockImplementation(({ proceed }) => proceed(false, false))
    expect(await confirmOwnedAgentArchive('assistant', 'Former assistant', archiveOwnedAgent)).toBe(true)
    expect(mocks.confirmArchive).toHaveBeenCalledWith(expect.objectContaining({ identity: 'keep', description: 'confirmations.archiveRetiredAssistant' }))
    expect(mocks.rpcOn).not.toHaveBeenCalled()
  })

  it('leaves a retired identity intact when the confirmation is cancelled', async () => {
    retire()
    mocks.confirmArchive.mockImplementation(({ onCancel }) => onCancel())
    expect(await confirmOwnedAgentArchive('assistant', 'Former assistant', archiveOwnedAgent)).toBe(false)
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'archive_user')).toBe(false)
  })

  it('keeps the cloud-only route for an authoritatively absent device', async () => {
    mocks.registered = false
    await archiveOwnedAgent('orphan')
    expect(mocks.rpc).toHaveBeenCalledWith('archive_user', { p_user_id: 'orphan', p_remove_social_identity: true })
    expect(mocks.rpcOn).not.toHaveBeenCalled()
  })

  it('keeps the cloud-only route for an agent with no device binding', async () => {
    mocks.agent.device_id = null
    await archiveOwnedAgent('orphan')
    expect(mocks.rpcOn).not.toHaveBeenCalled()
  })

  it('does not mistake a temporarily offline registered device for a retired host', async () => {
    await expect(archiveOwnedAgent('ordinary')).rejects.toThrow('temporarily unreachable')
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'archive_user')).toBe(false)
  })

  it('does not exempt another agent merely because it shares the retired assistant device', async () => {
    retire()
    await expect(archiveOwnedAgent('ordinary')).rejects.toThrow('temporarily unreachable')
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'archive_user')).toBe(false)
  })

  it('preserves a failed authoritative device-directory reading', async () => {
    mocks.directoryError = { message: 'permission denied' }
    await expect(archiveOwnedAgent('ordinary')).rejects.toMatchObject({ message: 'permission denied' })
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'archive_user')).toBe(false)
  })

  it('does not treat a failed device-list request as a missing device', async () => {
    mocks.listDevices.mockRejectedValue(new Error('device list unavailable'))
    await expect(archiveOwnedAgent('ordinary')).rejects.toThrow('device list unavailable')
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'archive_user')).toBe(false)
  })

  it('does not treat an incomplete device list as authoritative removal', async () => {
    mocks.listDevices.mockResolvedValue([])
    await expect(archiveOwnedAgent('ordinary')).rejects.toThrow('task host could not be resolved')
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'archive_user')).toBe(false)
  })

  it('does not treat an unreadable retirement binding as absent', async () => {
    mocks.bindingError = { message: 'binding permission denied' }
    await expect(archiveOwnedAgent('ordinary')).rejects.toMatchObject({ message: 'binding permission denied' })
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'archive_user')).toBe(false)
  })

  it('rejects a malformed retirement reading without archiving', async () => {
    mocks.binding = [{ agent_user_id: 'assistant' }]
    await expect(archiveOwnedAgent('ordinary')).rejects.toThrow('Could not verify')
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'archive_user')).toBe(false)
  })

  it('propagates cloud archival denial for a retired agent', async () => {
    retire()
    mocks.rpc.mockImplementation(async (name: string) => name === 'my_app_agent'
      ? { data: mocks.binding, error: null }
      : { data: null, error: { message: 'archive denied' } })
    await expect(archiveOwnedAgent('assistant')).rejects.toThrow('archive denied')
  })

  it('keeps the retired identity even when the caller explicitly requests retained archival', async () => {
    retire()
    await archiveOwnedAgent('assistant', { removeSocialIdentity: false })
    expect(mocks.rpc).toHaveBeenCalledWith('set_agent_session_archival', expect.anything())
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'archive_user')).toBe(false)
  })

  it('refuses removal of a retired identity through the archive action', async () => {
    retire()
    await expect(archiveOwnedAgent('assistant', { removeSocialIdentity: true })).rejects.toThrow('must keep its identity')
    expect(mocks.rpc.mock.calls.some(([name]) => name !== 'my_app_agent')).toBe(false)
  })

  it('is idempotent when the retired identity is already archived', async () => {
    retire()
    mocks.agent.session_archived_at = '2026-12-02T12:00:00Z'
    await archiveOwnedAgent('assistant')
    expect(mocks.rpc.mock.calls.some(([name]) => name !== 'my_app_agent')).toBe(false)
  })

  it('does not try to restore an already removed identity', async () => {
    retire()
    mocks.agent.removed_at = '2026-12-02T12:00:00Z'
    await expect(archiveOwnedAgent('assistant')).rejects.toThrow('already been removed')
    expect(mocks.rpc.mock.calls.some(([name]) => name !== 'my_app_agent')).toBe(false)
  })

  it('fails when the cloud lifecycle revision cannot be verified', async () => {
    retire()
    mocks.agent.session_lifecycle_revision = NaN
    await expect(archiveOwnedAgent('assistant')).rejects.toThrow('state could not be verified')
    expect(mocks.rpc.mock.calls.some(([name]) => name !== 'my_app_agent')).toBe(false)
  })

  it('propagates a concurrent lifecycle revision conflict without removing identity', async () => {
    retire()
    mocks.rpc.mockImplementation(async (name: string) => name === 'my_app_agent'
      ? { data: mocks.binding, error: null }
      : { data: null, error: { message: 'Stale session archival revision', code: '40001' } })
    await expect(archiveOwnedAgent('assistant')).rejects.toMatchObject({ code: '40001' })
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'archive_user')).toBe(false)
  })

  it('rejects a mismatched cloud receipt instead of claiming success', async () => {
    retire()
    mocks.rpc.mockImplementation(async (name: string) => name === 'my_app_agent'
      ? { data: mocks.binding, error: null }
      : { data: { agent_user_id: 'other', revision: 4, archived_at: '2026-12-02T12:00:00Z' }, error: null })
    await expect(archiveOwnedAgent('assistant')).rejects.toThrow('receipt does not match')
  })

  it('does not fall back to removing a retired identity whose device binding is missing', async () => {
    retire()
    mocks.agent.device_id = null
    await expect(archiveOwnedAgent('assistant')).rejects.toThrow('state could not be verified')
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'archive_user')).toBe(false)
  })

  it.each(['electron', 'mobile'])('still archives an ordinary reachable desktop host from %s', async (kind) => {
    mocks.platform.kind = kind
    mocks.sessionOfAgent.mockResolvedValue({ projectId: 'project', sessionId: 'session' })
    await archiveOwnedAgent('ordinary', { removeSocialIdentity: false })
    expect(mocks.archiveSession).toHaveBeenCalledWith('project', 'session', { withChildren: false, removeSocialIdentity: false })
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'archive_user')).toBe(false)
  })

  it('still routes an ordinary reachable phone host through the native phone transport', async () => {
    mocks.device.capabilities.host_kind = 'phone'
    mocks.phone.mockResolvedValueOnce({ projectId: 'project', sessionId: 'session' }).mockResolvedValueOnce({ archived: [], unreached: [] })
    await archiveOwnedAgent('ordinary')
    expect(mocks.phone).toHaveBeenLastCalledWith('retired-host', 'sessions.archiveSession', ['project', 'session', { withChildren: false, removeSocialIdentity: true }])
  })
})
