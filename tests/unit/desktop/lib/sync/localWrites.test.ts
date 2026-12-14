// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { createCellTable } from '../../../../../apps/desktop/src/lib/sync/cells'
import { lineOf, settingsOf } from '../../../../../apps/desktop/src/lib/sync/conversation'
import { createInView } from '../../../../../apps/desktop/src/lib/sync/inView'
import { readMyList } from '../../../../../apps/desktop/src/lib/sync/listAnswers'
import { readUserEvent } from '../../../../../apps/desktop/src/lib/sync/listEvents'
import { createLocalWrites } from '../../../../../apps/desktop/src/lib/sync/localWrites'
import { createServer, ME, type Sent } from './server'

function setup() {
  const server = createServer(), table = createCellTable(ME)
  server.add('g', 'group'); server.add('d', 'dm')
  for (const id of ['g', 'd']) for (let i = 0; i < 3; i += 1) server.message(id, 'ann', true)
  table.write([{ kind: 'read', asked: null, rows: readMyList(server.myList(null)).rows, sent: table.send() }])
  const commit = vi.fn<(id: string, set: object) => Promise<number>>(), sendRead = vi.fn<(id: string, seq: number, answered?: boolean) => Promise<unknown>>(async () => undefined)
  const writes = createLocalWrites({ table, commit, sendRead })
  const hear = (sent: readonly Sent[]) => table.write(sent.flatMap(({ event, payload }) => readUserEvent(event, payload, ME).changes))
  return { server, table, commit, sendRead, writes, hear, unread: (id: string) => lineOf(table.get(id)!).first_unread?.seq ?? null, pinned: () => settingsOf(table.get('g')!).is_pinned }
}

it('a pin shows at once; a late older word of the server does not undo it; a refused one goes back', async () => {
  const at = setup(), answered = Promise.withResolvers<number>()
  at.commit.mockReturnValueOnce(answered.promise)
  const stale = at.server.settings('g', { level: 'none' })
  const done = at.writes.set('g', { is_pinned: true })
  expect(at.pinned()).toBe(true)
  at.hear(stale)
  expect(at.pinned()).toBe(true)
  const committed = at.server.settings('g', { pinned: true })
  answered.resolve(2); await done
  expect(at.pinned()).toBe(true)
  at.hear(committed)
  expect(at.pinned()).toBe(true)
  expect(at.table.get('g')!.mine).toEqual({})

  at.commit.mockRejectedValueOnce(new Error('refused'))
  const refused = at.writes.set('g', { is_pinned: false })
  expect(at.pinned()).toBe(false)
  await expect(refused).rejects.toThrow('refused')
  expect(at.pinned()).toBe(true)
})

it('what I saw is read as far as I saw it, a direct conversation to its end; nothing is sent twice', () => {
  const at = setup()
  at.writes.saw('g', 2)
  expect(at.unread('g')).not.toBeNull()
  at.writes.saw('g', 2); at.writes.saw('g', 1)
  at.writes.saw('d', 1)
  expect(at.unread('d')).toBeNull()
  at.writes.saw('g', 2, true)
  expect(at.unread('g')).toBeNull()
  expect(at.sendRead.mock.calls.map(([id, seq]) => [id, seq])).toEqual([['g', 2], ['d', 3], ['g', 3]])
})

it('marked as read by hand: read here even when the server could not be told, and the person hears of it', async () => {
  const at = setup()
  at.sendRead.mockRejectedValueOnce(new Error('offline'))
  await expect(at.writes.markRead('g', 3)).rejects.toThrow('offline')
  expect(at.unread('g')).toBeNull()
  expect(at.sendRead).toHaveBeenCalledExactlyOnceWith('g', 3, true, expect.any(Function))
})

it.each([[true, true, true], [false, true, true], [true, false, true], [true, true, false]])('looked at %s, at its end %s, current %s: read only when all three', (onScreen, atEnd, current) => {
  const saw = vi.fn()
  createInView({ onScreen: () => onScreen, atEnd: () => atEnd, isCurrent: () => current, newest: () => 7, saw })('g')
  expect(saw.mock.calls).toEqual(onScreen && atEnd && current ? [['g', 7, true]] : [])
})

it('a read position whose hand-over failed is handed over again on its own, its highest seq once', async () => {
  vi.useFakeTimers()
  try {
    const at = setup()
    // The phone's storage was gone: the read position could not be queued.
    at.sendRead.mockRejectedValueOnce(new Error('Connection to Indexed Database server lost. Refresh the page to try again'))
    at.writes.saw('g', 2)
    expect(at.unread('g')).not.toBeNull()
    await vi.advanceTimersByTimeAsync(0)
    expect(at.sendRead).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(at.sendRead.mock.calls.map(([id, seq]) => [id, seq])).toEqual([['g', 2], ['g', 2]])
    await vi.advanceTimersByTimeAsync(60_000)
    // Handed over: seeing the same message again sends nothing.
    at.writes.saw('g', 2)
    expect(at.sendRead).toHaveBeenCalledTimes(2)
    at.writes.stop()
  } finally { vi.useRealTimers() }
})

it('a hand-over that fails after the account stopped is not handed over again', async () => {
  vi.useFakeTimers()
  try {
    const at = setup()
    let fail!: (error: Error) => void
    at.sendRead.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
    at.writes.saw('g', 2)
    at.writes.stop()
    fail(new Error('Connection to Indexed Database server lost. Refresh the page to try again'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(at.sendRead).toHaveBeenCalledTimes(1)
  } finally { vi.useRealTimers() }
})

it('a read marked by hand that could not be handed over goes again when the same message is seen', async () => {
  const at = setup()
  at.sendRead.mockRejectedValueOnce(new Error('Connection to Indexed Database server lost. Refresh the page to try again'))
  await expect(at.writes.markRead('g', 3)).rejects.toThrow('server lost')
  at.writes.saw('g', 3)
  expect(at.sendRead.mock.calls.map(([id, seq]) => [id, seq])).toEqual([['g', 3], ['g', 3]])
  await vi.waitFor(() => expect(at.sendRead).toHaveBeenCalledTimes(2))
  at.writes.saw('g', 3)
  expect(at.sendRead).toHaveBeenCalledTimes(2)
  at.writes.stop()
})

it('a read marked by hand that was queued and then refused by the server is not handed over again', async () => {
  vi.useFakeTimers()
  try {
    const at = setup()
    at.sendRead.mockImplementationOnce(async (_id, _seq, _answered, queued?: () => void) => { queued?.(); throw new Error('409 conflict') })
    await expect(at.writes.markRead('g', 3)).rejects.toThrow('409')
    at.writes.saw('g', 3)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(at.sendRead).toHaveBeenCalledTimes(1)
    at.writes.stop()
  } finally { vi.useRealTimers() }
})
