// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  agent: { device_id: 'retired-host' } as { device_id: string | null },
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
  mocks.agent = { device_id: 'retired-host' }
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
  mocks.rpc.mockImplementation(async (name: string, args: { p_user_id: string; p_remove_social_identity: boolean }) => {
    if (name === 'my_app_agent') return { data: mocks.binding, error: mocks.bindingError }
    if (name === 'archive_user') return { data: { user_id: args.p_user_id, remove_social_identity: args.p_remove_social_identity, removed_at: args.p_remove_social_identity ? '2026-12-02T12:00:00Z' : null }, error: null }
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
    expect(mocks.rpc).toHaveBeenCalledWith('archive_user', { p_user_id: 'assistant', p_remove_social_identity: true })
    expect(mocks.rpcOn).not.toHaveBeenCalled()
    expect(mocks.sessionOfAgent).not.toHaveBeenCalled()
  })

  it('opens the orphan confirmation before any attempt to connect to a retired host', async () => {
    retire()
    mocks.confirmArchive.mockImplementation(({ proceed }) => proceed(false, true))
    expect(await confirmOwnedAgentArchive('assistant', 'Former assistant', archiveOwnedAgent)).toBe(true)
    expect(mocks.confirmArchive).toHaveBeenCalledWith(expect.objectContaining({ identity: 'only' }))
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

  it('does not claim local task archival when only the retired cloud identity can be removed', async () => {
    retire()
    await expect(archiveOwnedAgent('assistant', { removeSocialIdentity: false })).rejects.toThrow('archiveAgentNoTask')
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
