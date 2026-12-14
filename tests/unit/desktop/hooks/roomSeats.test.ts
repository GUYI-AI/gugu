// @vitest-environment jsdom
// A room as drawn is the seats of its roster cell, and is drawn again when the cell moves.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { notifyManager } from '@tanstack/react-query'
import { groupRoster } from '../../../../apps/desktop/src/hooks/useRoomCollab'
import { openImRepository, provideImRepositoryOpener } from '../../../../apps/desktop/src/lib/imRepository'
import { createMemoryLocalSyncDb } from '../../../../apps/desktop/src/lib/localSyncDb'
import { followRendererSession, queryClient } from '../../../../apps/desktop/src/lib/replica'
import { announceRosterCells } from '../../../../apps/desktop/src/lib/rosterChanges'
import { GroupCollabEmptyError, rosterSnapshot } from '../../../../apps/desktop/src/lib/rosterSnapshot'
import type { Roster, RosterSeat } from '../../../../apps/desktop/src/lib/sync/listAnswers'
import { bindTestRosters } from '../../../support/rosterCells'

const person = (user_id: string): RosterSeat => ({ user_id, role: 'member', type: 'human', listen_mode: null, joined_seq: 0, last_read_seq: 0 })
const roster = (...seats: RosterSeat[]): Roster => ({ chat_id: 'g-1', v: 1, seats })

let cell: Roster | null
const read = vi.fn((_chatId: string) => cell)
const stops: Array<() => void> = []
beforeEach(async () => {
  notifyManager.setScheduler((callback) => { callback() })
  followRendererSession('SIGNED_IN', 'me')
  const repository = await openImRepository('me', { adapter: createMemoryLocalSyncDb() })
  stops.push(() => repository.close(), provideImRepositoryOpener('me', { open: async () => repository, now: () => repository }), bindTestRosters('me', read))
  read.mockClear()
})
afterEach(() => { for (const stop of stops.splice(0).reverse()) stop(); queryClient.clear() })
const drawn = () => groupRoster.peekValue('g-1', 'group')?.humans.map(member => member.id)

describe('a room as drawn', () => {
  it('somebody joins: drawn again from the cell; another room moving reads nothing here', async () => {
    cell = roster(person('me'))
    stops.push(groupRoster.hold('g-1', 'group'))
    await groupRoster.fetch('g-1', 'group')
    expect(drawn()).toEqual(['me'])
    cell = roster(person('me'), person('mate'))
    announceRosterCells('me', ['g-1'])
    await vi.waitFor(() => expect(drawn()).toEqual(['me', 'mate']))
    const before = read.mock.calls.length
    announceRosterCells('me', ['g-other'])
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(read.mock.calls.length).toBe(before)
  })

  it.each([['no seat for me', null], ['nobody in it', roster()]])('%s: I take no part, which is no failure of the read', async (_what, answer) => {
    cell = answer
    await expect(groupRoster.fetch('g-1', 'topic')).rejects.toBeInstanceOf(GroupCollabEmptyError)
  })

  it('an agent whose stored seat says adaptive, a mode since retired, listens actively', () => {
    const agent = (user_id: string, listen_mode: string): RosterSeat => ({ user_id, role: 'member', type: 'agent', listen_mode, joined_seq: 0, last_read_seq: 0 })
    const { agents } = rosterSnapshot([agent('a', 'adaptive'), agent('b', 'passive'), agent('c', 'active')])
    expect(agents.map(({ id, listen_mode }) => [id, listen_mode])).toEqual([['a', 'active'], ['b', 'passive'], ['c', 'active']])
  })
})
