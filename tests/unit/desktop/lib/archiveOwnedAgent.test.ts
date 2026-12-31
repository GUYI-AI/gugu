// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DeviceRpcChannelError, DeviceRpcTimeoutError } from '@gugu/core/cloud/deviceRpcRequester'
import enContacts from '@/i18n/locales/en-US/contacts'
import zhContacts from '@/i18n/locales/zh-CN/contacts'

const mocks = vi.hoisted(() => ({
  agent: { device_id: 'retired-host', removed_at: null, session_archived_at: null, session_lifecycle_revision: 3 } as { device_id: string | null; removed_at: string | null; session_archived_at: string | null; session_lifecycle_revision: number },
  registered: true,
  directoryError: null as { message: string } | null,
  binding: [] as unknown,
  bindingError: null as { message: string } | null,
  device: { device_id: 'retired-host', is_current_device: false, is_online: false, capabilities: { host_kind: 'server' } },
  rpc: vi.fn(),
  rpcOn: vi.fn(),
  machineRpc: vi.fn(),
  phone: vi.fn(),
  sessionOfAgent: vi.fn(),
  archiveSession: vi.fn(),
  archiveRetainingIdentity: vi.fn(),
  confirmArchive: vi.fn(),
  listDevices: vi.fn(),
  readCloudSnapshotNow: vi.fn(),
  wakeAndWaitOnline: vi.fn(),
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
// The manager's answer and the wake are stood in for; how a snapshot reads onto a device row is the real rule.
vi.mock('@/lib/cloudComputer', async () => ({
  withCloudComputerPresence: (await vi.importActual<typeof import('@/lib/devices/cloudComputer')>('@/lib/devices/cloudComputer')).withCloudComputerPresence,
  readCloudSnapshotNow: mocks.readCloudSnapshotNow,
  wakeAndWaitOnline: mocks.wakeAndWaitOnline,
}))
vi.mock('@renderer/lib/ipc', () => ({ rpcOn: mocks.rpcOn }))
// A phone's host is reached through the real line (only its transport is stood in for); a computer's is the stand-in.
vi.mock('@/components/session-watch/sessionpage-rpc', async () => {
  const { phoneRpc } = await import('@/mobile/local-agent/phoneRpc')
  return { machineRpc: (deviceId: string, _local?: boolean, phoneHost?: boolean) => phoneHost ? phoneRpc(deviceId) : mocks.machineRpc(deviceId) }
})
vi.mock('@/mobile/local-agent/phoneHostRpc', () => ({ invokePhoneHost: mocks.phone }))
vi.mock('@/platform', () => ({ platform: mocks.platform }))
vi.mock('@renderer/features/sessions/archive-session-flow', () => ({ confirmArchive: mocks.confirmArchive }))
vi.mock('@/i18n', () => ({ i18n: { t: (key: string) => key } }))

const { archiveOwnedAgent, archiveServerBoundAgent, confirmOwnedAgentArchive, confirmOwnedAgentsArchive } = await import('@/lib/agents/archiveOwnedAgent')

beforeEach(() => {
  vi.resetAllMocks()
  mocks.agent = { device_id: 'retired-host', removed_at: null, session_archived_at: null, session_lifecycle_revision: 3 }
  mocks.registered = true
  mocks.directoryError = null
  mocks.binding = []
  mocks.bindingError = null
  mocks.platform.kind = 'electron'
  mocks.device = { device_id: 'retired-host', is_current_device: false, is_online: false, capabilities: { host_kind: 'server' } }
  mocks.listDevices.mockImplementation(async () => [mocks.device])
  const host = { sessionTimeline: { sessionOfAgent: mocks.sessionOfAgent }, sessions: { archiveSession: mocks.archiveSession, archiveRetainingIdentity: mocks.archiveRetainingIdentity } }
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


describe('owned agent cloud removal', () => {
  it('offers no removal while the cloud computer reports an error', async () => {
    mocks.readCloudSnapshotNow.mockResolvedValue({ deviceId: 'retired-host', state: 'error', error: 'wake_incomplete' })
    mocks.confirmArchive.mockImplementation(({ onCancel }) => onCancel())
    await expect(confirmOwnedAgentArchive('ordinary', 'Test agent', archiveOwnedAgent)).rejects.toThrow('toast.archiveAgentUnconfirmed')
    await expect(archiveOwnedAgent('ordinary')).rejects.toThrow('toast.archiveAgentUnconfirmed')
    expect(mocks.confirmArchive).not.toHaveBeenCalled()
    expect(mocks.rpc).not.toHaveBeenCalledWith('archive_user', expect.anything())
  })

  it('wakes a sleeping cloud computer and archives on it instead of offering only removal', async () => {
    mocks.readCloudSnapshotNow.mockResolvedValue({ deviceId: 'retired-host', state: 'asleep' })
    mocks.sessionOfAgent.mockResolvedValue({ projectId: 'project', sessionId: 'session' })
    mocks.archiveRetainingIdentity.mockResolvedValue({ archived: [], unreached: [] })
    mocks.confirmArchive.mockImplementation(({ identity, irreversible, proceed }) => {
      expect({ identity, irreversible }).toEqual({ identity: 'choice', irreversible: false })
      expect(mocks.wakeAndWaitOnline).not.toHaveBeenCalled()
      proceed(false, true)
    })
    await confirmOwnedAgentArchive('ordinary', 'Test agent', archiveOwnedAgent)
    expect(mocks.wakeAndWaitOnline).toHaveBeenCalledWith('retired-host', expect.anything())
    expect(mocks.wakeAndWaitOnline.mock.invocationCallOrder[0]).toBeLessThan(mocks.sessionOfAgent.mock.invocationCallOrder[0]!)
    expect(mocks.archiveRetainingIdentity).toHaveBeenCalledWith('project', 'session', { withChildren: false })
    expect(mocks.rpc).not.toHaveBeenCalledWith('archive_user', expect.anything())
  })

  it('never removes an unreachable phone identity as a fallback', async () => {
    mocks.device.capabilities.host_kind = 'phone'
    mocks.phone.mockRejectedValue(new DeviceRpcTimeoutError('offline'))
    mocks.confirmArchive.mockImplementation(({ proceed }) => proceed(false, true))
    await expect(confirmOwnedAgentArchive('ordinary', 'Test agent', archiveOwnedAgent)).rejects.toThrow(
      'toast.archiveAgentDeviceOffline')
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'archive_user')).toBe(false)
    expect(mocks.phone.mock.calls.some(([, channel]) => channel === 'sessions.archiveSession')).toBe(false)
  })

  it('removes the identity of an agent on an offline computer without contacting it', async () => {
    mocks.confirmArchive.mockImplementation(({ proceed }) => proceed(false, true))
    await expect(confirmOwnedAgentArchive('ordinary', 'Test agent', archiveOwnedAgent)).resolves.toBe('common:agentStatus.removed')
    expect(mocks.confirmArchive).toHaveBeenCalledWith(expect.objectContaining({ identity: 'only', irreversible: true, description: 'confirmations.archiveOfflineAgent', title: 'devices.replaced.remove', confirmLabel: 'devices.replaced.remove' }))
    expect(mocks.rpc).toHaveBeenCalledWith('archive_user', { p_user_id: 'ordinary', p_remove_social_identity: true })
    expect(mocks.rpcOn).not.toHaveBeenCalled()
    expect(mocks.machineRpc).not.toHaveBeenCalled()
  })

  it('calls a batch a removal only when nothing in it can be kept', async () => {
    mocks.confirmArchive.mockImplementation(({ onCancel }) => onCancel())
    const agents = [{ id: 'first', name: 'First' }, { id: 'second', name: 'Second' }]
    await confirmOwnedAgentsArchive(agents, archiveOwnedAgent)
    expect(mocks.confirmArchive).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'devices.replaced.remove', confirmLabel: 'devices.replaced.remove', description: 'confirmations.archiveOfflineAgents' }))
    mocks.listDevices.mockImplementationOnce(async () => [{ ...mocks.device, is_online: true }])
    await confirmOwnedAgentsArchive(agents, archiveOwnedAgent)
    expect(mocks.confirmArchive).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'confirmations.archiveAgentsTitle', confirmLabel: 'confirmations.archiveAgentsTitle', description: 'confirmations.archiveAgents\n\nconfirmations.archiveOfflineAgents' }))
  })

  it('reports a batch as removals, archives or both, as each agent turned out', async () => {
    const agents = [{ id: 'first', name: 'First' }, { id: 'second', name: 'Second' }]
    mocks.confirmArchive.mockImplementation(({ proceed }) => proceed(false, true))
    const run = async (archive: (id: string) => Promise<void> = async () => {}) => (await confirmOwnedAgentsArchive(agents, archive))!.notice
    // both offline
    expect(await run()).toEqual({ title: 'agentStatus.removed' })
    expect(await run(async (id) => { if (id === 'second') throw 'no' })).toEqual({ title: 'toast.removeAgentsPartial', description: expect.stringContaining('Second') })
    // the first computer is online, the second offline
    const mixed = () => mocks.listDevices.mockImplementationOnce(async () => [{ ...mocks.device, is_online: true }])
    mixed()
    expect(await run()).toEqual({ title: 'toast.archivedAgents', description: 'toast.removedAgents' })
    mixed()
    expect(await run(async (id) => { if (id === 'second') throw 'no' })).toEqual({ title: 'toast.archivedAgents', description: expect.stringContaining('Second') })
    mocks.device.is_online = true
    expect(await run()).toEqual({ title: 'toast.archivedAgents' })
    expect(await run(async (id) => { if (id === 'second') throw 'no' })).toEqual({ title: 'toast.archiveAgentsPartial', description: expect.stringContaining('Second') })
  })

  it('does not turn a reversible confirmation into removal when the computer goes offline', async () => {
    mocks.device.is_online = true
    mocks.confirmArchive.mockImplementation(({ proceed }) => { mocks.device.is_online = false; proceed(false, true) })
    await expect(confirmOwnedAgentArchive('ordinary', 'Test agent', archiveOwnedAgent)).rejects.toThrow('toast.archiveAgentDeviceOffline')
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'archive_user')).toBe(false)
  })

  it('keeps phone memberships even if the default choice is remembered', async () => {
    mocks.device.capabilities.host_kind = 'phone'
    mocks.device.is_online = true
    mocks.confirmArchive.mockImplementation(({ proceed }) => proceed(false, true))
    mocks.phone.mockResolvedValueOnce({ projectId: 'project', sessionId: 'session' }).mockResolvedValueOnce({ archived: [], unreached: [] })
    await confirmOwnedAgentArchive('ordinary', 'Phone agent', archiveOwnedAgent)
    expect(mocks.confirmArchive).toHaveBeenCalledWith(expect.objectContaining({ identity: 'keep', description: 'confirmations.archivePhoneAgents' }))
    expect(mocks.phone).toHaveBeenLastCalledWith('retired-host', 'sessions.archiveSession', ['project', 'session', { withChildren: false, removeSocialIdentity: false }])
  })

  it('asks the registered host for a retained archive and never uses legacy removal', async () => {
    mocks.device.is_online = true
    mocks.sessionOfAgent.mockResolvedValue({ projectId: 'project', sessionId: 'session' })
    mocks.archiveRetainingIdentity.mockResolvedValue({ unreached: [] })
    mocks.confirmArchive.mockImplementation(({ proceed }) => proceed(false, true))
    await expect(confirmOwnedAgentArchive('ordinary', 'Test agent', archiveOwnedAgent)).resolves.toBe('toast.archivedAgentIdentity')
    expect(mocks.archiveRetainingIdentity).toHaveBeenCalledWith('project', 'session', { withChildren: false })
    expect(mocks.archiveSession).not.toHaveBeenCalled()
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'archive_user')).toBe(false)
    expect([zhContacts.toast.archivedAgentIdentity, enContacts.toast.archivedAgentIdentity]).toEqual([
      '已归档。恢复后不会自动加入原来的群聊。', 'Archived. Restoring will not rejoin groups.',
    ])
    mocks.archiveRetainingIdentity.mockRejectedValueOnce(new Error('unsupported method'))
    await expect(archiveOwnedAgent('ordinary')).rejects.toThrow('unsupported method')
    expect(mocks.archiveSession).not.toHaveBeenCalled()
  })

  it.each([
    { user_id: 'other' },
    { remove_social_identity: false },
    { removed_at: 'invalid' },
  ])('does not announce success for a mismatched removal receipt %o', async (change) => {
    mocks.registered = false
    mocks.confirmArchive.mockImplementation(({ proceed }) => proceed(false, true))
    mocks.rpc.mockImplementation(async (name: string) => name === 'my_app_agent'
      ? { data: [], error: null }
      : { data: { user_id: 'ordinary', remove_social_identity: true, removed_at: '2026-12-02T12:00:00Z', ...change }, error: null })

    await expect(confirmOwnedAgentArchive('ordinary', 'Test agent', archiveOwnedAgent)).rejects.toMatchObject({
      message: 'toast.archiveAgentUnconfirmed',
      cause: expect.objectContaining({ message: expect.stringContaining('receipt does not match') }),
    })
    expect(mocks.phone).not.toHaveBeenCalled()
    expect(mocks.rpcOn).not.toHaveBeenCalled()
  })

  it('keeps a cloud denial in the cause, not the user-facing error', async () => {
    mocks.registered = false
    const denial = { message: 'private transport detail', code: '42501' }
    mocks.rpc.mockImplementation(async (name: string) => name === 'my_app_agent'
      ? { data: [], error: null } : { data: null, error: denial })

    await expect(archiveOwnedAgent('ordinary')).rejects.toMatchObject({
      message: 'toast.archiveAgentUnconfirmed',
      cause: expect.objectContaining({ cause: denial }),
    })
    expect(mocks.rpcOn).not.toHaveBeenCalled()
    expect(mocks.phone).not.toHaveBeenCalled()
  })

  it('can cancel without reaching the registered runtime or mutating the cloud', async () => {
    mocks.device.capabilities.host_kind = 'phone'
    mocks.phone.mockRejectedValue(new Error('no answer to taskhost.attach within 12000 ms'))
    mocks.confirmArchive.mockImplementation(({ onCancel }) => onCancel())

    await expect(confirmOwnedAgentArchive('ordinary', 'Test agent', archiveOwnedAgent)).resolves.toBeNull()

    expect(mocks.confirmArchive).toHaveBeenCalledOnce()
    expect(mocks.rpc).toHaveBeenCalledOnce()
    expect(mocks.rpc).toHaveBeenCalledWith('my_app_agent', expect.anything())
    expect(mocks.phone).not.toHaveBeenCalled()
    expect(mocks.rpcOn).not.toHaveBeenCalled()
  })
})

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
    expect(await confirmOwnedAgentArchive('assistant', 'Former assistant', archiveOwnedAgent)).toBe('toast.deletedAgent')
    expect(mocks.confirmArchive).toHaveBeenCalledWith(expect.objectContaining({ identity: 'keep', description: 'confirmations.archiveRetiredAssistant' }))
    expect(mocks.rpcOn).not.toHaveBeenCalled()
  })

  it('leaves a retired identity intact when the confirmation is cancelled', async () => {
    retire()
    mocks.confirmArchive.mockImplementation(({ onCancel }) => onCancel())
    expect(await confirmOwnedAgentArchive('assistant', 'Former assistant', archiveOwnedAgent)).toBeNull()
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'archive_user')).toBe(false)
  })

  it('does not convert a reversible confirmation to removal when a device disappears', async () => {
    mocks.device.is_online = true
    mocks.confirmArchive.mockImplementation(({ proceed }) => { mocks.registered = false; proceed(false, true) })
    await expect(confirmOwnedAgentArchive('ordinary', 'Test agent', archiveOwnedAgent)).rejects.toThrow('toast.archiveAgentUnconfirmed')
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'archive_user')).toBe(false)
  })

  it('keeps the cloud-only route for an authoritatively absent device', async () => {
    mocks.registered = false
    await archiveOwnedAgent('orphan')
    expect(mocks.rpc).toHaveBeenCalledWith('archive_user', { p_user_id: 'orphan', p_remove_social_identity: true })
    expect(mocks.rpcOn).not.toHaveBeenCalled()
  })

  it('confirms and reports archive without device wording when there is no device binding', async () => {
    mocks.agent.device_id = null
    mocks.confirmArchive.mockImplementation(({ proceed }) => proceed(false, true))

    await expect(confirmOwnedAgentArchive('orphan', 'Test agent', archiveOwnedAgent)).resolves.toBe('common:agentStatus.removed')

    expect(mocks.confirmArchive).toHaveBeenCalledWith(expect.objectContaining({ identity: 'only' }))
    expect(mocks.rpc).toHaveBeenCalledWith('archive_user', { p_user_id: 'orphan', p_remove_social_identity: true })
    expect(mocks.listDevices).not.toHaveBeenCalled()
    expect(mocks.rpcOn).not.toHaveBeenCalled()
  })

  it('does not mistake a temporarily offline registered device for a retired host', async () => {
    await expect(archiveOwnedAgent('ordinary', { removeSocialIdentity: false })).rejects.toThrow('temporarily unreachable')
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'archive_user')).toBe(false)
  })

  it('does not exempt another agent merely because it shares the retired assistant device', async () => {
    retire()
    await expect(archiveOwnedAgent('ordinary', { removeSocialIdentity: false })).rejects.toThrow('temporarily unreachable')
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'archive_user')).toBe(false)
  })

  it('preserves a failed authoritative device-directory reading', async () => {
    mocks.directoryError = { message: 'permission denied' }
    await expect(archiveOwnedAgent('ordinary', { removeSocialIdentity: false })).rejects.toMatchObject({ message: 'permission denied' })
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'archive_user')).toBe(false)
  })

  it('does not treat a failed device-list request as a missing device', async () => {
    mocks.listDevices.mockRejectedValue(new Error('device list unavailable'))
    await expect(archiveOwnedAgent('ordinary', { removeSocialIdentity: false })).rejects.toThrow('device list unavailable')
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'archive_user')).toBe(false)
  })

  it('does not treat an incomplete device list as authoritative removal', async () => {
    mocks.listDevices.mockResolvedValue([])
    await expect(archiveOwnedAgent('ordinary', { removeSocialIdentity: false })).rejects.toThrow('task host could not be resolved')
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'archive_user')).toBe(false)
  })

  it('does not treat an unreadable retirement binding as absent', async () => {
    mocks.bindingError = { message: 'binding permission denied' }
    await expect(archiveOwnedAgent('ordinary', { removeSocialIdentity: false })).rejects.toMatchObject({ message: 'binding permission denied' })
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'archive_user')).toBe(false)
  })

  it('rejects a malformed retirement reading without archiving', async () => {
    mocks.binding = [{ agent_user_id: 'assistant' }]
    await expect(archiveOwnedAgent('ordinary', { removeSocialIdentity: false })).rejects.toThrow('Could not verify')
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
      : { data: null, error: { message: 'Stale session archival revision', code: 'PT409' } })
    await expect(archiveOwnedAgent('assistant')).rejects.toMatchObject({ code: 'PT409' })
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

  it.each([
    new DeviceRpcTimeoutError('owner-specific request did not answer'),
    new DeviceRpcChannelError('taskhost.attach did not answer', 'unreachable'),
  ])('describes a known-offline timeout in the retained-identity path', async (cause) => {
    mocks.device.capabilities.host_kind = 'phone'
    mocks.phone.mockRejectedValue(cause)
    mocks.confirmArchive.mockImplementation(({ proceed }) => proceed(false, false))

    await expect(confirmOwnedAgentArchive('ordinary', 'Test agent', archiveOwnedAgent)).rejects.toMatchObject({
      message: 'toast.archiveAgentDeviceOffline', cause,
    })
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'archive_user')).toBe(false)
  })

  it('does not call an online retained-identity host offline for a timeout', async () => {
    mocks.device.is_online = true
    const timeout = new DeviceRpcTimeoutError('request exceeded its deadline')
    mocks.sessionOfAgent.mockRejectedValue(timeout)

    await expect(archiveOwnedAgent('ordinary', { removeSocialIdentity: false })).rejects.toBe(timeout)
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'archive_user')).toBe(false)
  })

  it('preserves host-first archival for server uninstallation', async () => {
    mocks.sessionOfAgent.mockResolvedValue({ projectId: 'project', sessionId: 'session' })
    await archiveServerBoundAgent('ordinary')
    expect(mocks.archiveSession).toHaveBeenCalledWith('project', 'session', { withChildren: false, removeSocialIdentity: false })
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'archive_user')).toBe(true)
  })

  it('does not remove the cloud identity when the uninstalling host cannot archive its session', async () => {
    mocks.sessionOfAgent.mockResolvedValue({ projectId: 'project', sessionId: 'session' })
    mocks.archiveSession.mockResolvedValue({ archived: [], unreached: [{ projectId: 'project', sessionId: 'session' }] })

    await expect(archiveServerBoundAgent('ordinary')).rejects.toThrow('The task host could not be reached')
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'archive_user')).toBe(false)
  })

  it('still routes an ordinary reachable phone host through the native phone transport', async () => {
    mocks.device.capabilities.host_kind = 'phone'
    mocks.phone.mockResolvedValueOnce({ projectId: 'project', sessionId: 'session' }).mockResolvedValueOnce({ archived: [], unreached: [] })
    await archiveOwnedAgent('ordinary', { removeSocialIdentity: false })
    expect(mocks.phone).toHaveBeenLastCalledWith('retired-host', 'sessions.archiveSession', ['project', 'session', { withChildren: false, removeSocialIdentity: false }])
  })
})
