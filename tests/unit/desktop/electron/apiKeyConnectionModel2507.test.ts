// #2507 第 3 步:「走模型注入」的 API Key 连接(pi / opencode / CodeBuddy)。
//  · 落成的启动值与平台会话同形,却一格都不像平台会话:没签令牌、没有中转环境、地址原样;
//  · 平台钩子只在「不上平台」时才问连接:选了咕咕的模型 ⇒ 平台那份逐字不变,连接一眼都不看;
//  · 连接那条路上没有签发(不铸令牌)、没有持有记录(不续期 / 不结算)、没有凭据目标。
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pluginRegistry } from '@gugu/session-plugins/agents'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const listAgents = vi.fn<(...args: unknown[]) => Promise<unknown>>()
const loadEngine = vi.fn<(...args: unknown[]) => Promise<unknown>>()
const resolveAgentModelLaunch = vi.fn<(...args: unknown[]) => Promise<unknown>>()
vi.mock('@gugu/core', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listAgents: (...args: unknown[]) => listAgents(...args),
}))
vi.mock('../../../../apps/desktop/electron/acp-engine-utils', () => ({
  loadEngine: (...args: unknown[]) => loadEngine(...args),
}))
vi.mock('../../../../apps/desktop/electron/model-access', async (importOriginal) => ({
  ModelAccessHttpError: (await importOriginal<Record<string, unknown>>()).ModelAccessHttpError,
  modelAccessFailureReason: (await importOriginal<Record<string, unknown>>()).modelAccessFailureReason,
  checkpointPlatformModelAccess: async () => undefined,
  issuePlatformModelAccess: async () => { throw new Error('not expected in this test') },
  resolveAgentModelLaunch: (...args: unknown[]) => resolveAgentModelLaunch(...args),
  revokePlatformModelAccess: async () => undefined,
  renewPlatformModelAccess: async () => ({ expiresAt: new Date(Date.now() + 60_000).toISOString() }),
  markPlatformAccessDetached: async () => undefined,
}))
vi.mock('../../../../apps/desktop/electron/session/main/core/sessions/getSessions', () => ({
  getSessions: async () => [],
}))
vi.mock('../../../../apps/desktop/electron/sessionpage/emdash-agent-provisioning', () => ({
  SESSION_CACHE_KEY: 'emdash_session_id',
  awaitSessionpageCloudIdentity: async () => undefined,
  provisionSessionpageAgentForSession: async () => null,
}))
vi.mock('../../../../apps/desktop/electron/capability-report-store', () => ({
  noteHostInjectedModel: async () => undefined,
}))

const {
  heldPlatformModelForSession,
  releasePlatformModelForSession,
  resetPlatformRelayPersistenceForTest,
  sessionBundleModelFor,
} = await import('../../../../apps/desktop/electron/sessionpage/sessionpage-platform-model')
const { createSessionpagePlatformHooks } = await import('../../../../apps/desktop/electron/sessionpage/sessionpage-platform-hooks')
const { connectionModelLaunch, isConnectionLaunch, notOnPlatform } = await import('../../../../apps/desktop/electron/sessionpage/connection-model-launch')
const { providerDeliversModelViaConfigFile, providerUsesSessionProcessConfig } = await import('../../../../apps/desktop/electron/capability-bundle')


const SESSION = 'conv-2507'
const ENDPOINT = 'https://gateway.example/api/v1'
const KEY = 'sk-user-connection'
/** 连接的名字(用户没写备注时建连接生成的那种)。 */
const NAME = 'Pi 1'
const authProvider = {
  getAuth: async () => ({ accessToken: 't', refreshToken: null, userId: 'owner-1' }),
} as never

function platformLaunch(engine: string, model: string) {
  listAgents.mockResolvedValue([{ gugu_user_id: 'agent-1', cache: { emdash_session_id: SESSION } }])
  loadEngine.mockResolvedValue({ id: engine })
  resolveAgentModelLaunch.mockResolvedValue({
    selection: { source: 'platform', modelId: model, protocol: 'openai-responses' },
    model,
    env: { OPENAI_BASE_URL: 'https://relay.example/v1', OPENAI_API_KEY: 'sk-session' },
    access: {
      accessSessionId: 'sess-platform',
      relayUrl: 'https://relay.example',
      token: 'sk-session',
      model,
      modelId: model,
      protocol: 'openai-responses',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      contextWindow: 200_000,
      reasoningEfforts: null,
      switchableModels: [], membershipLocked: [],
      callableRoutes: {},
    },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('GUGU_HOME', mkdtempSync(join(tmpdir(), 'gugu-2507-')))
})
afterEach(async () => {
  await releasePlatformModelForSession(SESSION).catch(() => undefined)
  vi.unstubAllEnvs()
})
afterAll(() => resetPlatformRelayPersistenceForTest())

describe('connectionModelLaunch: a connection in the platform launch shape, never a platform session', () => {
  it.each(['pi', 'opencode', 'codebuddy'])('%s: the connection address/key/model, no token, no relay env, address verbatim', (providerId) => {
    for (const surface of ['cui', 'tui'] as const) {
      const launch = connectionModelLaunch({ providerId, surface, name: NAME, endpoint: ENDPOINT, apiKey: KEY, models: ['user-model'] })
      expect(launch).toMatchObject({ accessSessionId: null, expiresAt: null, env: {}, model: null, clientArgs: [], settingsDocumentPath: null })
      // 平台中转补 `/v1`;一把连接的地址就是用户填的那个,❌ 补。
      expect(launch.platformProvider).toEqual({ baseUrl: ENDPOINT, apiKey: KEY })
      // 提供方叫连接的名字:地址和 key 都是用户的,这一家的界面上 ❌「Gugu 平台额度」/ `gugu-platform`。
      expect(launch.modelCapability).toMatchObject({ model: 'user-model', providerName: NAME, platformProvider: { baseUrl: ENDPOINT, apiKey: KEY } })
      expect(launch.modelCapability?.contextWindow).toBeUndefined()
      expect(notOnPlatform(launch)).toBe(false)
    }
  })

  it('reaches each agent through the same channel its platform model uses', () => {
    // pi / CodeBuddy:模型走这一家自己的配置文件 ⇒ 宿主一个键都不发,声明整份进会话包。
    for (const providerId of ['pi', 'codebuddy']) {
      const launch = connectionModelLaunch({ providerId, surface: 'cui', name: NAME, endpoint: ENDPOINT, apiKey: KEY, models: ['user-model'] })
      expect(launch.spawnEnv, providerId).toEqual({})
      expect(sessionBundleModelFor(providerId, 'acp', launch), providerId).toBe(launch.modelCapability)
      expect(sessionBundleModelFor(providerId, 'tui', launch), providerId).toBe(launch.modelCapability)
    }
    // opencode:模型走它的进程配置文档 ⇒ 那份文档在 spawnEnv 里,会话包里不再放一份。
    const opencode = connectionModelLaunch({ providerId: 'opencode', surface: 'cui', name: NAME, endpoint: ENDPOINT, apiKey: KEY, models: ['user-model'] })
    const document = JSON.parse(opencode.spawnEnv.OPENCODE_CONFIG_CONTENT!)
    expect(document.provider['api-key-connection']).toMatchObject({ name: NAME, options: { baseURL: ENDPOINT, apiKey: KEY } })
    expect(document.model).toBe('api-key-connection/user-model')
    expect(opencode.spawnEnv.OPENCODE_CONFIG_CONTENT).not.toMatch(/gugu-platform|Gugu 平台额度/)
    expect(sessionBundleModelFor('opencode', 'acp', opencode)).toBeNull()
  })

  it('a connection that names several models declares all of them; the first is the start model', () => {
    const launch = connectionModelLaunch({ providerId: 'opencode', surface: 'cui', name: NAME, endpoint: ENDPOINT, apiKey: KEY, models: ['m-1', 'm-2', 'm-3'] })
    const document = JSON.parse(launch.spawnEnv.OPENCODE_CONFIG_CONTENT!)
    expect(document.model).toBe('api-key-connection/m-1')
    expect(Object.keys(document.provider['api-key-connection'].models).sort()).toEqual(['m-1', 'm-2', 'm-3'])
  })

  it.each(['dsh', 'hermes', 'qwen', 'opencode', 'pi'])('%s: the declared model set of a several-model connection includes the start model', (providerId) => {
    const launch = connectionModelLaunch({ providerId, surface: 'cui', name: NAME, endpoint: ENDPOINT, apiKey: KEY, models: ['m-1', 'm-2'] })
    expect(launch.modelCapability?.platformModels?.map(({ id }) => id)).toEqual(['m-1', 'm-2'])
  })

  it('dsh: a several-model connection starts on the selected model', () => {
    const launch = connectionModelLaunch({ providerId: 'dsh', surface: 'cui', name: NAME, endpoint: ENDPOINT, apiKey: KEY, protocol: 'anthropic-messages', models: ['deepseek-flash', 'deepseek-v4-pro'] })
    const materialized = pluginRegistry.get('dsh')!.behavior.sessionBundle!.materialize(
      { surface: 'acp', lifecycle: 'fresh', cwd: tmpdir() },
      { mcpServers: [], env: { GUGU_HOME: mkdtempSync(join(tmpdir(), 'gugu-dsh-connection-')) }, model: launch.modelCapability, autonomy: null, promptBlocks: {}, packages: [] } as never,
    )
    const rows = JSON.parse(materialized.artifacts[0]!.content) as { id: string; config?: { model?: string; models?: { id: string }[] } }[]
    expect(rows.find(({ id }) => id === 'acp')?.config?.model).toBe('deepseek-flash')
    expect(rows.find(({ id }) => id === 'llm-deepseek')?.config?.models?.map(({ id }) => id)).toEqual(['deepseek-flash', 'deepseek-v4-pro'])
  })

  it('an address that only speaks Chat Completions: pi writes `openai-completions`, opencode the openai-compatible package', async () => {
    const chat = { name: NAME, endpoint: ENDPOINT, apiKey: KEY, models: ['m-1', 'm-2'], protocol: 'openai-chat-completions' as const }
    const opencode = JSON.parse(connectionModelLaunch({ providerId: 'opencode', surface: 'cui', ...chat }).spawnEnv.OPENCODE_CONFIG_CONTENT!)
    expect(opencode.provider['api-key-connection'].npm).toBe('@ai-sdk/openai-compatible')
    const responses = JSON.parse(connectionModelLaunch({ providerId: 'opencode', surface: 'cui', ...chat, protocol: 'openai-responses' }).spawnEnv.OPENCODE_CONFIG_CONTENT!)
    expect(responses.provider['api-key-connection'].npm).toBe('@ai-sdk/openai')

  })

  it('refuses an agent with no platform model writer', () => {
    expect(() => connectionModelLaunch({ providerId: 'kiro', surface: 'cui', name: NAME, endpoint: ENDPOINT, apiKey: KEY, models: ['m'] }))
      .toThrow(/custom models need this harness's model writer/)
  })

  // These harnesses take their model neither from a process config nor from the session bundle's file, so on the
  // ACP leg the connection reaches them only as the bundle's process environment; nothing else carries it.
  it.each([
    ['gemini', 'gemini-generate-content'], ['qwen', 'openai-chat-completions'], ['copilot', 'openai-responses'], ['hermes', 'openai-responses'], ['zcode', 'openai-responses'],
  ] as const)('%s: the connection rides the process environment, its only channel on the ACP leg', (providerId, protocol) => {
    expect(providerUsesSessionProcessConfig(providerId)).toBe(false)
    expect(providerDeliversModelViaConfigFile(providerId, 'acp')).toBe(false)
    const launch = connectionModelLaunch({ providerId, surface: 'cui', name: NAME, endpoint: ENDPOINT, apiKey: KEY, protocol, models: ['user-model'] })
    expect(isConnectionLaunch(launch)).toBe(true)
    const values = Object.values(launch.spawnEnv)
    expect(values.some((value) => value.includes(KEY)), providerId).toBe(true)
    expect(values.some((value) => value.includes('user-model')), providerId).toBe(true)
    // The platform envelope injects only a platform launch's `env`; a connection's is empty, so this is the one copy.
    expect(launch.env).toEqual({})
  })

  it('qoder: a connection is refused, since its writer needs a session settings document', () => {
    expect(() => connectionModelLaunch({ providerId: 'qoder', surface: 'cui', name: NAME, endpoint: ENDPOINT, apiKey: KEY, protocol: 'openai-chat-completions', models: ['m'] }))
      .toThrow(/cannot ride a session settings document/)
  })

  it('feeds the Gemini writer its native endpoint and local token', () => {
    const launch = connectionModelLaunch({ providerId: 'gemini', surface: 'cui', name: NAME, endpoint: ENDPOINT, apiKey: KEY, protocol: 'gemini-generate-content', models: ['custom-gemini'] })
    expect(launch.spawnEnv).toMatchObject({ GOOGLE_GEMINI_BASE_URL: ENDPOINT, GEMINI_API_KEY: KEY, GEMINI_MODEL: 'custom-gemini' })
  })
})

describe('platform hooks: the connection only where the session is not on platform', () => {
  const connection = (providerId: string, surface: 'cui' | 'tui') =>
    connectionModelLaunch({ providerId, surface, name: NAME, endpoint: ENDPOINT, apiKey: KEY, models: ['user-model'] })

  function hooks(connectionModel?: (input: { providerId: string; surface: 'cui' | 'tui' }) => Promise<ReturnType<typeof connectionModelLaunch> | null>) {
    return createSessionpagePlatformHooks({
      authProvider: () => authProvider,
      provisionDeps: {} as never,
      env: process.env,
      ...(connectionModel ? { connectionModel } : {}),
    })
  }
  const acpInfo = (platformModel: { modelId: string } | null) => ({
    sessionId: SESSION,
    projectId: 'project-1',
    providerId: 'pi',
    cwd: '/work',
    platformModel,
  })
  const ptyInfo = (platformModel: { modelId: string } | null) => ({
    sessionId: SESSION,
    projectId: 'project-1',
    providerId: 'pi',
    cwd: '/work',
    start: 'fresh',
    platformModel,
  }) as never

  it('own model (not on platform): the selected connection, with no token issued and nothing held', async () => {
    const connectionModel = vi.fn(async ({ providerId, surface }: { providerId: string; surface: 'cui' | 'tui' }) => connection(providerId, surface))
    const h = hooks(connectionModel)

    const acp = await h.acpPlatformModel(acpInfo(null))
    expect(connectionModel).toHaveBeenCalledWith({ providerId: 'pi', surface: 'cui', sessionId: SESSION })
    expect(acp.platformProvider).toEqual({ baseUrl: ENDPOINT, apiKey: KEY })
    expect(acp.modelCapability?.model).toBe('user-model')
    // The session bundle carries it to engines the envelope injector skips (gemini, qwen, zcode…).
    expect(isConnectionLaunch(acp)).toBe(true)

    const { platform: pty, reusedHeld } = await h.ptyPlatform(ptyInfo(null))
    expect(connectionModel).toHaveBeenLastCalledWith({ providerId: 'pi', surface: 'tui', sessionId: SESSION })
    expect(reusedHeld).toBe(false)
    expect(pty.modelCapability?.platformProvider).toEqual({ baseUrl: ENDPOINT, apiKey: KEY })

    // 不铸令牌、不持有、不续期:控制面一次都没问,手里没有这条会话的平台记录。
    expect(resolveAgentModelLaunch).not.toHaveBeenCalled()
    expect(heldPlatformModelForSession(SESSION)).toBeNull()
    expect(h.targetForSession(SESSION)?.credentialGeneration).toBeUndefined()
    // 信封注入器照「不上平台」处理:不发信封。
    expect(await h.acpInjector(acpInfo(null))).toBeNull()
  })

  it('a Gugu model (on platform): the platform launch, unchanged, and the connection never asked', async () => {
    platformLaunch('pi', 'glm-5.3')
    const connectionModel = vi.fn(async () => connection('pi', 'cui'))
    const withConnection = await hooks(connectionModel).acpPlatformModel(acpInfo({ modelId: 'glm-5.3' }))
    expect(connectionModel).not.toHaveBeenCalled()
    expect(withConnection.accessSessionId).toBe('sess-platform')
    expect(isConnectionLaunch(withConnection)).toBe(false)
    expect(withConnection.modelCapability?.platformProvider?.apiKey).not.toBe(KEY)
    expect(JSON.stringify(withConnection)).not.toContain(ENDPOINT)
    await releasePlatformModelForSession(SESSION)

    // 同一份输入,宿主没装连接那一格:逐字相同(到期时刻与中转 route 是每次签发现取的,不比)。
    platformLaunch('pi', 'glm-5.3')
    const without = await hooks().acpPlatformModel(acpInfo({ modelId: 'glm-5.3' }))
    const comparable = (launch: object) => JSON.parse(JSON.stringify({ ...launch, expiresAt: null })
      .replace(/\/gugu-platform-relay\/[a-f0-9-]+\//g, '/gugu-platform-relay/<route>/'))
    expect(comparable(withConnection)).toEqual(comparable(without))
  })

  it('native connection selected (resolver returns null): exactly as without connections', async () => {
    const h = hooks(async () => null)
    const acp = await h.acpPlatformModel(acpInfo(null))
    const plain = await hooks().acpPlatformModel(acpInfo(null))
    expect(acp).toEqual(plain)
    expect(notOnPlatform(acp)).toBe(true)
    expect(isConnectionLaunch(acp)).toBe(false)
  })
})
