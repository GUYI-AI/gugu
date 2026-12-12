// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const world = vi.hoisted(() => ({ asked: [] as unknown[], answer: { data: null as unknown, error: null as unknown } }))
vi.mock('@/lib/supabase', () => ({
  chatDb: { rpc: async (name: string, args: unknown) => { world.asked.push([name, args]); return world.answer } },
}))
const { readNextCalls } = await import('../../../../apps/desktop/src/lib/messages/nextCalls')

describe('readNextCalls', () => {
  beforeEach(() => { world.asked = [] })

  it('asks list_attention for one conversation after a seq, a batch of 20, and gives its next_calls', async () => {
    world.answer = { data: [{ chat_id: 'c', next_calls: [7, 9] }], error: null }
    expect(await readNextCalls('c', 5)).toEqual([7, 9])
    expect(world.asked).toEqual([['list_attention', { p_chat_ids: ['c'], p_after: 5, p_limit: 20 }]])
  })

  it('fails loudly on an error, a backend without next_calls, or seqs out of order', async () => {
    world.answer = { data: null, error: new Error('boom') }
    await expect(readNextCalls('c', 5)).rejects.toThrow('boom')
    for (const row of [{ chat_id: 'c' }, { chat_id: 'c', next_calls: null }, { chat_id: 'c', next_calls: [5] }, { chat_id: 'c', next_calls: [9, 7] }]) {
      world.answer = { data: [row], error: null }
      await expect(readNextCalls('c', 5)).rejects.toThrow('malformed next_calls')
    }
  })
})
