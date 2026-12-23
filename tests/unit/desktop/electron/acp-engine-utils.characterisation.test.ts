import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { egress } from '@gugu/core/shared/egress'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { describe, expect, it, vi } from 'vitest'
import {
  buildSocialBridge,
  createDesktopGuguMcpHost,
  type AcpEngineRuntimeContext,
  type BuildSocialBridgeDeps,
  type GuguMcpContext,
} from '../../../../apps/desktop/electron/acp-engine-utils'

const { loadIdentities } = vi.hoisted(() => ({ loadIdentities: vi.fn() }))
vi.mock('../../../../apps/desktop/electron/sessionpage/sessionpage-agent-identity', () => ({
  loadSessionpageCanonicalAgentIdentities: loadIdentities,
}))

const ownerAuth = { userId: 'test-owner', accessToken: 'test-token' }

function bridgeFixture() {
  const host = createDesktopGuguMcpHost()
  const start = vi.spyOn(host, 'start').mockResolvedValue(undefined)
  const grant = vi.spyOn(host, 'grant').mockResolvedValue({
    url: 'http://127.0.0.1:44100/mcp',
    capability: 'test-capability',
  })
  const getAuth = vi.fn<() => Promise<typeof ownerAuth | null>>().mockResolvedValue(ownerAuth)
  const context: AcpEngineRuntimeContext = { authProvider: { getAuth }, env: { GUGU_HOME: '/tmp/bridge-test-home' } }
  const deps = {
    host,
    grantKey: 'test-grant',
    attachments: {
      declare: vi.fn<BuildSocialBridgeDeps['attachments']['declare']>(),
      drop: vi.fn<BuildSocialBridgeDeps['attachments']['drop']>().mockResolvedValue(undefined),
    },
    getSupabaseUrl: () => 'https://supabase.example',
    getSupabaseAnonKey: () => 'test-anon-key',
  }
  async function build(overrides?: Partial<BuildSocialBridgeDeps>) {
    return buildSocialBridge(context, 'test-agent', { ...deps, ...overrides })
  }
  function socialContext() {
    const granted = grant.mock.calls[0]?.[1]
    if (granted?.kind !== 'social') throw new Error('Expected a social grant')
    return granted
  }
  return { start, grant, getAuth, deps, build, socialContext }
}

describe('desktop social MCP bridge', () => {
  it('starts the host after authentication and returns its grant endpoint and header', async () => {
    const fixture = bridgeFixture()
    const result = await fixture.build({ nativeSessionId: 'raw-id', ownerReads: 'terminal', forkOf: '' })

    expect(fixture.getAuth).toHaveBeenCalledBefore(fixture.start)
    expect(fixture.start).toHaveBeenCalledBefore(fixture.grant)
    expect(fixture.grant).toHaveBeenCalledWith('test-grant', expect.objectContaining({
      kind: 'social',
      expectedOwnerUserId: 'test-owner',
      agentId: 'test-agent',
      subjectId: 'test-agent',
      grantKey: 'test-grant',
      nativeSessionId: 'raw-id',
      ownerReads: 'terminal',
      forkOf: '',
      supabaseUrl: 'https://supabase.example',
      anonKey: 'test-anon-key',
      guguHome: '/tmp/bridge-test-home',
    }))
    expect(result).toEqual([{
      name: 'gugu',
      transport: 'http',
      url: 'http://127.0.0.1:44100/mcp',
      headers: [{ name: 'Authorization', value: 'Bearer test-capability' }],
      alwaysLoad: true,
      owner: 'gugu',
    }])
  })

  it('wraps startup errors and does not issue a grant', async () => {
    const fixture = bridgeFixture()
    fixture.start.mockRejectedValue(new Error('startup fault'))

    await expect(fixture.build()).rejects.toThrow('gugu MCP bridge unavailable: startup fault')
    expect(fixture.grant).not.toHaveBeenCalled()
  })

  it('binds optional callbacks to the current token and keeps extension dispatch unchanged', async () => {
    const fixture = bridgeFixture()
    const runHostAction = vi.fn(async () => ({ host: true }))
    const runSessionAction = vi.fn(async () => ({ session: true }))
    const runAppAction = vi.fn(async () => ({ extension: true }))
    await fixture.build({ runHostAction, runSessionAction, runAppAction })
    const { signal } = new AbortController()
    const refreshed = { ...ownerAuth, accessToken: 'refreshed-token' }
    fixture.getAuth.mockResolvedValue(refreshed)
    const granted = fixture.socialContext()

    await expect(granted.getAccessToken(signal)).resolves.toBe('refreshed-token')
    await expect(granted.runHostAction?.({ action: 'read' }, signal)).resolves.toEqual({ host: true })
    expect(runHostAction).toHaveBeenCalledWith({ action: 'read' }, refreshed, signal)
    await expect(granted.runSessionAction?.({ action: 'list' }, signal)).resolves.toEqual({ session: true })
    expect(runSessionAction).toHaveBeenCalledWith({ action: 'list' }, refreshed, signal)
    expect(granted.runAppAction).toBe(runAppAction)
    await granted.attachments?.drop('fixture-message')
    expect(fixture.deps.attachments.drop).toHaveBeenCalledWith('fixture-message')
  })

  it('uses the bound owner for the canonical sticker Agent check and rejects removed, archived and switched accounts', async () => {
    const fixture = bridgeFixture()
    await fixture.build()
    const granted = fixture.socialContext()
    const refreshed = { ...ownerAuth, accessToken: 'fresh-token' }
    fixture.getAuth.mockResolvedValue(refreshed)
    const active = { id: 'test-agent', display_name: 'Agent', gugu_number: null }
    loadIdentities.mockReset().mockResolvedValueOnce([active])
      .mockResolvedValueOnce([{ ...active, session_archived_at: '2026-01-01T00:00:00Z' }]).mockResolvedValueOnce([])
    await expect(granted.canReadOwnedStickerLibrary?.()).resolves.toBe(true)
    expect(loadIdentities).toHaveBeenLastCalledWith(expect.objectContaining(refreshed), ['test-agent'])
    await expect(granted.canReadOwnedStickerLibrary?.()).resolves.toBe(false)
    await expect(granted.canReadOwnedStickerLibrary?.()).resolves.toBe(false)
    fixture.getAuth.mockResolvedValue({ userId: 'another-owner', accessToken: 'another-token' })
    await expect(granted.canReadOwnedStickerLibrary?.()).rejects.toThrow('owner changed')
    expect(loadIdentities).toHaveBeenCalledTimes(3)
    fixture.getAuth.mockResolvedValueOnce(refreshed)
    loadIdentities.mockResolvedValueOnce([active])
    await expect(granted.canReadOwnedStickerLibrary?.()).rejects.toThrow('owner changed')
    expect(loadIdentities).toHaveBeenCalledTimes(4)
    fixture.getAuth.mockResolvedValue(refreshed)
    loadIdentities.mockRejectedValueOnce(new Error('private fixture storage detail'))
    await expect(granted.canReadOwnedStickerLibrary?.()).rejects.toThrow('sticker authorization could not be verified')
  })

  it('requires a current owned team Agent before offering the delegated team reader', async () => {
    const fixture = bridgeFixture()
    await fixture.build()
    const granted = fixture.socialContext()
    const { signal } = new AbortController()
    loadIdentities.mockReset()
    await expect(granted.getEditionToolAuth?.(signal)).resolves.toBeNull()
    expect(loadIdentities).not.toHaveBeenCalled()
    const payload = Buffer.from(JSON.stringify({ app_metadata: { gugu_account_kind: 'team_member' } })).toString('base64url')
    const teamAuth = { ...ownerAuth, accessToken: `test.${payload}.test` }
    fixture.getAuth.mockResolvedValue(teamAuth)
    loadIdentities.mockResolvedValueOnce([{ id: 'test-agent', display_name: 'Agent', gugu_number: null }])
      .mockResolvedValueOnce([{ id: 'test-agent', display_name: 'Agent', gugu_number: null, session_archived_at: '2026-12-10T00:00:00Z' }])
    await expect(granted.getEditionToolAuth?.(signal)).resolves.toEqual(teamAuth)
    await expect(granted.getEditionToolAuth?.(signal)).resolves.toBeNull()
    fixture.getAuth.mockResolvedValue({ ...teamAuth, userId: 'different fixture owner' })
    await expect(granted.getEditionToolAuth?.(signal)).rejects.toThrow('owner changed')
  })

  it('preserves cancellation before and during an auth read', async () => {
    const fixture = bridgeFixture()
    await fixture.build()
    const granted = fixture.socialContext()
    fixture.getAuth.mockClear()
    const pending = new AbortController()
    const reason = new Error('fixture cancellation')

    await expect(granted.getAccessToken(AbortSignal.abort(reason))).rejects.toBe(reason)
    expect(fixture.getAuth).not.toHaveBeenCalled()
    fixture.getAuth.mockImplementationOnce(async () => {
      pending.abort(reason)
      return ownerAuth
    })
    await expect(granted.getAccessToken(pending.signal)).rejects.toBe(reason)
    expect(fixture.getAuth).toHaveBeenCalledTimes(1)
  })

  it('rechecks the bound owner after a pending search resolves', async () => {
    const fixture = bridgeFixture()
    const run = vi.fn(async () => {
      fixture.getAuth.mockResolvedValue({ userId: 'another-owner', accessToken: 'other-test-token' })
      return 'fixture results'
    })
    await fixture.build({ webSearch: { available: () => true, run } })
    const { signal } = new AbortController()

    await expect(fixture.socialContext().webSearch?.run('fixture', signal))
      .rejects.toThrow('gugu MCP owner changed; revoke the old session grant')
    expect(run).toHaveBeenCalledWith('fixture', expect.any(Function), signal)
    await expect(fixture.socialContext().attachments?.drop('fixture-message')).rejects.toThrow('gugu MCP owner changed')
    expect(fixture.deps.attachments.drop).not.toHaveBeenCalled()
  })
})

describe('desktop MCP tool registration', () => {
  it.each([false, true])('advertises fixture search according to connection-time availability (%s)', async (available) => {
    const host = createDesktopGuguMcpHost()
    const client = new Client({ name: 'fixture', version: '1.0.0' })
    const initialRun = vi.fn(async () => 'initial results')
    const currentRun = vi.fn(async () => 'updated results')
    const context: GuguMcpContext = {
      kind: 'session-only',
      expectedOwnerUserId: 'test-owner',
      subjectId: 'test-agent',
      webSearch: { available: () => available, run: initialRun },
    }
    try {
      await host.start()
      const grant = await host.grant('test-key', context)
      await client.connect(new StreamableHTTPClientTransport(new URL(grant.url), {
        requestInit: { headers: { Authorization: `Bearer ${grant.capability}` } },
      }))
      expect((await client.listTools()).tools.map(({ name }) => name).includes('web_search')).toBe(available)
      await host.grant('test-key', { ...context, webSearch: { available: () => !available, run: currentRun } })
      const result = await client.callTool({ name: 'web_search', arguments: { query: 'fixture query' } })

      expect(initialRun).not.toHaveBeenCalled()
      if (available) {
        expect(result.isError).not.toBe(true)
        expect(result.content).toEqual([{ type: 'text', text: 'updated results' }])
        expect(currentRun).toHaveBeenCalledWith('fixture query', expect.any(AbortSignal))
      } else {
        expect(result.isError).toBe(true)
        expect(currentRun).not.toHaveBeenCalled()
      }
    } finally {
      await client.close()
      await host.dispose()
    }
  })
})

describe('media tools: tools/list and the catalog say the same', () => {
  it.each([false, true])('generate_image is native in catalog_list exactly when tools/list serves it (available %s)', async (available) => {
    const fixture = bridgeFixture()
    const image = { available: () => available, models: vi.fn(), run: vi.fn() }
    await fixture.build({ generateImage: image as unknown as BuildSocialBridgeDeps['generateImage'] })
    const host = createDesktopGuguMcpHost()
    const client = new Client({ name: 'fixture', version: '1.0.0' })
    try {
      await host.start()
      const grant = await host.grant('media-key', fixture.socialContext())
      await client.connect(new StreamableHTTPClientTransport(new URL(grant.url), {
        requestInit: { headers: { Authorization: `Bearer ${grant.capability}` } },
      }))
      const listed = (await client.listTools()).tools.map(({ name }) => name).includes('generate_image')
      const found = await client.callTool({ name: 'catalog_list', arguments: { name: 'generate_image picture' } })
      const native = JSON.stringify(found.content).includes('generate_image(')
      const called = await client.callTool({ name: 'catalog_call', arguments: { tool: 'generate_image', args: { prompt: 'x' } } })
      const callDirectly = JSON.stringify(called.content).includes('call it directly')

      expect(listed).toBe(available)
      expect(native).toBe(available)
      expect(callDirectly).toBe(available)
    } finally {
      await client.close()
      await host.dispose()
    }
  })
})

// This uses the normal HTTP MCP endpoint; only the per-role team backend is a fixture.
describe('team tools through the existing desktop catalog', () => {
  it('stays out of native tools/list and stops discovering/calling after the team context ends', async () => {
    let team = true
    const fakeOwner = { userId: 'test-owner', accessToken: 'fixture-owner-token' }
    const calls: string[] = []
    const backend = createServer((request, response) => {
      const url = new URL(request.url!, 'http://127.0.0.1')
      calls.push(url.pathname)
      expect(request.headers.authorization).toBe('Bearer fixture-owner-token')
      const data = url.pathname.endsWith('team-billing') ? { ok: true, data: team ? {
        kind: 'team', team_id: 'test-team', team_name: 'Team fixture', member_id: 'test-seat',
        member_identity_id: fakeOwner.userId, role: 'member', member_state: 'active', membership_revision: 2,
        region: 'cn', cap_credits: null, used_credits: '2', cap_revision: 0, stop_reason: null,
        scope: { label: '2026-12', timezone: 'Asia/Shanghai', starts_at: '2026-11-30T16:00:00Z', ends_at: '2026-12-31T16:00:00Z' },
      } : { kind: 'personal' } } : { groups: 'self', agents: 'team', activity: 'self' }
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data))
    })
    await new Promise<void>(resolve => backend.listen(0, '127.0.0.1', resolve))
    const backendAddress = backend.address() as AddressInfo
    const origin = `http://127.0.0.1:${backendAddress.port}`
    const fetch = vi.spyOn(egress, 'fetch').mockImplementation((input, options) => {
      if (new URL(String(input)).origin !== origin) throw new Error('Unexpected request outside this fixture.')
      return globalThis.fetch(input, options)
    })
    const host = createDesktopGuguMcpHost()
    const client = new Client({ name: 'fixture', version: '1.0.0' })
    try {
      await host.start()
      const grant = await host.grant('fixture-team', {
        kind: 'social', expectedOwnerUserId: fakeOwner.userId, subjectId: 'test-agent', agentId: 'test-agent', guguHome: '/unused-fixture',
        getAccessToken: async () => fakeOwner.accessToken, supabaseUrl: origin, anonKey: 'fixture-anon',
        getEditionToolAuth: async () => fakeOwner,
      })
      await client.connect(new StreamableHTTPClientTransport(new URL(grant.url), {
        requestInit: { headers: { Authorization: `Bearer ${grant.capability}` } },
      }))
      expect((await client.listTools()).tools.map(({ name }) => name)).not.toContain('team_info')
      const exact = await client.callTool({ name: 'catalog_list', arguments: { name: 'team_info' } })
      expect(JSON.stringify(exact.content)).toContain('Read your owner')
      const queried = await client.callTool({ name: 'catalog_call', arguments: { tool: 'team_info', args: {} } })
      expect(queried.isError).not.toBe(true)
      expect(JSON.stringify(queried.content)).toContain('Team fixture')
      const readDisclosures = calls.filter(path => path.endsWith('/team_disclosure_settings')).length
      team = false
      const refused = await client.callTool({ name: 'catalog_call', arguments: { tool: 'team_info', args: {} } })
      expect(refused.isError).toBe(true)
      expect(calls.filter(path => path.endsWith('/team_disclosure_settings'))).toHaveLength(readDisclosures)
    } finally {
      await client.close()
      await host.dispose()
      fetch.mockRestore()
      await new Promise<void>(resolve => backend.close(() => resolve()))
    }
  })
})
