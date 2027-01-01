import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ rows: [] as Array<{ id: string; display_name: string; device_id: string; session_archived_at: string }>, maxRows: 1000 }))

vi.mock('@/lib/assistantBindingQuery', () => ({ assistantBindingQuery: async () => ({ data: [], error: null }) }))
vi.mock('@/lib/supabase', () => ({
  getCurrentAuthUserId: async () => 'owner',
  identityDb: {
    from: () => {
      // The part of PostgREST the list leans on: order, a cursor, and a cap on the rows of one answer.
      let after = '', ascendingBy = '', limit = Infinity, device = ''
      const query = {
        select: () => query, is: () => query, not: () => query,
        eq: (column: string, value: string) => { if (column === 'device_id') device = value; return query },
        order: (column: string) => { ascendingBy = column; return query },
        gt: (_column: string, value: string) => { after = value; return query },
        limit: (count: number) => { limit = count; return query },
        then: (resolve: (answer: unknown) => void) => {
          const rows = ascendingBy === 'id' ? [...mocks.rows].sort((a, b) => a.id.localeCompare(b.id)) : mocks.rows
          resolve({ data: rows.filter((row) => row.device_id === device && row.id > after).slice(0, Math.min(limit, mocks.maxRows)), error: null })
        },
      }
      return query
    },
  },
}))

const { listArchivedAgentsInCloud } = await import('@/lib/agents/cloudArchival')

// An away computer's archives come from this list alone: a row it leaves out is gone from history.
describe('the archived agents the cloud holds', () => {
  it.each([1000, 300])('of a computer are all listed, not only the first answer (the server gives %i rows at a time)', async (maxRows) => {
    mocks.maxRows = maxRows
    mocks.rows = Array.from({ length: 2_350 }, (_, i) => ({ id: `agent-${String(i).padStart(4, '0')}`, display_name: `n${i}`,
      device_id: i < 5 ? 'other' : 'away', session_archived_at: '2026-12-01T00:00:00Z' }))
    const listed = await listArchivedAgentsInCloud('away')
    expect(new Set(listed.map((agent) => agent.agentUserId)).size).toBe(2_345)
  })
})
