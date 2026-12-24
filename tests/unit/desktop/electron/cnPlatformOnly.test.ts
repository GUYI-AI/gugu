/** The China build: whatever a session, an agent or the person's own machine asks for, nothing leaves the platform models. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetInstallationCapabilitiesForTest } from '@gugu/core/cloud/optionalServices'
import { listUserExposedPlugins } from '@gugu/session-plugins/agents'
import { resolveAgentModelLaunch } from '../../../../apps/desktop/electron/model-access'
import { platformModelForSession } from '../../../../apps/desktop/electron/sessionpage/sessionpage-platform-model'
import { resolveLocalAgentRunContext } from '../../../../apps/desktop/electron/session/main/core/agents/agent-run-context'
import { listCustomModels } from '../../../../apps/desktop/electron/session/main/core/agents/custom-models'

const io = vi.hoisted(() => ({ settings: vi.fn(), connection: vi.fn(), shell: vi.fn() }))

vi.mock('@gugu/core/shared/region', () => ({ CN_BUILD: true }))
vi.mock('@gugu/core', async original => ({
  ...await original<Record<string, unknown>>(),
  requireRuntimeAuth: async () => ({ accessToken: 'owner-jwt', userId: 'owner-1' }),
  findLocalAgentByUserId: async () => ({ user_id: 'agent-1' }),
}))
vi.mock('@main/db/client', () => ({ db: {} }))
vi.mock('../../../../apps/desktop/electron/session/main/core/agents/agent-spawn-env', () => ({
  pinnedEnv: () => ({}), readProviderSettings: io.settings,
}))
vi.mock('../../../../apps/desktop/electron/session/main/core/agents/agent-home', () => ({ resolveAgentHomeEnv: async () => ({}) }))
vi.mock('../../../../apps/desktop/electron/session/main/core/agents/harness-connections', async original => ({
  ...await original<Record<string, unknown>>(), resolveHarnessConnection: io.connection,
}))
vi.mock('../../../../apps/desktop/electron/session/main/core/pty/pty-env', () => ({ buildAgentEnv: io.shell }))
vi.mock('../../../../apps/desktop/electron/session/main/core/acp/transport/local-agent-cli', () => ({
  resolveLocalAgentCli: async (id: string) => `/fixture/${id}`,
}))
vi.mock('../../../../apps/desktop/electron/session/main/core/agents/acp-bridge', () => ({
  resolveHostAcpAdapterEntry: async () => undefined, resolveHostAcpCliVersion: async () => '1.2.3',
}))

let home = ''
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'gugu-cn-'))
  vi.stubEnv('GUGU_HOME', home)
  io.settings.mockReset().mockResolvedValue({ env: { ANTHROPIC_BASE_URL: 'https://mine.test' }, extraArgs: '--mine' })
  io.connection.mockReset().mockResolvedValue({ credentialEnv: { ANTHROPIC_API_KEY: 'mine' } })
  io.shell.mockReset().mockImplementation(({ providerVars }: { providerVars: Record<string, string> }) => ({
    PATH: '/usr/bin', ANTHROPIC_API_KEY: 'shell', OPENAI_BASE_URL: 'https://shell.test', CLAUDE_CODE_USE_BEDROCK: '1',
    ...providerVars,
  }))
})
afterEach(() => {
  resetInstallationCapabilitiesForTest(null)
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  rmSync(home, { recursive: true, force: true })
})

describe('China build model route', () => {
  it.each([
    ['claude', { source: 'default' as const }, 'deepseek-v4.1-flash'],
    ['codex', { source: 'byok' as const, modelId: 'gpt-6-sol' }, 'glm-5.3-flash'],
  ])('issues the default platform model to a %s agent left on %o', async (engineId, selection, modelId) => {
    resetInstallationCapabilitiesForTest({ release: '20261215190000', capabilities: new Set(['platform_models', 'billing']) })
    const sent = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('stop at the request'))
    await expect(resolveAgentModelLaunch({
      authProvider: {} as never, env: { GUGU_HOME: home }, agentUserId: 'agent-1', engineId, providerSessionId: null, selection,
    })).rejects.toThrow()
    expect(JSON.parse(String(sent.mock.calls[0]![1]!.body))).toMatchObject({ action: 'issue', model_id: modelId })
  })

  it.each([['the harness model', null], ['no pick', undefined]])(
    'fails a start with %s and no runtime connection instead of running on the account on this machine',
    async (_case, platformModel) => {
      await expect(platformModelForSession({
        sessionId: 'session', providerId: 'claude', authProvider: null, surface: 'cui', platformModel,
      })).rejects.toThrow()
    })

  it('fails a start on the harness model when there is no identity to charge', async () => {
    await expect(platformModelForSession({
      sessionId: 'session', providerId: 'claude', surface: 'cui', platformModel: null, env: { GUGU_HOME: home },
      authProvider: { getAuth: async () => null } as never, ensureAgentUserId: async () => null,
    })).rejects.toThrow()
  })
})

describe('China build launch', () => {
  it('offers only Claude Code and Codex, and starts no other engine', async () => {
    expect(listUserExposedPlugins(true).map(plugin => plugin.metadata.id).sort()).toEqual(['claude', 'codex'])
    await expect(resolveLocalAgentRunContext('opencode', { role: 'acp' })).rejects.toThrow('not available')
  })

  it.each(['claude', 'codex'])('gives %s none of the person’s credentials, endpoints, arguments or connections', async providerId => {
    const context = await resolveLocalAgentRunContext(providerId, { role: 'tui' })
    expect(context.env).toEqual({ PATH: '/usr/bin' })
    expect(context.extraArgs).toEqual([])
    expect(context.unsetEnv).toEqual(expect.arrayContaining(['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'CLAUDE_CODE_USE_BEDROCK']))
    expect(context).not.toHaveProperty('credentialEnv')
    expect(io.shell).toHaveBeenCalledWith(expect.objectContaining({ agentApiVars: false, providerVars: {} }))
    expect(io.settings).not.toHaveBeenCalled()
    expect(io.connection).not.toHaveBeenCalled()
  })

  it('copies rules, skills and MCP servers in, but not the settings that name accounts and endpoints', async () => {
    vi.resetModules()
    const { pluginRegistry } = await import('@gugu/session-plugins/agents')
    for (const engine of ['claude', 'codex']) {
      const ids = pluginRegistry.get(engine)!.capabilities.sessionBundle!.configRoot!.importGroups.map(group => group.id)
      expect(ids).toEqual(expect.arrayContaining(['mcp', 'rules', 'skills']))
      expect(ids).not.toContain('settings')
    }
  })

  it('keeps Claude Code on the platform against a project that switches to a cloud provider', async () => {
    vi.resetModules()
    const { platformModel } = await import('../../../../packages/session-plugins/src/agents/impl/claude/platform-model')
    const declared = platformModel.declare({
      explicitModel: 'deepseek-v4.1-flash', envOverride: () => undefined, callableRoutes: {},
      platformAccess: { relayUrl: 'https://relay.test', token: 'token', callableRoutes: {} },
      protocolEnv: () => ({ ANTHROPIC_BASE_URL: 'https://relay.test' }),
    } as never)
    const env = (platformModel.load(declared as never).settingsOverride as { env: Record<string, string> }).env
    expect(env).toMatchObject({ ANTHROPIC_BASE_URL: 'https://relay.test', CLAUDE_CODE_USE_BEDROCK: '', CLAUDE_CODE_USE_VERTEX: '', CLAUDE_CODE_USE_GATEWAY: '' })
  })

  it('runs only the copy Gugu installed, not one of the person’s own that was chosen or is on PATH', async () => {
    const { resolveAgentExecutable } = await import('../../../../apps/desktop/electron/session/main/core/sessions/impl/resolve-agent-executable')
    const { LocalExecutionContext } = await import('../../../../apps/desktop/electron/session/main/core/execution-context/local-execution-context')
    const node = process.execPath
    const copy = (ours: boolean) => ({ id: node, realpath: node, status: 'available', provenance: { ours } })
    const resolve = (ours: boolean) => resolveAgentExecutable({
      providerId: 'claude', binaryName: 'claude', ctx: new LocalExecutionContext(), installations: [copy(ours)] as never,
      hostDependencyStore: { getSelection: async () => ({ kind: 'pinned', realpath: node }) } as never,
    })
    await expect(resolve(false)).rejects.toThrow(/has not installed/)
    await expect(resolve(true)).resolves.toBe(node)
  })

  it('lists no custom interface and keeps to the baked backend', async () => {
    await expect(listCustomModels()).resolves.toEqual([])
    // The test setup loads the backend address before this file's region mock exists.
    vi.resetModules()
    const { getSupabaseUrl } = await import('@gugu/core/cloud/config')
    const { ownServer } = await import('@gugu/core/cloud/ownServer')
    vi.stubGlobal('__GUGU_DEFAULT_SUPABASE_URL__', 'https://baked.test')
    vi.stubEnv('GUGU_SUPABASE_URL', 'https://mine.test')
    vi.stubEnv('GUGU_OWN_SERVER', JSON.stringify({ url: 'https://mine.test', anonKey: 'mine' }))
    expect(ownServer()).toBeNull()
    expect(getSupabaseUrl()).toBe('https://baked.test')
  })
})
