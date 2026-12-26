import { describe, expect, it, vi } from 'vitest'
import { PAGE } from '@gugu/core/shared/accountLog'
import { createServerAgentChanges } from '../../../../apps/desktop/electron/sessionpage/server-agent-changes'

type Row = { event: string; payload: unknown }
const removed = (id: string): Row => ({ event: 'agent_changed', payload: { agent_user_id: id, removed_at: '2026-12-26T01:00:00Z' } })
const renamed = (id: string): Row => ({ event: 'agent_changed', payload: { agent_user_id: id } })

/** A log that already holds `before` rows; `say` writes one and announces it, as the cloud does. */
function server(before = 40) {
  const rows: Row[] = Array.from({ length: before }, () => ({ event: 'device_changed', payload: {} }))
  const changed = vi.fn(async (_removed: boolean) => {}), failed = vi.fn()
  const since = vi.fn(async (cursor: string): Promise<unknown> => {
    const page = rows.slice(Number(cursor), Number(cursor) + PAGE)
    return { operations: page.map((row, i) => ({ revision: String(Number(cursor) + i + 1), ...row })), has_more: Number(cursor) + PAGE < rows.length }
  })
  const hear = createServerAgentChanges({ since, agentsHere: async () => new Set(['mine', 'other']), changed, failed })
  const announce = () => hear({ payload: { revision: rows.length } })
  return { rows, changed, failed, since, joined: () => hear(), announce,
    /** The first number since the join, which asks about every agent and is what later ones are read from; not counted. */
    known: async () => { await announce(); changed.mock.calls.pop() },
    hear: (revision: number) => hear({ payload: { revision } }),
    say: (row: Row) => { rows.push(row); return hear({ payload: { revision: rows.length } }) } }
}

describe('a server follows its account log', () => {
  it('acts on an agent of its own that was removed or renamed, reading only what was announced', async () => {
    const at = server()
    await at.joined()
    expect(at.changed.mock.calls).toEqual([[true]]) // whatever was missed before the topic was joined
    at.changed.mockClear()
    await at.known()
    await at.say(removed('mine'))
    await at.say(renamed('mine'))
    expect(at.changed.mock.calls).toEqual([[true], [false]])
    expect(at.since.mock.calls).toEqual([['40'], ['41']])
  })

  it('does nothing for the agents of other computers, other people and other events', async () => {
    const at = server()
    await at.known()
    await at.say(removed('elsewhere'))
    await at.say(renamed('a friend'))
    await at.say({ event: 'chat_changed', payload: { chat_id: 'c' } })
    await at.say({ event: 'presence_changed', payload: { agent_user_id: 'mine' } })
    expect(at.changed).not.toHaveBeenCalled()
    expect(at.since).toHaveBeenCalledTimes(4)
  })

  it('reads what is announced during a read in one more read', async () => {
    const at = server(), slow = Promise.withResolvers<void>(), read = at.since.getMockImplementation()!
    await at.known()
    at.since.mockImplementationOnce(async (cursor) => { const page = await read(cursor); await slow.promise; return page })
    const first = at.say(renamed('mine'))
    for (const id of ['other', 'elsewhere', 'mine']) void at.say(removed(id))
    slow.resolve(); await first
    expect(at.since.mock.calls).toEqual([['40'], ['41']])
    expect(at.changed.mock.calls).toEqual([[false], [true]])
  })

  it('goes on following after a read that already held the row announced while it was out', async () => {
    const at = server(), slow = Promise.withResolvers<void>(), read = at.since.getMockImplementation()!
    await at.known()
    at.since.mockImplementationOnce(async (cursor) => { await slow.promise; return await read(cursor) })
    const first = at.say(renamed('mine'))
    void at.say(renamed('other'))
    slow.resolve(); await first
    expect(at.since.mock.calls).toEqual([['40']])
    await at.say(removed('mine'))
    expect(at.since.mock.calls).toEqual([['40'], ['42']])
    expect(at.changed.mock.calls).toEqual([[false], [true]])
  })

  it('reads to the highest number announced, in whatever order they come', async () => {
    const at = server(), slow = Promise.withResolvers<void>(), read = at.since.getMockImplementation()!
    at.since.mockImplementationOnce(async (cursor) => { const page = await read(cursor); await slow.promise; return page })
    at.rows.push(renamed('elsewhere'))
    await at.known()
    at.rows.push(renamed('elsewhere'))
    const first = at.hear(42)
    at.rows.push(removed('mine'))
    void at.hear(43); void at.hear(42)
    slow.resolve(); await first
    expect(at.since.mock.calls).toEqual([['41'], ['42']])
    expect(at.changed.mock.calls).toEqual([[true]])
  })

  it('asks about every agent when the log cannot say: joined again, an announcement without a number, too far behind, a gap', async () => {
    const at = server()
    await at.known()
    await at.say(renamed('elsewhere'))
    for (const unknown of [at.joined, async () => { at.rows.push(...Array.from({ length: PAGE + 1 }, () => renamed('elsewhere'))); await at.announce() }]) {
      await unknown(); expect(at.changed.mock.calls).toEqual([[true]]); at.changed.mockClear(); await at.known(); await at.say(renamed('elsewhere'))
    }
    at.since.mockRejectedValueOnce({ message: 'revision gap after 900, first available 950' })
    await at.say(renamed('elsewhere'))
    expect(at.changed.mock.calls).toEqual([[true]])
    expect(at.failed).not.toHaveBeenCalled()
  })

  it('leaves what a read says when the topic was joined again meanwhile: every agent was asked about', async () => {
    const at = server(), slow = Promise.withResolvers<void>(), read = at.since.getMockImplementation()!
    await at.known()
    at.since.mockImplementationOnce(async (cursor) => { const page = await read(cursor); await slow.promise; return page })
    const first = at.say(removed('mine'))
    await at.joined()
    slow.resolve(); await first
    expect(at.changed.mock.calls).toEqual([[true]])
    await at.known()
    await at.say(removed('other'))
    expect([at.since.mock.lastCall, at.changed.mock.calls.length]).toEqual([['41'], 2])
  })

  it('says a read failed, and the next announcement reads what that one missed', async () => {
    const at = server()
    await at.known()
    at.since.mockRejectedValueOnce(new Error('offline'))
    await at.say(removed('mine'))
    expect([at.failed.mock.calls.length, at.changed.mock.calls.length]).toEqual([1, 0])
    await at.say(renamed('elsewhere'))
    expect(at.since.mock.calls).toEqual([['40'], ['40']])
    expect(at.changed.mock.calls).toEqual([[true]])
  })

  it('keeps following after acting on a change failed', async () => {
    const at = server()
    await at.known()
    at.changed.mockRejectedValueOnce(new Error('roster unreadable'))
    await at.say(removed('mine'))
    expect(at.failed).toHaveBeenCalledOnce()
    await at.say(removed('other'))
    expect(at.changed.mock.calls).toEqual([[true], [true]])
  })

  it.each([
    ['one announcement covers a change that wrote two rows', [2]],
    ['two announcements arrive the other way round', [2, 1]],
  ])('misses nothing said between the join and the first number it hears: %s', async (_, order) => {
    const at = server()
    await at.joined()
    at.changed.mockClear()
    at.rows.push(removed('mine'), { event: 'chat_changed', payload: { chat_id: 'c' } })
    for (const nth of order) await at.hear(40 + nth)
    expect(at.changed.mock.calls).toEqual([[true]])
  })

  it('reads every row a change wrote once it knows where it was', async () => {
    const at = server()
    await at.known()
    at.rows.push(removed('mine'), { event: 'chat_changed', payload: { chat_id: 'c' } })
    await at.announce()
    expect(at.changed.mock.calls).toEqual([[true]])
    expect(at.since.mock.calls).toEqual([['40']])
  })
})
