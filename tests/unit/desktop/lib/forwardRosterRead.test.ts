import { expect, it, vi } from 'vitest'
import { createCellTable } from '../../../../apps/desktop/src/lib/sync/cells'
import { createRosters, restoredRoster } from '../../../../apps/desktop/src/lib/sync/rosters'
import { rosterKey } from '../../../../apps/desktop/src/lib/sync/listEvents'
import { createClock } from '../../../../apps/desktop/src/lib/connection/clock'

const no = () => {}
const off = () => no
const seat = (user_id: string) => ({ user_id, role: null, type: 'human', listen_mode: null })
const answer = (v: number, ids: string[]) => ({ complete: true, rooms: [{ chat_id: 'room', complete: true, roster_v: v,
  seats: ids.map(id => [id, null, 'human', null]) }], people: [] })
function setup() {
  const table = createCellTable('viewer')
  table.restore([], new Map([[rosterKey('room'), restoredRoster({ chat_id: 'room', v: 1, seats: [seat('viewer'), seat('former')] })]]))
  const read = vi.fn<(ids: readonly string[]) => Promise<unknown>>()
  const rosters = createRosters({ table, lined: () => true, connection: { onAnswered: off, settled: () => true, answering: () => false },
    link: { onLook: off, onReturn: off }, clock: createClock(() => true), read, people: async () => {}, heard: async () => {}, unnamed: no, changed: no, moved: no, store: async () => {} })
  return { rosters, read, table }
}

it('forces a new scoped roster request, even though a previous membership is still held', async () => {
  const { rosters, read } = setup()
  try {
    expect(rosters.get('room')?.seats.map(s => s.user_id)).toEqual(['viewer', 'former'])
    read.mockResolvedValue(answer(2, ['viewer']))
    expect((await rosters.read('room', true))?.seats.map(s => s.user_id)).toEqual(['viewer'])
    expect(read).toHaveBeenCalledExactlyOnceWith(['room'])
  } finally { rosters.stop() }
})

it('does not treat an older reply below the announced floor as a verified send-time roster', async () => {
  const { rosters, read, table } = setup()
  try {
    table.write([{ kind: 'fact-owed', key: rosterKey('room'), v: '2' }])
    read.mockResolvedValue(answer(1, ['viewer', 'former']))
    await expect(rosters.read('room', true)).rejects.toThrow('A current roster could not be read')
    expect(read).toHaveBeenCalledExactlyOnceWith(['room'])
  } finally { rosters.stop() }
})
