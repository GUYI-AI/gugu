import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadSessionpageCanonicalAgentIdentities } from '../../../../apps/desktop/electron/sessionpage/sessionpage-agent-identity'
import { SESSION_PRIVATE_AGENT_ERROR } from '../../../../apps/desktop/src/session/shared/lib/ipc/shell-port'

const from = vi.hoisted(() => vi.fn())
vi.mock('../../../../apps/desktop/electron/supabase', () => ({
  makeIdentityClient: () => ({ from }),
}))

const auth = { accessToken: 'fixture-token', userId: 'owner' }

function query(data: unknown, error: { message: string } | null = null) {
  return {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    neq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    in: vi.fn().mockResolvedValue({ data, error }),
  }
}

describe('canonical session-page identity reads', () => {
  beforeEach(() => from.mockReset())

  it('deduplicates requested IDs and retains the archived identity from the owner lookup', async () => {
    const archived = '2026-01-01T00:00:00Z'
    const users = query([{ id: 'agent', display_name: ' Agent ', gugu_number: null, session_archived_at: archived }])
    from.mockReturnValue(users)

    await expect(loadSessionpageCanonicalAgentIdentities(auth, [' agent ', '', 'agent', 'filtered']))
      .resolves.toEqual([{ id: 'agent', gugu_number: null, display_name: 'Agent', session_archived_at: archived }])
    expect(from).toHaveBeenCalledExactlyOnceWith('users')
    expect(users.eq).toHaveBeenCalledWith('owner_user_id', 'owner')
    expect(users.in).toHaveBeenCalledExactlyOnceWith('id', ['agent', 'filtered'])
  })

  it('checks only omitted IDs for a targeted private-agent refusal', async () => {
    const users = query([{ id: 'visible', display_name: 'Visible', gugu_number: 123 }])
    const privateAgents = query([{ id: 'private' }])
    from.mockReturnValueOnce(users).mockReturnValueOnce(privateAgents)

    await expect(loadSessionpageCanonicalAgentIdentities(auth, ['visible', 'private'], true))
      .rejects.toThrow(SESSION_PRIVATE_AGENT_ERROR)
    expect(from.mock.calls).toEqual([['users'], ['active_users']])
    expect(privateAgents.neq).toHaveBeenCalledWith('owner_user_id', 'owner')
    expect(privateAgents.eq).toHaveBeenCalledWith('agent_public', false)
    expect(privateAgents.in).toHaveBeenCalledExactlyOnceWith('id', ['private'])
  })

  it.each([
    [[{ id: 'a', display_name: ' ', gugu_number: null }], 'incomplete identity'],
    [[{ id: 'a', display_name: 'A' }], 'invalid gugu_number for a'],
    [[{ id: 'a', display_name: 'A', gugu_number: null }, { id: ' a ', display_name: 'A', gugu_number: null }], 'duplicate identity a'],
  ])('rejects a malformed or repeated canonical row %#', async (data, message) => {
    from.mockReturnValue(query(data))
    await expect(loadSessionpageCanonicalAgentIdentities(auth, ['a'])).rejects.toThrow(message)
  })
})
