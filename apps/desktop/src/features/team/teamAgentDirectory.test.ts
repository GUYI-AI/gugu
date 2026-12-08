import { describe, expect, it } from 'vitest'
import { projectTeamAgentDirectory, projectTeamGroupActivity, TEAM_ACTIVITY_WINDOW, type TeamActivitySource } from './teamAgentDirectory'

const members = [{ identity_id: 'owner', name: 'Owner', avatar: null, role: 'member' as const, email: 'private@invalid' }]
const room = { id: 'g', kind: 'group', status: 'active', name: 'Group', my_role: 'member', member_user_ids: ['viewer', 'a', 'a', 'b', 'old', 'archived', 'human'] } as const
const chat = { ...room, member_user_ids: [...room.member_user_ids] }
const agent = { id: 'a', type: 'agent', display_name: 'Agent', avatar: null, owner_user_id: 'owner', local_path: 'private/folder' } as const
const ids = {
  a: agent, b: { ...agent, id: 'b', owner_user_id: 'outsider' },
  old: { ...agent, id: 'old', removed_at: '2026-01-01' }, archived: { ...agent, id: 'archived', session_archived_at: '2026-01-01' },
  human: { ...agent, id: 'human', type: 'human' as const },
}
const graph = projectTeamAgentDirectory('viewer', members, [chat], ids)
const at = '2026-01-01T12:00:00Z'
const signal = { chat_id: 'g', agent_user_id: 'a', last_active_at: at, last_action: 'private-action' }
const task = { chat_id: 'g', id: 't', owner_agent_user_id: 'a', status: 'review', updated_at: at, title: 'private-title' }
const source: TeamActivitySource = { groupId: 'g', memberIds: ['viewer', 'a'], signals: [signal], tasks: [task] }

describe('team ownership × my shared groups', () => {
  it('exposes only named fields, joins by identity not display name, coalesces agents across groups', () => {
    const result = projectTeamAgentDirectory('viewer', members, [chat, { ...chat, id: 'f', name: 'Other' }], ids)
    expect(result).toEqual({
      members: [{ id: 'owner', name: 'Owner', role: 'member', avatar: null, agents: [{ id: 'a', name: 'Agent', avatar: null, groupIds: ['f', 'g'] }] }],
      groups: [{ id: 'g', name: 'Group' }, { id: 'f', name: 'Other' }],
    })
  })

  it('never infers a team-wide inventory from DMs, topics, hidden/archived rooms, or an incomplete/revoked viewer edge', () => {
    const result = projectTeamAgentDirectory('viewer', members, [
      { ...chat, kind: 'dm' }, { ...chat, kind: 'topic' }, { ...chat, status: 'archived' },
      { ...chat, hidden: true }, { ...chat, my_role: null }, { ...chat, member_user_ids: ['a'] },
    ], ids)
    expect(result.groups).toEqual([])
    expect(result.members[0].agents).toEqual([])
    expect(projectTeamAgentDirectory('new-account', members, [chat], ids).groups).toEqual([])
    expect(projectTeamAgentDirectory('viewer', [], [chat], ids).groups).toEqual([])
  })
})

describe('bounded metadata-only feed from the selected room', () => {
  it('sorts numerically across offsets; discloses only the event kind, time, Agent and task status', () => {
    const events = projectTeamGroupActivity('viewer', 'g', graph, { ...source, tasks: [{ ...task, updated_at: '2026-01-01T10:30:00-02:00' }] })
    expect(events).toEqual([
      { id: 'task:t', agentId: 'a', kind: 'task-update', at: '2026-01-01T12:30:00.000Z', taskStatus: 'review' },
      { id: 'activity:a', agentId: 'a', kind: 'agent-active', at: '2026-01-01T12:00:00.000Z', taskStatus: null },
    ])
  })
  it('drops stale/wrong room, missing viewer, removed Agent and missing owner membership rather than showing other identities', () => {
    expect(projectTeamGroupActivity('viewer', 'other', graph, source)).toEqual([])
    expect(projectTeamGroupActivity('viewer', 'g', graph, source, 'other-agent')).toEqual([])
    expect(projectTeamGroupActivity('viewer', 'g', graph, { ...source, groupId: 'other' })).toEqual([])
    expect(projectTeamGroupActivity('new-viewer', 'g', graph, source)).toEqual([])
    expect(projectTeamGroupActivity('viewer', 'g', graph, { ...source, memberIds: ['viewer'] })).toEqual([])
    expect(projectTeamGroupActivity('viewer', 'g', graph, { ...source,
      signals: [{ ...signal, chat_id: 'other' }, { ...signal, agent_user_id: 'b' }, { ...signal, last_active_at: 'bad date' }],
      tasks: [{ ...task, chat_id: 'other' }, { ...task, owner_agent_user_id: null }, { ...task, status: 'private-action' }],
    })).toEqual([])
  })
  it('breaks ties deterministically, bounds output, and never invents a runtime state for a timestamp', () => {
    const tasks = Array.from({ length: TEAM_ACTIVITY_WINDOW }, (_, i) => ({ ...task, id: String(i).padStart(2, '0') })).reverse()
    const events = projectTeamGroupActivity('viewer', 'g', graph, { ...source, tasks })
    expect(events).toHaveLength(TEAM_ACTIVITY_WINDOW)
    expect(events.slice(0, 3).map(row => row.id)).toEqual(['activity:a', 'task:00', 'task:01'])
    expect(events[0].taskStatus).toBeNull()
  })
})
