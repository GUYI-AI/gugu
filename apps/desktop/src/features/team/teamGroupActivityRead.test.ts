import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TEAM_ACTIVITY_WINDOW } from './teamAgentDirectory'
import { readTeamGroupActivity } from './teamGroupActivityRead'

const { schema, from, owner } = vi.hoisted(() => ({ schema: vi.fn(), from: vi.fn(), owner: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ dataClient: { schema }, getCurrentAuthUserId: owner }))

type Response = { data: unknown[] | null; error: { message: string } | null }
function table(response: Response) {
  return {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), not: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(),
    abortSignal: vi.fn().mockResolvedValue(response),
  }
}

const signal = { chat_id: 'g', agent_user_id: 'a', last_active_at: '2026-01-01' }
const task = { chat_id: 'g', id: 't', owner_agent_user_id: 'b', status: 'done', updated_at: '2026-01-01' }
function setup(members = ['v', 'a', 'b']) {
  const activity = table({ data: [signal], error: null })
  const tasks = table({ data: [task], error: null })
  const roster = table({ data: members.map(user_id => ({ user_id })), error: null })
  const tables: Record<string, typeof roster> = { group_agent_states: activity, group_tasks: tasks, active_members: roster }
  from.mockImplementation((name: string) => tables[name])
  schema.mockReturnValue({ from })
  owner.mockResolvedValue('v')
  return { activity, tasks, roster }
}
describe('group activity transport, via current-account chat permissions', () => {
  beforeEach(() => vi.resetAllMocks())
  it('issues only bounded, selected-group metadata reads, then rechecks the viewer and relevant live memberships', async () => {
    const { activity, tasks, roster } = setup()
    const abort = new AbortController().signal
    expect(await readTeamGroupActivity('v', 'g', abort)).toEqual({ groupId: 'g', memberIds: ['v', 'a', 'b'], signals: [signal], tasks: [task] })
    expect(from.mock.calls.map(([name]) => name)).toEqual(['group_agent_states', 'group_tasks', 'active_members'])
    expect(activity.select).toHaveBeenCalledWith('chat_id,agent_user_id,last_active_at')
    expect(tasks.select).toHaveBeenCalledWith('chat_id,id,owner_agent_user_id,status,updated_at')
    for (const query of [activity, tasks]) expect(query.limit).toHaveBeenCalledWith(TEAM_ACTIVITY_WINDOW)
    expect(tasks.order).toHaveBeenCalledWith('updated_at', { ascending: false })
    expect(activity.order).toHaveBeenCalledWith('last_active_at', { ascending: false })
    expect(roster.select).toHaveBeenCalledWith('user_id')
    expect(roster.in).toHaveBeenCalledWith('user_id', ['v', 'a', 'b'])
    expect(roster.limit).toHaveBeenCalledWith(3)
    for (const query of [activity, tasks, roster]) {
      expect(query.eq).toHaveBeenCalledWith('chat_id', 'g')
      expect(query.abortSignal).toHaveBeenCalledWith(abort)
    }
  })
  it('filters an Agent drill-down before sorting and limiting, rather than losing it in a busy group', async () => {
    const { activity, tasks } = setup()
    await readTeamGroupActivity('v', 'g', new AbortController().signal, 'a')
    expect(activity.eq).toHaveBeenCalledWith('agent_user_id', 'a')
    expect(tasks.eq).toHaveBeenCalledWith('owner_agent_user_id', 'a')
  })
  it('refuses revoked membership, query failure, or account switch while reads are in flight', async () => {
    const abort = new AbortController().signal
    setup(['a'])
    await expect(readTeamGroupActivity('v', 'g', abort)).rejects.toThrow('membership unavailable')
    const { roster } = setup()
    roster.abortSignal.mockResolvedValue({ data: null, error: { message: 'not allowed' } })
    await expect(readTeamGroupActivity('v', 'g', abort)).rejects.toThrow('not allowed')
    setup()
    owner.mockResolvedValueOnce('v').mockResolvedValueOnce('new')
    await expect(readTeamGroupActivity('v', 'g', abort)).rejects.toThrow('account changed')
  })
  it('does not convert a malformed success to an empty activity history', async () => {
    const { tasks } = setup()
    tasks.abortSignal.mockResolvedValue({ data: null, error: null })
    await expect(readTeamGroupActivity('v', 'g', new AbortController().signal)).rejects.toThrow('rows unavailable')
  })
  it('does no group read when the authenticated account differs before starting', async () => {
    setup()
    await expect(readTeamGroupActivity('different', 'g', new AbortController().signal)).rejects.toThrow('account changed')
    expect(from).not.toHaveBeenCalled()
  })
})
