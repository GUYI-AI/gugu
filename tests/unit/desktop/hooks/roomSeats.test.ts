// @vitest-environment jsdom
// @@@roster-cell-port / @@@roster-snapshot / @@@roster-upgrade — a room surface draws its seats from the roster cell the
// chat projection holds, with its work board laid over them; nothing else names a member or writes a seat, and what an
// older client's second roster writer stored does not survive as a second truth.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { notifyManager } from '@tanstack/react-query'
import type { RosterValue } from '../../../../apps/desktop/src/lib/messages/chatProjectionAlgebra'
import { chat } from '../../../support/testHarness'

const getGroupCollab = vi.hoisted(() => vi.fn())
vi.mock('../../../../apps/desktop/src/lib/chat', () => ({
  chatService: { getGroupCollab },
  GroupCollabEmptyError: class GroupCollabEmptyError extends Error {},
}))

const { rosterSnapshot } = await import('../../../../apps/desktop/src/lib/rosterSnapshot')
const { groupRoster } = await import('../../../../apps/desktop/src/hooks/useRoomCollab')
const { announceRosterCells } = await import('../../../../apps/desktop/src/lib/rosterChanges')
const { followRendererSession, queryClient } = await import('../../../../apps/desktop/src/lib/replica')
const { openImRepository, readRosterSeats, replaceChatRowsAndIdentities } = await import('../../../../apps/desktop/src/lib/imRepository')
const { createMemoryLocalSyncDb } = await import('../../../../apps/desktop/src/lib/localSyncDb')
const { bindTestRosters } = await import('../../../support/rosterCells')

const board = {
  scheduler: null,
  tasks: [{ id: 'task-1', chat_id: 'g-1', title: 'Ship it', status: 'doing', owner_agent_user_id: 'a-1', reviewer_agent_user_id: null,
    priority: 'normal', progress: 0, last_scheduler_summary: null, sort_order: 0, created_at: 'x', updated_at: 'x' }],
  agentStates: [{ agent_user_id: 'a-1', client: 'Codex', runtime: null, model_source: 'gpt', tools: ['shell'], permission_scope: null,
    current_task_id: 'task-1', last_action: 'edit', last_active_at: 'y' }],
} as never
const roster = (v: number, ...seats: Array<[string, 'owner' | 'member', 'human' | 'agent', string | null]>): RosterValue =>
  ({ chat_id: 'g-1', v, seats: seats.map(([user_id, role, type, listen_mode]) => ({ user_id, role, type, listen_mode })) })

describe('the work board over the seats', () => {
  it('draws the seats of the cell, the agents with their work, a task\'s title and the open queue', () => {
    const snapshot = rosterSnapshot('g-1', roster(1, ['u-1', 'owner', 'human', null], ['a-1', 'member', 'agent', 'passive']).seats, board)
    expect(snapshot.humans).toEqual([{ id: 'u-1', role: 'owner', type: 'human', account_status: null }])
    expect(snapshot.agents).toEqual([expect.objectContaining({ id: 'a-1', client: 'Codex', tools: ['shell'], current_task_title: 'Ship it', listen_mode: 'passive' })])
    expect(snapshot.scheduler.queue_count).toBe(1)
  })
  it('a stored seat written before \'adaptive\' was retired reads as active, like every reader', () => {
    expect(rosterSnapshot('g-1', roster(1, ['a-1', 'member', 'agent', 'adaptive']).seats, null).agents[0]!.listen_mode).toBe('active')
  })
})

describe('a drawn room follows its roster cell', () => {
  let cell: RosterValue | null
  let unbind = () => {}
  beforeEach(() => {
    notifyManager.setScheduler((callback) => { callback() })
    followRendererSession('SIGNED_IN', 'u-1')
    cell = roster(1, ['u-1', 'owner', 'human', null])
    unbind = bindTestRosters('u-1', () => cell)
    getGroupCollab.mockReset().mockImplementation(async (chatId: string, held: RosterValue) => ({ snapshot: rosterSnapshot(chatId, held.seats, board) }))
  })
  afterEach(() => { unbind(); queryClient.clear() })

  it('a member added: the cell moves, the room is drawn again from it, the work board read with the cell\'s seats', async () => {
    const release = groupRoster.hold('g-1', 'group')
    try {
      await groupRoster.fetch('g-1', 'group')
      expect(groupRoster.peekValue('g-1', 'group')!.humans.map(member => member.id)).toEqual(['u-1'])
      cell = roster(2, ['u-1', 'owner', 'human', null], ['u-2', 'member', 'human', null])
      announceRosterCells('u-1', ['g-1'])
      await vi.waitFor(() => expect(groupRoster.peekValue('g-1', 'group')!.humans.map(member => member.id)).toEqual(['u-1', 'u-2']))
      expect(getGroupCollab.mock.calls.map(([, held]) => (held as RosterValue).v)).toEqual([1, 2])
      // Another room's cell moving draws nothing again here.
      announceRosterCells('u-1', ['g-other'])
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(getGroupCollab).toHaveBeenCalledTimes(2)
    } finally { release() }
  })

  it('a room I have no seat in is the empty conclusion, with no work board read', async () => {
    cell = null
    await expect(groupRoster.fetch('g-1', 'topic')).rejects.toThrow()
    expect(getGroupCollab).not.toHaveBeenCalled()
  })
})

describe('what an older client stored as seats', () => {
  it('the first publication drops seats of rooms not in my list and removed-agent tombstones; a listed room keeps its stored seats until its cell is read', async () => {
    const repository = await openImRepository('u-up', { adapter: createMemoryLocalSyncDb() })
    try {
      await repository.transaction((transaction) => {
        transaction.putChat('g-1', chat({ id: 'g-1', kind: 'group' }))
        transaction.putMembership('g-1', 'u-up', { role: 'owner', type: 'human', account_status: null, listen_mode: null })
        transaction.putMembership('g-1', 'a-gone', { role: 'member', type: 'agent', account_status: 'removed', listen_mode: 'active' })
        transaction.putMembership('t-old', 'u-up', { role: 'member', type: 'human', account_status: null, listen_mode: null })
      })
      const listed = [repository.snapshot().chat.find(row => row.id === 'g-1')!.value as never]
      // A warm start publishes before any roster is read: rosters() is empty.
      await replaceChatRowsAndIdentities(repository, listed, [], undefined, () => new Map())
      expect(readRosterSeats(repository, 'g-1')?.map(seat => seat.user_id)).toEqual(['u-up'])
      expect(readRosterSeats(repository, 't-old')).toBeNull()
      // The sweep is once per open repository: a later publication writes only what changed.
      await repository.transaction((transaction) => { transaction.putMembership('t-later', 'u-up', { role: 'member', type: 'human', account_status: null, listen_mode: null }) })
      await replaceChatRowsAndIdentities(repository, listed, [], undefined, () => new Map())
      expect(readRosterSeats(repository, 't-later')).not.toBeNull()
    } finally { repository.close() }
  })
})
