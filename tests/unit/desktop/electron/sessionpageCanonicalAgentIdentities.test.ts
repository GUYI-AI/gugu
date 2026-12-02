import { expect, it, vi } from 'vitest'
import { loadSessionpageCanonicalAgentIdentities } from '../../../../apps/desktop/electron/sessionpage/sessionpage-agent-identity'

const makeIdentityClient = vi.hoisted(() => vi.fn())
vi.mock('../../../../apps/desktop/electron/supabase', () => ({ makeIdentityClient }))

const auth = { userId: 'owner', accessToken: 'fixture-token' }

function serveRows(rows: unknown[]) {
  const query = {
    select: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    in: vi.fn().mockResolvedValue({ data: rows, error: null }),
  }
  makeIdentityClient.mockReturnValue({ from: vi.fn().mockReturnValue(query) })
  return query
}

it('deduplicates requested identities and retains the canonical archived name in the owner scope', async () => {
  const archivedAt = '2026-01-02T03:04:05Z'
  const query = serveRows([{ id: 'agent', display_name: ' Canonical Name ', gugu_number: null, session_archived_at: archivedAt }])
  await expect(loadSessionpageCanonicalAgentIdentities(auth, [' agent ', 'agent', ''])).resolves.toEqual([
    { id: 'agent', display_name: 'Canonical Name', gugu_number: null, session_archived_at: archivedAt },
  ])
  expect(query.in).toHaveBeenCalledExactlyOnceWith('id', ['agent'])
  expect(query.eq.mock.calls).toEqual([['type', 'agent'], ['owner_user_id', 'owner']])
})

it('rejects duplicate identity rows that differ only in surrounding whitespace', async () => {
  serveRows([
    { id: 'agent', display_name: 'First', gugu_number: 123 },
    { id: ' agent ', display_name: 'Second', gugu_number: 123 },
  ])
  await expect(loadSessionpageCanonicalAgentIdentities(auth, ['agent'])).rejects.toThrow('duplicate identity agent')
})
