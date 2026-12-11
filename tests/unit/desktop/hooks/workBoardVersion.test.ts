// @vitest-environment jsdom
// @@@board-version — a room's work board (three tables) is read once per version of the room's `tasks` kind: an open
// says the version, the room's channel moves it; drawing the room again, new seats, or another open of the same version
// read no board.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { notifyManager } from '@tanstack/react-query'
import type { RosterValue } from '../../../../apps/desktop/src/lib/messages/chatProjectionAlgebra'

const tableReads = vi.hoisted(() => [] as string[])
const gate = vi.hoisted(() => ({ current: null as Promise<void> | null }))
vi.mock('../../../../apps/desktop/src/lib/supabase', async original => {
  const chain = (table: string): Record<string, unknown> => {
    const self: Record<string, unknown> = {}
    for (const name of ['select', 'eq', 'order']) self[name] = () => self
    self.maybeSingle = async () => ({ data: null, error: null })
    const answer = { data: table === 'group_tasks' ? [{ id: `task-${tableReads.length}`, title: 't' }] : [], error: null }
    self.then = (resolve: (value: unknown) => unknown) => (gate.current ?? Promise.resolve()).then(() => resolve(answer))
    return self
  }
  return {
    ...await original<typeof import('../../../../apps/desktop/src/lib/supabase')>(),
    dataClient: { schema: () => ({ from: (table: string) => { tableReads.push(table); return chain(table) } }) },
  }
})

const { groupRoster } = await import('../../../../apps/desktop/src/hooks/useRoomCollab')
const { announceRoomChange, roomOpening } = await import('../../../../apps/desktop/src/lib/roomChanges')
const { announceRosterCells } = await import('../../../../apps/desktop/src/lib/rosterChanges')
const { followRendererSession, queryClient } = await import('../../../../apps/desktop/src/lib/replica')
const { bindTestRosters } = await import('../../../support/rosterCells')

const BOARD = ['group_scheduler_states', 'group_tasks', 'group_agent_states']
const boardReads = () => tableReads.filter(table => BOARD.includes(table)).length / BOARD.length
const roster = (v: number, ...ids: string[]): RosterValue => ({ chat_id: 'g-1', v, seats: ids.map(user_id => ({ user_id, role: 'member', type: 'human', listen_mode: null })) })
const settle = () => new Promise(resolve => setTimeout(resolve, 0))

describe('the work board is read once per tasks version', () => {
  let cell: RosterValue
  let unbind = () => {}
  let viewer = 0
  let me = ''
  beforeEach(() => {
    // Each case is its own account: the board held is per account.
    me = `u-${++viewer}`
    notifyManager.setScheduler((callback) => { callback() })
    followRendererSession('SIGNED_IN', me)
    cell = roster(1, me)
    unbind = bindTestRosters(me, () => cell)
    tableReads.length = 0
  })
  afterEach(() => { gate.current = null; unbind(); queryClient.clear() })

  /** The conversation opens: its open answers with the tasks version `v` (chatLineChannel's open). */
  const open = (v: number) => { const done = roomOpening(me, 'g-1'); announceRoomChange(me, 'g-1', 'tasks', v); done() }

  it('the same room opened ten times reads its board once', async () => {
    const release = groupRoster.hold('g-1', 'group')
    try {
      for (let i = 0; i < 10; i += 1) { open(3); await groupRoster.refresh('g-1', 'group') }
      expect(boardReads()).toBe(1)
    } finally { release() }
  })

  it('a read waits for an open on its way and is as of the version it says', async () => {
    const done = roomOpening(me, 'g-1')
    const drawn = groupRoster.fetch('g-1', 'group')
    await settle()
    expect(boardReads()).toBe(0)
    announceRoomChange(me, 'g-1', 'tasks', 3); done()
    await drawn
    expect(boardReads()).toBe(1)
    open(3); await groupRoster.refresh('g-1', 'group')
    expect(boardReads()).toBe(1)
  })

  it('the tasks version moving reads the board once; new seats read none', async () => {
    const release = groupRoster.hold('g-1', 'group')
    try {
      open(3); await groupRoster.fetch('g-1', 'group')
      announceRoomChange(me, 'g-1', 'tasks', 4)
      await vi.waitFor(() => expect(boardReads()).toBe(2))
      cell = roster(2, me, 'u-other')
      announceRosterCells(me, ['g-1'])
      await vi.waitFor(() => expect(groupRoster.peekValue('g-1', 'group')!.humans.map(member => member.id)).toEqual([me, 'u-other']))
      await settle()
      expect(boardReads()).toBe(2)
    } finally { release() }
  })

  it('offline while the version moved by two: coming back (the open again) reads exactly once', async () => {
    const release = groupRoster.hold('g-1', 'group')
    try {
      open(3); await groupRoster.fetch('g-1', 'group')
      // Back: the channel stands again and the conversation is opened again, as of v + 2.
      open(5)
      await vi.waitFor(() => expect(boardReads()).toBe(2))
      await settle()
      expect(boardReads()).toBe(2)
    } finally { release() }
  })

  it('a version said while the board is read: that read is not held, and the drawing reads the new version once', async () => {
    const release = groupRoster.hold('g-1', 'group')
    try {
      open(3)
      let answer!: () => void
      gate.current = new Promise(resolve => { answer = resolve })
      const drawn = groupRoster.fetch('g-1', 'group')
      await vi.waitFor(() => expect(tableReads.length).toBe(3))
      announceRoomChange(me, 'g-1', 'tasks', 4)
      gate.current = null; answer()
      await drawn
      await vi.waitFor(() => expect(boardReads()).toBe(2))
      await groupRoster.refresh('g-1', 'group'); await settle()
      expect(boardReads()).toBe(2)
    } finally { release() }
  })

  it('a room drawn with no open reads its board unversioned, and once more when an open first says its version', async () => {
    const release = groupRoster.hold('g-1', 'group')
    try {
      await groupRoster.fetch('g-1', 'group')
      await groupRoster.refresh('g-1', 'group')
      expect(boardReads()).toBe(1)
      open(3)
      await vi.waitFor(() => expect(boardReads()).toBe(2))
    } finally { release() }
  })

  it('a version said for a room not drawn reads nothing', async () => {
    announceRoomChange(me, 'g-1', 'tasks', 9)
    await settle()
    expect(tableReads).toEqual([])
  })
})
