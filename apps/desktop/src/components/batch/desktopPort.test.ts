import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createDesktopPort } from './desktopPort'
import type { Command, Target } from './batch'

const api = vi.hoisted(() => ({
  session: vi.fn(),
  settings: vi.fn(),
  refresh: vi.fn(),
  peek: vi.fn(),
  save: vi.fn(),
  roster: vi.fn(),
  dm: vi.fn(),
  send: vi.fn(),
  presence: vi.fn(),
  state: vi.fn(),
  models: vi.fn(),
  change: vi.fn(),
  cache: vi.fn(),
  remove: vi.fn(),
}))
vi.mock('@/lib/sessionPublication', () => ({ getRendererSession: api.session }))
vi.mock('@/lib/chat', () => ({
  chatService: { getGroupChatSettings: api.settings, getOrCreateDM: api.dm, sendMessage: api.send },
}))
vi.mock('../chat/useGroupChatSettings', () => ({
  groupSettings: { peek: api.peek, reread: api.refresh },
  writeGroupSettings: api.save,
}))
vi.mock('@/lib/rosterChanges', () => ({ rosterCell: api.roster }))
vi.mock('@/lib/agentPresenceStore', () => ({ getAgentPresenceSnapshot: api.presence }))
vi.mock('@/lib/agentModelReplicas', () => ({ agentModelSelection: { at: () => ({ set: api.cache }) } }))
vi.mock('@/lib/agentModelSelection', () => ({
  platformProtocolForAgentType: () => null,
  fetchSessionCreateModels: api.models,
  readAgentModelSelection: api.state,
  setAgentModelSelection: api.change,
}))
vi.mock('@gugu/core/shared/agentModelSelection', () => ({ engineIdForAgentType: () => 'engine' }))
vi.mock('@/session/shared/core/agents/platform-model', () => ({ offeredInModelPicker: () => true }))
vi.mock('@/session/shared/extensions/app-files-core', () => ({ removePersonalGroupFile: api.remove }))

const owner = 'owner'
const group: Target = { key: 'group', role: 'owner', id: 'one', name: 'Group' }
const agent: Target = { key: 'agent', id: 'two', name: 'Agent', engine: 'engine', device: 'dev', status: 'idle' }
const port = createDesktopPort(owner, { find: (id) => [group, agent].find((x) => x.id === id), local: () => true })
const rule: Command = { kind: 'rule', before: 'old', after: 'new' }
const msg: Command = { kind: 'message', body: '@Agent task', mention: 'two', nonce: 'stable' }
const before = { source: 'default' } as const,
  after = { source: 'byok', modelId: 'm' } as const
const model: Command = { kind: 'model', device: 'dev', engine: 'engine', before, after }
const write = (target: Target, action: Command, restoring = false) =>
  port.write({ target, key: target.id, action, restoring })

beforeEach(() => {
  vi.resetAllMocks()
  api.session.mockReturnValue({ user: { id: owner }, access_token: 'test' })
  api.settings.mockResolvedValue({ group_prompt: 'old', can_manage: true, status: 'active' })
  api.peek.mockReturnValue({ state: 'value', value: { group_prompt: 'old' } })
  api.save.mockResolvedValue({ group_prompt: 'new' })
  api.roster.mockResolvedValue({ seats: [{ user_id: 'two' }] })
  api.dm.mockResolvedValue('dm')
  api.presence.mockReturnValue({
    deviceOnline: true,
    status: 'idle',
    payload: { deviceId: 'dev', agentType: 'test' },
  })
  api.models.mockResolvedValue({ harnessState: 'ready', models: [{ id: 'm', name: 'model', source: 'harness' }] })
  api.state
    .mockResolvedValueOnce({ desired: before, applied: before })
    .mockResolvedValue({ desired: after, applied: after })
  api.change.mockResolvedValue({ ok: true, applied: 'hot' })
})
describe('batch desktop boundary', () => {
  it('changes only group_prompt and can restore a previously empty value', async () => {
    expect((await write(group, rule)).status).toBe('done')
    expect(api.save).toHaveBeenCalledWith('one', { group_prompt: 'new' })
    api.save.mockResolvedValue({ group_prompt: null })
    expect((await write(group, { ...rule, after: '' })).status).toBe('skipped')
    expect((await write(group, { ...rule, after: '' }, true)).status).toBe('done')
    expect(api.save).toHaveBeenLastCalledWith('one', { group_prompt: null })
  })
  it('materializes a never-opened group before the optimistic write', async () => {
    api.peek.mockReturnValue({ state: 'unknown' })
    api.refresh.mockImplementation(() => {
      api.peek.mockReturnValue({ state: 'value', value: { group_prompt: 'old' } })
    })
    expect((await write(group, rule)).status).toBe('done')
    expect(api.refresh).toHaveBeenCalledWith(group.id)
  })
  it('never overwrites newer text or a revoked grant even in restore mode', async () => {
    api.settings
      .mockResolvedValueOnce({ status: 'active', can_manage: true, group_prompt: 'changed' })
      .mockResolvedValueOnce({ status: 'active', can_manage: false, group_prompt: 'old' })
    expect((await write(group, rule, true)).status).toBe('skipped')
    expect((await write(group, rule)).status).toBe('skipped')
    expect(api.save).not.toHaveBeenCalled()
  })
  it('stops after switching accounts during a preview recheck', async () => {
    api.refresh.mockImplementation(() => api.session.mockReturnValue(null))
    expect((await write(group, rule)).status).toBe('skipped')
    expect(api.save).not.toHaveBeenCalled()
  })
  it('addresses only the selected member and refuses a missing recipient', async () => {
    expect((await write(group, msg)).status).toBe('done')
    expect(api.send).toHaveBeenCalledWith('one', owner, msg.body, 'stable', 'text', { toUserIds: ['two'] })
    api.roster.mockResolvedValue({ seats: [] })
    expect((await write(group, msg)).status).toBe('skipped')
    expect(api.send).toHaveBeenCalledTimes(1)
  })
  it('uses open_dm and addresses the agent explicitly', async () => {
    await write(agent, { ...msg, body: 'task', mention: undefined })
    expect(api.dm).toHaveBeenCalledWith(owner, 'two')
    expect(api.send).toHaveBeenCalledWith('dm', owner, 'task', 'stable', 'text', { toUserIds: ['two'] })
  })
  it('will not invoke deletion for a protected row', async () => {
    await write(group, {
      kind: 'file',
      file: { path: 'doc', id: 'f', revision: 'r', locked: 'protected', created: '', size: null },
    })
    expect(api.remove).not.toHaveBeenCalled()
  })
  it('verifies both receipt and applied model', async () => {
    expect((await write(agent, model)).status).toBe('done')
    expect(api.change).toHaveBeenCalledWith('two', after)
    expect(api.state).toHaveBeenCalledTimes(2)
  })
  it('does not mark a timed out command as applied', async () => {
    api.change.mockResolvedValue({ ok: false, error: 'timeout' })
    expect((await write(agent, model)).status).toBe('pending')
  })
  it('never reports a saved next-session preference or a failed application as live', async () => {
    api.change.mockResolvedValue({ ok: true, applied: 'next-session' })
    expect((await write(agent, model)).status).toBe('pending')
    api.state
      .mockResolvedValueOnce({ desired: before, applied: before })
      .mockResolvedValueOnce({ desired: after, applied: before, applyError: 'device refused' })
    expect((await write(agent, model)).status).toBe('failed')
  })
  it('blocks a stale model restore and a changed device', async () => {
    api.state.mockReset().mockResolvedValue({ desired: before, applied: before })
    expect((await write(agent, { ...model, before: after, after: before }, true)).status).toBe('skipped')
    expect((await write(agent, { ...model, device: 'other' })).status).toBe('skipped')
    expect(api.change).not.toHaveBeenCalled()
  })
  it('checks visibility again for disappearing models and busy agents', async () => {
    api.models.mockResolvedValue({ harnessState: 'ready', models: [] })
    expect((await write(agent, model)).status).toBe('skipped')
    api.presence.mockReturnValue({ deviceOnline: true, status: 'working' })
    await expect(port.read('models', agent)).rejects.toThrow()
    expect(api.change).not.toHaveBeenCalled()
  })
})
