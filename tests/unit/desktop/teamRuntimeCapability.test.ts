// @vitest-environment node
// An installation without team organization (`team_org`) gets no team request at all from the app: the transport refuses
// team-accounts (the public sign-in actions included) and team-billing, and the RPC callback refuses organization RPCs.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const offered = vi.hoisted(() => ({ teamOrg: false }))
const client = vi.hoisted(() => ({ invoke: vi.fn(), rpc: vi.fn() }))
vi.mock('@gugu/core/cloud/optionalServices', () => ({ capabilityOffered: async (name: string) => name === 'team_org' && offered.teamOrg }))
vi.mock('@/lib/supabase', () => ({ dataClient: { functions: { invoke: client.invoke }, schema: () => ({ rpc: client.rpc }) } }))

const { teamApi } = await import('../../../apps/desktop/src/features/team/runtime')

describe('team runtime without team organization', () => {
  const fetcher = vi.fn()
  beforeEach(() => {
    offered.teamOrg = false
    client.invoke.mockReset(); client.rpc.mockReset(); fetcher.mockReset()
    vi.stubGlobal('fetch', fetcher)
    process.env.GUGU_SUPABASE_URL = 'http://127.0.0.1:1'
    process.env.GUGU_SUPABASE_ANON_KEY = 'anon'
  })

  it('refuses a public team-accounts action, a team-billing call and an organization RPC before any request', async () => {
    await expect(teamApi.invitationInfo('token')).rejects.toMatchObject({ code: 'team_unavailable' })
    await expect(teamApi.context()).rejects.toMatchObject({ code: 'billing_unavailable' })
    await expect(teamApi.departments()).rejects.toMatchObject({ code: 'team_unavailable' })
    expect(fetcher).not.toHaveBeenCalled()
    expect(client.invoke).not.toHaveBeenCalled()
    expect(client.rpc).not.toHaveBeenCalled()
  })

  it('asks the backend once the installation offers team organization', async () => {
    offered.teamOrg = true
    client.rpc.mockReturnValue({ abortSignal: async () => ({ data: null, error: { code: '42501', message: 'denied' } }) })
    await expect(teamApi.departments()).rejects.toMatchObject({ code: 'not_authorized' })
    expect(client.rpc).toHaveBeenCalledWith('team_org_tree', {})
  })
})
