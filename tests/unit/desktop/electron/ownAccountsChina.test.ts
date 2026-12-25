/** The China edition's accounts: nothing of the person's own reaches an agent, whatever their machine holds. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pluginRegistry } from '@gugu/session-plugins/agents'
import { platformModel } from '../../../../packages/session-plugins/src/agents/impl/claude/platform-model'
import { withHostResolvedCli } from '../../../../apps/desktop/electron/session/main/core/agent-config/runtime-process/host'
import { resolveLocalAgentRunContext } from '../../../../apps/desktop/electron/session/main/core/agents/agent-run-context'
import { listCustomModels } from '../../../../apps/desktop/electron/session/main/core/agents/custom-models'

const io = vi.hoisted(() => ({ settings: vi.fn(), connection: vi.fn(), custom: vi.fn(), shell: vi.fn() }))

vi.mock('@gugu/core/region', () => import('../../../../packages/core/src/region-cn'))
vi.mock('@main/db/client', () => ({ db: {} }))
vi.mock('../../../../apps/desktop/electron/session/main/core/agents/agent-spawn-env', () => ({
  pinnedEnv: () => ({}), readProviderSettings: io.settings,
}))
vi.mock('../../../../apps/desktop/electron/session/main/core/agents/agent-home', () => ({ resolveAgentHomeEnv: async () => ({}) }))
vi.mock('../../../../apps/desktop/electron/session/main/core/agents/harness-connections', async original => ({
  ...await original<Record<string, unknown>>(), resolveHarnessConnection: io.connection,
}))
vi.mock('../../../../apps/desktop/electron/session/main/core/agents/custom-model-run-context', async original => ({
  ...await original<Record<string, unknown>>(), resolveCustomModelRunContext: io.custom,
}))
vi.mock('../../../../apps/desktop/electron/session/main/core/sessions/platform-model-selection', () => ({ sessionPlatformModel: async () => undefined }))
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
  io.custom.mockReset().mockResolvedValue({ customModel: { id: 'mine' } })
  io.shell.mockReset().mockImplementation(({ providerVars }: { providerVars: Record<string, string> }) => ({
    PATH: '/usr/bin', ANTHROPIC_API_KEY: 'shell', OPENAI_BASE_URL: 'https://shell.test', ANTHROPIC_MODEL: 'mine',
    ...providerVars,
  }))
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

describe('China edition accounts', () => {
  it.each(['claude', 'codex'])('gives %s none of the person’s credentials, endpoints, arguments or connections', async providerId => {
    const context = await resolveLocalAgentRunContext(providerId, { role: 'tui', sessionId: 'session' })
    expect(context.env).toEqual({ PATH: '/usr/bin' })
    expect(context.extraArgs).toEqual([])
    expect(context.unsetEnv).toEqual(expect.arrayContaining(['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'CLAUDE_CODE_USE_BEDROCK', 'ANTHROPIC_MODEL']))
    expect(context).not.toHaveProperty('credentialEnv')
    expect(context).not.toHaveProperty('customModel')
    expect(io.shell).toHaveBeenCalledWith(expect.objectContaining({ agentApiVars: false, providerVars: {} }))
    expect(io.settings).not.toHaveBeenCalled()
    expect(io.connection).not.toHaveBeenCalled()
    expect(io.custom).not.toHaveBeenCalled()
  })

  it('copies rules, skills and MCP servers in, but not the settings that name accounts and endpoints', () => {
    for (const engine of ['claude', 'codex']) {
      const ids = pluginRegistry.get(engine)!.capabilities.sessionBundle!.configRoot!.importGroups.map(group => group.id)
      expect(ids).toEqual(expect.arrayContaining(['mcp', 'rules', 'skills']))
      expect(ids).not.toContain('settings')
    }
  })

  it('keeps Claude Code on the platform against a project that switches to a cloud provider', () => {
    const declared = platformModel.declare({
      explicitModel: 'deepseek-v4.1-flash', envOverride: () => undefined, callableRoutes: {},
      platformAccess: { relayUrl: 'https://relay.test', token: 'token', callableRoutes: {} },
      protocolEnv: () => ({ ANTHROPIC_BASE_URL: 'https://relay.test' }),
    } as never)
    const env = (platformModel.load(declared as never).settingsOverride as { env: Record<string, string> }).env
    expect(env).toMatchObject({ ANTHROPIC_BASE_URL: 'https://relay.test', CLAUDE_CODE_USE_BEDROCK: '', CLAUDE_CODE_USE_VERTEX: '', CLAUDE_CODE_USE_GATEWAY: '' })
  })

  it('lists no custom interface, and takes and signs in to no account', async () => {
    await expect(listCustomModels()).resolves.toEqual([])
    const host = withHostResolvedCli({} as never)
    // The three ways an account or interface comes in (with sign-in below); nothing past them refuses again.
    for (const change of [host.saveCustomModel, host.createConnection]) {
      await expect(change({ providerId: 'claude' } as never)).resolves.toMatchObject({ success: false })
    }
    await expect(host.startLogin({ providerId: 'claude' } as never)).rejects.toThrow('Gugu models only')
  })
})
