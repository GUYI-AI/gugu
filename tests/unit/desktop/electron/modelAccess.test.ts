import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const coreMocks = vi.hoisted(() => ({
  cachedAgentModelSelection: vi.fn(),
  findLocalAgentByUserId: vi.fn(),
  requireRuntimeAuth: vi.fn(),
}))

// Only the IO-bound helpers are stubbed. The protocol table is pure data and the
// production code derives from it, so mocking it here would just be a second copy
// that can silently drift from the real one.
vi.mock('@gugu/core', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...coreMocks,
}))
vi.mock('@gugu/core/cloud/config', () => ({
  getSupabaseAnonKey: () => 'public-anon-key',
  getSupabaseUrl: () => 'https://db.example.test',
}))

import { listPlatformModels, resolveAgentModelLaunch, issuePlatformModelAccess, renewPlatformModelAccess, revokePlatformModelAccess, checkpointPlatformModelAccess, modelAccessFailureReason } from '../../../../apps/desktop/electron/model-access'
import { createLogger } from '../../../../apps/desktop/electron/lib/logger'
import type { TeamTaskIdentity } from '../../../../apps/desktop/edition-team/main/funding'
import { resetInstallationCapabilitiesForTest } from '@gugu/core/cloud/optionalServices'
import { parsePlatformReasoningEfforts } from '../../../../apps/desktop/src/session/shared/core/agents/platform-model'

/** The installation answers capabilities() with these names; the official one by default. */
const offer = (...names: string[]) => resetInstallationCapabilitiesForTest({ release: '20261215190000', capabilities: new Set(names) })

// Issuance writes task funding and unsettled access records to the process home, not the launch env.
beforeEach(() => {
  offer('platform_models', 'billing')
  const home = mkdtempSync(join(tmpdir(), 'gugu-model-access-'))
  vi.stubEnv('GUGU_HOME', home)
  coreMocks.findLocalAgentByUserId.mockResolvedValue({ user_id: 'agent-1' })
  return () => rmSync(home, { recursive: true, force: true })
})

afterEach(() => {
  resetInstallationCapabilitiesForTest(null)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('optional official model provider', () => {
  it('does not request credentials or contact a model service the installation does not offer', async () => {
    offer()
    coreMocks.requireRuntimeAuth.mockClear()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('must not contact the model service'))
    await expect(listPlatformModels({} as never)).resolves.toEqual([])
    expect(coreMocks.requireRuntimeAuth).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('continues to surface a configured provider network failure', async () => {
    coreMocks.requireRuntimeAuth.mockResolvedValue({ accessToken: 'test-jwt', userId: 'owner-1' })
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('test network outage'))
    await expect(listPlatformModels({} as never)).rejects.toThrow('test network outage')
    expect(fetchMock).toHaveBeenCalledOnce()
  })
})

describe('resolveAgentModelLaunch', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    coreMocks.requireRuntimeAuth.mockResolvedValue({ accessToken: 'owner-jwt', userId: 'owner-1' })
  })

  it.each([
    {
      protocol: 'anthropic-messages' as const,
      engineId: 'claude',
      model: 'glm-5.2-claude',
      contextWindow: 1000000,
      expectedEnv: {
        ANTHROPIC_BASE_URL: 'https://models.example.test',
        ANTHROPIC_AUTH_TOKEN: 'short-token',
        ANTHROPIC_API_KEY: '',
        CLAUDE_CODE_MAX_CONTEXT_TOKENS: '1000000',
      },
    },
    {
      protocol: 'openai-responses' as const,
      engineId: 'codex',
      model: 'glm-5.2-codex',
      contextWindow: 1000000,
      expectedEnv: {
        OPENAI_BASE_URL: 'https://models.example.test/v1',
        OPENAI_API_KEY: 'short-token',
      },
    },
  ])('injects a short platform token for $protocol without mutating user config', async ({
    protocol, engineId, model, contextWindow, expectedEnv,
  }) => {
    coreMocks.cachedAgentModelSelection.mockReturnValue({ source: 'platform', modelId: 'glm-5.2', protocol })
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      session_id: 'access-session',
      relay_url: 'https://models.example.test/',
      token: 'short-token',
      model,
      protocol,
      context_window: contextWindow,
      reasoning_efforts: [],
      expires_at: '2026-07-30T12:00:00.000Z',
    }, { status: 201 }))

    const result = await resolveAgentModelLaunch({
      authProvider: {} as never,
      env: { GUGU_HOME: '/tmp/gugu-model-access-test' },
      agentUserId: 'agent-1',
      engineId,
      providerSessionId: 'provider-session',
    })

    expect(result).toMatchObject({
      model,
      env: expectedEnv,
      access: { accessSessionId: 'access-session', contextWindow },
    })
    expect(fetchMock).toHaveBeenCalledWith('https://db.example.test/functions/v1/model-access', expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({ Authorization: 'Bearer owner-jwt', apikey: 'public-anon-key' }),
    }))
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toMatchObject({
      action: 'issue', agent_user_id: 'agent-1', engine_id: engineId,
      model_id: 'glm-5.2', protocol, provider_session_id: 'provider-session',
    })
  })

  // @@@2503 会话页 composer 是会话的唯一决策点:决定由调用方给定,不再回头问 agent 的默认值。
  it('uses the caller-supplied selection instead of the agent-level default', async () => {
    coreMocks.cachedAgentModelSelection.mockReturnValue({
      source: 'platform', modelId: 'agent-level-model', protocol: 'openai-responses',
    })
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      session_id: 'access-session',
      relay_url: 'https://models.example.test/',
      token: 'short-token',
      model: 'glm-5.2-codex',
      protocol: 'openai-responses',
      context_window: 1000000,
      reasoning_efforts: [],
      expires_at: '2026-07-30T12:00:00.000Z',
    }, { status: 201 }))

    // restoreAllMocks 还原的是 spy 的实现,不清 vi.fn 的调用记录 —— 前面的用例调过同一个 mock。
    coreMocks.findLocalAgentByUserId.mockClear()
    coreMocks.cachedAgentModelSelection.mockClear()

    await resolveAgentModelLaunch({
      authProvider: {} as never,
      env: { GUGU_HOME: '/tmp/gugu-model-access-test' },
      agentUserId: 'agent-1',
      engineId: 'codex',
      selection: { source: 'platform', modelId: 'composer-model', protocol: 'openai-responses' },
    })

    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toMatchObject({
      model_id: 'composer-model',
    })
    // agent 级配置在这条路上没有发言权,连读都不该读 —— 读了就有被它盖回去的余地。
    expect(coreMocks.findLocalAgentByUserId).not.toHaveBeenCalled()
    expect(coreMocks.cachedAgentModelSelection).not.toHaveBeenCalled()
  })

  it.each([undefined, null, true, 0, -1, 12.5, '1000000'])(
    'refuses an issued ticket whose context_window is %s instead of launching without a window',
    async (contextWindow) => {
      coreMocks.cachedAgentModelSelection.mockReturnValue({
        source: 'platform', modelId: 'glm-5.2', protocol: 'anthropic-messages',
      })
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
        session_id: 'access-session',
        relay_url: 'https://models.example.test/',
        token: 'short-token',
        model: 'glm-5.2-claude',
        protocol: 'anthropic-messages',
        ...(contextWindow === undefined ? {} : { context_window: contextWindow }),
        reasoning_efforts: [],
        expires_at: '2026-07-30T12:00:00.000Z',
      }, { status: 201 }))

      await expect(resolveAgentModelLaunch({
        authProvider: {} as never,
        env: { GUGU_HOME: '/tmp/gugu-model-access-test' },
        agentUserId: 'agent-1',
        engineId: 'claude',
      })).rejects.toThrow(/glm-5.2-claude is missing model spec value context_window/)
    },
  )
})

describe('issued reviewer model filtering', () => {
  beforeEach(() => {
    coreMocks.requireRuntimeAuth.mockResolvedValue({ accessToken: 'fixture-jwt', userId: 'fixture-owner' })
  })

  it.each([0, 1, 2])('preserves ordinary switchable models when the reviewer is at index %s', async index => {
    const ordinary = [
      { id: 'gpt-6.1-sol', alias: 'sol-route', display_name: 'Sol', context_window: 1050000, reasoning_efforts: ['low', 'high'], input_image: true },
      { id: 'gpt-6-luna', alias: 'luna-route', display_name: 'Luna', context_window: 1050000, reasoning_efforts: [], input_image: false },
    ]
    const rows = [...ordinary]
    rows.splice(index, 0, { id: 'codex-auto-review', alias: 'reviewer-route', display_name: 'Reviewer', context_window: 400000, reasoning_efforts: [], input_image: false })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      session_id: 'fixture-access', relay_url: 'https://models.example.test', token: 'fixture-token',
      model: 'sol-route', protocol: 'openai-responses', expires_at: '2026-11-17T00:00:00.000Z',
      context_window: 1000000, reasoning_efforts: [],
      switchable_models: rows,
    }))
    const issued = await issuePlatformModelAccess({ authProvider: {} as never, agentUserId: 'fixture-agent',
      engineId: 'codex', modelId: 'gpt-6.1-sol', protocol: 'openai-responses' })
    expect(issued.switchableModels).toEqual([
      { id: 'gpt-6.1-sol', alias: 'sol-route', displayName: 'Sol', contextWindow: 1050000, reasoningEfforts: ['low', 'high'], inputImage: true },
      { id: 'gpt-6-luna', alias: 'luna-route', displayName: 'Luna', contextWindow: 1050000, reasoningEfforts: [], inputImage: false },
    ])
  })

  it.each([
    ['input_image', { context_window: 1050000, reasoning_efforts: [] }],
    ['context_window', { reasoning_efforts: [], input_image: false }],
    ['reasoning_efforts', { context_window: 1050000, input_image: false }],
  ])('fails loudly when a switchable model comes without its %s model spec value, instead of guessing it', async (missing, spec) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      session_id: 'fixture-access', relay_url: 'https://models.example.test', token: 'fixture-token',
      model: 'sol-route', protocol: 'openai-responses', expires_at: '2026-11-17T00:00:00.000Z',
      context_window: 1000000, reasoning_efforts: [],
      switchable_models: [{ id: 'gpt-6-luna', alias: 'luna-route', display_name: 'Luna', ...spec }],
    }))
    await expect(issuePlatformModelAccess({ authProvider: {} as never, agentUserId: 'fixture-agent',
      engineId: 'codex', modelId: 'gpt-6.1-sol', protocol: 'openai-responses' })).rejects.toThrow(`gpt-6-luna is missing model spec value ${missing}`)
  })

  it('keeps an all-reviewer switchable list empty', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      session_id: 'fixture-access', relay_url: 'https://models.example.test', token: 'fixture-token',
      model: 'sol-route', protocol: 'openai-responses', expires_at: '2026-11-17T00:00:00.000Z',
      context_window: 1000000, reasoning_efforts: [],
      switchable_models: [{ id: 'codex-auto-review', alias: 'reviewer-route' }],
    }))
    const issued = await issuePlatformModelAccess({ authProvider: {} as never, agentUserId: 'fixture-agent',
      engineId: 'codex', modelId: 'gpt-6.1-sol', protocol: 'openai-responses' })
    expect(issued.switchableModels).toEqual([])
  })
})

describe('listPlatformModels', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    coreMocks.requireRuntimeAuth.mockResolvedValue({ accessToken: 'owner-jwt' })
  })

  it('carries每条协议自己的积分倍率,并丢掉不可能是价格的值', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      models: [{
        id: 'glm-5.2',
        display_name: 'GLM 5.2',
        protocols: ['anthropic-messages', 'openai-responses'],
        enabled: true,
        context_window: 1000000,
        credit_multipliers: { 'anthropic-messages': 0.3, 'openai-responses': 0 },
      }],
    }))

    await expect(listPlatformModels({} as never)).resolves.toEqual([expect.objectContaining({
      id: 'glm-5.2',
      // ratio 0 不是「免费」而是坏条目;当作没有倍率,UI 少显示一个数字。
      creditMultipliers: { 'anthropic-messages': 0.3 },
      contextWindow: 1000000,
    })])
  })

  it('does not expose the internal reviewer as a main model even when the gateway lists it', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ models: [
      { id: 'codex-auto-review', display_name: 'Reviewer', protocols: ['openai-responses'], enabled: true },
      { id: 'gpt-6.1-sol', display_name: 'GPT-6.1 Sol', protocols: ['openai-responses'], enabled: true },
    ] }));
    const models = await listPlatformModels({} as never);
    expect(models.map(model => model.id)).toEqual(['gpt-6.1-sol']);
  });

  it('lists the catalog unchanged when the server sends no multipliers at all', async () => {
    // 倍率是 display-only:老服务端 / 网关问不到 → 空表,目录照常上架。
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      models: [{
        id: 'glm-5.2', display_name: 'GLM 5.2', protocols: ['openai-responses'],
        enabled: true,
      }],
    }))

    await expect(listPlatformModels({} as never)).resolves.toEqual([expect.objectContaining({
      id: 'glm-5.2', creditMultipliers: {},
      contextWindow: null,
    })])
  })

  // #7056 服务端照列、标 requires_membership 与 hidden(他在设置「模型」页关掉的);只认 true,旧服务端不带 ⇒ 都是 false。
  it('carries requires_membership and hidden, reading only true', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      models: [
        { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', protocols: ['anthropic-messages'], enabled: true, requires_membership: true, hidden: false },
        { id: 'deepseek-v4-flash', display_name: 'DeepSeek V4 Flash', protocols: ['anthropic-messages'], enabled: true, requires_membership: false, hidden: true },
        { id: 'glm-5.2', display_name: 'GLM 5.2', protocols: ['anthropic-messages'], enabled: true, requires_membership: 'yes', hidden: 'yes' },
        { id: 'glm-5.3', display_name: 'GLM 5.3', protocols: ['anthropic-messages'], enabled: true },
      ],
    }))

    const models = await listPlatformModels({} as never)
    expect(models.map((model) => [model.id, model.requiresMembership, model.hidden])).toEqual([
      ['claude-opus-5-5', true, false],
      ['deepseek-v4-flash', false, true],
      ['glm-5.2', false, false],
      ['glm-5.3', false, false],
    ])
  })
})

// #6447 推理档是逐模型的目录事实。`[]` 是答案(这个模型没有这根轴),坏值/缺席是「不知道」—— 两者分开。
describe('reasoning efforts from the directory (#6447)', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    coreMocks.requireRuntimeAuth.mockResolvedValue({ accessToken: 'owner-jwt' })
  })

  it.each([
    [['low', 'high', 'max'], ['low', 'high', 'max']],
    [[' low ', 'low', 'max'], ['low', 'max']],
    [[], []],
    [undefined, null],
    [null, null],
    ['low', null],
    [['low', 7], null],
    [['low', ''], null],
  ])('parsePlatformReasoningEfforts(%j) → %j', (value, expected) => {
    expect(parsePlatformReasoningEfforts(value)).toEqual(expected)
  })

  it('catalog rows carry each model its own levels; an old server without the column reads as null', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      models: [
        { id: 'glm-5.3', display_name: 'GLM-5.3', protocols: ['openai-responses'], enabled: true, reasoning_efforts: ['low', 'high', 'max'] },
        { id: 'minimax-m3', display_name: 'MiniMax M3', protocols: ['openai-responses'], enabled: true, reasoning_efforts: [] },
        { id: 'old', display_name: 'Old', protocols: ['openai-responses'], enabled: true },
      ],
    }))
    const models = await listPlatformModels({} as never)
    expect(models.map((m) => [m.id, m.reasoningEfforts])).toEqual([
      ['glm-5.3', ['low', 'high', 'max']],
      ['minimax-m3', []],
      ['old', null],
    ])
  })

  it('issuance carries the designated model levels and each switchable model its own', async () => {
    coreMocks.cachedAgentModelSelection.mockReturnValue({
      source: 'platform', modelId: 'glm-5.3', protocol: 'openai-responses',
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      session_id: 'access-session',
      relay_url: 'https://models.example.test/',
      token: 'short-token',
      model: 'glm-5.3',
      protocol: 'openai-responses',
      context_window: 1000000,
      reasoning_efforts: ['low', 'high', 'max'],
      switchable_models: [
        { id: 'glm-5.3', alias: 'glm-5.3', display_name: 'GLM-5.3', context_window: 1000000, reasoning_efforts: ['low', 'high', 'max'], input_image: false },
        { id: 'gpt-5.6-sol', alias: 'gpt-5.6-sol', display_name: 'GPT-5.6 Sol', context_window: 1050000, reasoning_efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'], input_image: true },
        { id: 'grok-4.5', alias: 'grok-4.5', display_name: 'Grok 4.5', context_window: 256000, reasoning_efforts: [], input_image: true },
      ],
      expires_at: '2026-07-30T12:00:00.000Z',
    }, { status: 201 }))

    const result = await resolveAgentModelLaunch({
      authProvider: {} as never,
      env: { GUGU_HOME: '/tmp/gugu-model-access-test' },
      agentUserId: 'agent-1',
      engineId: 'codex',
    })

    expect(result.access?.reasoningEfforts).toEqual(['low', 'high', 'max'])
    expect(result.access?.switchableModels.map((m) => [m.id, m.reasoningEfforts])).toEqual([
      ['glm-5.3', ['low', 'high', 'max']],
      ['gpt-5.6-sol', ['none', 'low', 'medium', 'high', 'xhigh', 'max']],
      ['grok-4.5', []],
    ])
  })

  // #6921 签发响应的 `callable_routes`(gugu-supabase#95):路由原文 → 能调的模型。
  async function issuedCallableRoutes(callableRoutes: unknown) {
    coreMocks.cachedAgentModelSelection.mockReturnValue({
      source: 'platform', modelId: 'gpt-6-astra', protocol: 'openai-responses',
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      session_id: 'access-session',
      relay_url: 'https://models.example.test/',
      token: 'short-token',
      model: 'gpt-6-astra',
      protocol: 'openai-responses',
      context_window: 872000,
      reasoning_efforts: [],
      expires_at: '2026-07-30T12:00:00.000Z',
      ...(callableRoutes === undefined ? {} : { callable_routes: callableRoutes }),
    }, { status: 201 }))
    const result = await resolveAgentModelLaunch({
      authProvider: {} as never,
      env: { GUGU_HOME: '/tmp/gugu-model-access-test' },
      agentUserId: 'agent-1',
      engineId: 'codex',
    })
    return result.access?.callableRoutes
  }

  it('issuance carries callable_routes verbatim, route keys untouched', async () => {
    await expect(issuedCallableRoutes({
      '/v1/responses': ['gpt-6-astra', 'glm-5.3'],
      '/v1/images/generations': ['gpt-image-2'],
    })).resolves.toEqual({
      '/v1/responses': ['gpt-6-astra', 'glm-5.3'],
      '/v1/images/generations': ['gpt-image-2'],
    })
  })

  it('an older server without callable_routes issues normally with an empty table, silently', async () => {
    const warn = vi.spyOn(createLogger('model-access'), 'warn').mockImplementation(() => undefined)
    await expect(issuedCallableRoutes(undefined)).resolves.toEqual({})
    expect(warn).not.toHaveBeenCalled()
  })

  it('drops malformed routes one by one instead of refusing the session, and says which', async () => {
    const warn = vi.spyOn(createLogger('model-access'), 'warn').mockImplementation(() => undefined)
    await expect(issuedCallableRoutes({
      '/v1/images/generations': ['gpt-image-2', 7, ' ', null],
      '/v1/images/edits': 'gpt-image-2',
      '/v1/alpha/search': [],
    })).resolves.toEqual({ '/v1/images/generations': ['gpt-image-2'] })
    expect(warn).toHaveBeenLastCalledWith(
      { routes: ['/v1/images/generations', '/v1/images/edits', '/v1/alpha/search'] },
      expect.stringContaining('callable_routes'),
    )
    warn.mockClear()
    // 键按原文收:两个只差空白的键各算各的,❌ 修剪后互相盖掉。
    await expect(issuedCallableRoutes({
      ' /v1/images/generations': ['dall-e-3'],
      '/v1/images/generations': ['gpt-image-2'],
    })).resolves.toEqual({
      ' /v1/images/generations': ['dall-e-3'],
      '/v1/images/generations': ['gpt-image-2'],
    })
    warn.mockClear()
    await expect(issuedCallableRoutes(['gpt-image-2'])).resolves.toEqual({})
    expect(warn).toHaveBeenCalledWith({ received: 'object' }, expect.stringContaining('not an object'))
  })
})

describe('fixed team model funding', () => {
  // Team funding exists only where the installation offers team organization.
  beforeEach(() => { offer('platform_models', 'billing', 'team_org') })
  const taskId = 'runtime-task-a'
  const funding = { kind: 'team', team_id: 'team-a', member_id: 'member-a', task_id: taskId, unit_version: 2, locked_at: '2026-11-15T00:00:00Z' }
  const teamAuth = { userId: 'principal-a', accessToken: `head.${Buffer.from(JSON.stringify({ sub: 'principal-a', session_id: 'auth-session-a', app_metadata: { gugu_account_kind: 'team_member' } })).toString('base64url')}.signature` }
  const request = { authProvider: {} as never, agentUserId: 'agent-team-a', engineId: 'codex', modelId: 'model-a', protocol: 'openai-responses' as const, sessionId: taskId }
  beforeEach(() => {
    coreMocks.requireRuntimeAuth.mockResolvedValue(teamAuth)
  })
  const context = { kind: 'team', team_id: 'team-a', member_id: 'member-a', member_identity_id: teamAuth.userId, member_state: 'active', membership_revision: 9, stop_reason: null }
  function issueReply(sessionId: string) {
    return { session_id: sessionId, relay_url: 'https://gateway.example.test', token: 'synthetic-ticket', model: 'model-a', protocol: 'openai-responses', context_window: 1000000, reasoning_efforts: [], expires_at: '2099-11-15T01:00:00Z', funding }
  }
  it('sends the team context once per issue and retains task/funding during keep-from replacement and renewal', async () => {
    let issued = 0
    const calls: Record<string, unknown>[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (String(url).includes('team-billing')) return new Response(JSON.stringify({ ok: true, data: context }))
      const body = JSON.parse(String(init?.body)); calls.push(body)
      return new Response(JSON.stringify(body.action === 'renew' ? { expires_at: '2099-11-15T02:00:00Z', funding } : issueReply(`team-access-${++issued}`)))
    })
    const first = await issuePlatformModelAccess(request)
    const next = await issuePlatformModelAccess({ ...request, keepFromAccessSessionId: first.accessSessionId })
    await renewPlatformModelAccess(request.authProvider, next.accessSessionId)
    expect(calls[0]).toMatchObject({ action: 'issue', team_id: 'team-a', member_identity_id: teamAuth.userId, task_id: taskId, expected_membership_revision: 9 })
    expect(calls[1]).toMatchObject({ action: 'issue', keep_from_session_id: first.accessSessionId, task_id: taskId })
    expect(calls[0].idempotency_key).toMatch(/^[0-9a-f-]{36}$/)
    expect(calls[1].idempotency_key).not.toBe(calls[0].idempotency_key)
    expect(calls[2]).toEqual({ action: 'renew', session_id: next.accessSessionId })
    expect(next.payer).toEqual(first.payer)
  })
  it('refuses reissue under a switched personal actor before making another request', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => new Response(JSON.stringify(String(url).includes('team-billing') ? { ok: true, data: context } : issueReply('team-access-a'))))
    const first = await issuePlatformModelAccess(request)
    coreMocks.requireRuntimeAuth.mockResolvedValue({ userId: 'personal-b', accessToken: 'personal-token' })
    await expect(issuePlatformModelAccess({ ...request, keepFromAccessSessionId: first.accessSessionId })).rejects.toThrow()
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
  it('classifies structured team limits without exposing backend diagnostics', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async url => new Response(JSON.stringify(String(url).includes('team-billing') ? { ok: true, data: context } : {
      error: { code: 'credits_exhausted', reason_code: 'team_credits_exhausted', message: 'private diagnostic' },
    }), { status: String(url).includes('team-billing') ? 200 : 409 }))
    const error = await issuePlatformModelAccess(request).catch(error => error)
    expect(error.reason_code).toBe('team_credits_exhausted')
    expect(error.message).not.toContain('private diagnostic')
    expect(modelAccessFailureReason(error)).toBe('shared-credits-exhausted')
  })
  // The failure benchmark's team refusals (tests/fixtures/failures/corpus.json): the cloud's own body, read as its reason.
  const teamRefusals = (JSON.parse(readFileSync(join(__dirname, '../../../fixtures/failures/corpus.json'), 'utf8')) as { cases: Array<{ id: string; subject: string; expect?: { reason: string }; replay?: { status: number; body: unknown } }> })
    .cases.filter(c => c.subject === 'access')
  it.each(teamRefusals.map(c => [c.id, c] as const))('benchmark %s is read as its reason', async (_, c) => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async url => String(url).includes('team-billing')
      ? new Response(JSON.stringify({ ok: true, data: context })) : new Response(JSON.stringify(c.replay!.body), { status: c.replay!.status }))
    expect(modelAccessFailureReason(await issuePlatformModelAccess(request).catch(error => error))).toBe(c.expect!.reason)
  })
  it('preserves session_ended for rotation without treating it as an exhausted team pool', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async url => new Response(JSON.stringify(String(url).includes('team-billing') ? { ok: true, data: context }
      : { reason: 'session_ended' }), { status: String(url).includes('team-billing') ? 200 : 409 }))
    const error = await issuePlatformModelAccess(request).catch(error => error)
    expect(error.reason).toBe('session_ended')
    expect(error.reason_code).toBeUndefined()
    expect(modelAccessFailureReason(error)).not.toMatch(/team-.*(?:cap|exhausted)/)
  })
  it('replays the exact persisted issue after response loss, even if the latest context revision and stop reason changed', async () => {
    const calls: Record<string, unknown>[] = []
    let latest: Record<string, unknown> = { ...context }
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (String(url).includes('team-billing')) return new Response(JSON.stringify({ ok: true, data: latest }))
      calls.push(JSON.parse(String(init?.body)))
      if (calls.length === 1) throw new TypeError('Synthetic lost response')
      return new Response(JSON.stringify(issueReply(`ticket-${calls.length}`)))
    })
    await expect(issuePlatformModelAccess(request)).rejects.toThrow()
    latest = { ...context, membership_revision: 10, stop_reason: 'team_credits_exhausted' }
    await issuePlatformModelAccess(request)
    expect(calls[1]).toEqual(calls[0])
    expect(calls[1].expected_membership_revision).toBe(9)
    latest = { ...context }
    await issuePlatformModelAccess(request)
    expect(calls[2].idempotency_key).not.toBe(calls[1].idempotency_key)
  })
  it.each(['issue_intent_ended', 'issue_revision_conflict'])('ends the persisted issue only on authoritative terminal code %s', async code => {
    const calls: Record<string, unknown>[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (String(url).includes('team-billing')) return new Response(JSON.stringify({ ok: true, data: { ...context, membership_revision: calls.length ? 10 : 9 } }))
      calls.push(JSON.parse(String(init?.body)))
      return calls.length === 1 ? new Response(JSON.stringify({ error: { code } }), { status: 409 }) : new Response(JSON.stringify(issueReply('new-ticket')))
    })
    await expect(issuePlatformModelAccess(request)).rejects.toMatchObject({ code })
    await issuePlatformModelAccess(request)
    expect(calls[1].idempotency_key).not.toBe(calls[0].idempotency_key)
    expect(calls[1].expected_membership_revision).toBe(10)
  })
  it.each(['billing_unavailable', 'version_conflict'])('retains the pending UUID for a nonterminal %s response', async code => {
    const calls: Record<string, unknown>[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (String(url).includes('team-billing')) return new Response(JSON.stringify({ ok: true, data: context }))
      calls.push(JSON.parse(String(init?.body)))
      return calls.length === 1 ? new Response(JSON.stringify({ error: { code } }), { status: code === 'billing_unavailable' ? 503 : 409 }) : new Response(JSON.stringify(issueReply('same-intent-ticket')))
    })
    await expect(issuePlatformModelAccess(request)).rejects.toMatchObject({ code })
    await issuePlatformModelAccess(request)
    expect(calls[1]).toEqual(calls[0])
  })
  it('retains the generated utility task ID along with the key across response loss', async () => {
    const calls: Record<string, unknown>[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (String(url).includes('team-billing')) return new Response(JSON.stringify({ ok: true, data: context }))
      const body = JSON.parse(String(init?.body)); calls.push(body)
      if (calls.length === 1) throw new TypeError('Synthetic lost response')
      return new Response(JSON.stringify({ ...issueReply('utility-ticket'), funding: { ...funding, task_id: body.task_id } }))
    })
    const utility = { ...request, sessionId: undefined }
    await expect(issuePlatformModelAccess(utility)).rejects.toThrow()
    const issued = await issuePlatformModelAccess(utility)
    expect(calls[1]).toEqual(calls[0])
    expect((issued.payer as TeamTaskIdentity).funding.task_id).toBe(calls[0].task_id)
  })
  it('does not use a pending issue receipt to bypass a currently disabled membership', async () => {
    let issueCalls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      if (String(url).includes('team-billing')) return new Response(JSON.stringify({ ok: true, data: { ...context, member_state: issueCalls ? 'disabled' : 'active' } }))
      issueCalls++; throw new TypeError('Synthetic lost response')
    })
    await expect(issuePlatformModelAccess(request)).rejects.toThrow()
    await expect(issuePlatformModelAccess(request)).rejects.toMatchObject({ code: 'membership_disabled' })
    expect(issueCalls).toBe(1)
  })
  it('refuses old live tickets after the same principal signs in with a different Auth session, but still settles them', async () => {
    const calls: Record<string, unknown>[] = []
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (String(url).includes('team-billing')) return new Response(JSON.stringify({ ok: true, data: context }))
      const body = JSON.parse(String(init?.body)); calls.push(body)
      return new Response(JSON.stringify(body.action === 'issue' ? issueReply('session-bound-ticket') : { state: 'ended', settled: true }))
    })
    const first = await issuePlatformModelAccess(request)
    coreMocks.requireRuntimeAuth.mockResolvedValue({ ...teamAuth, accessToken: teamAuth.accessToken.replace(teamAuth.accessToken.split('.')[1], Buffer.from(JSON.stringify({ sub: teamAuth.userId, session_id: 'auth-session-b', app_metadata: { gugu_account_kind: 'team_member' } })).toString('base64url')) })
    await expect(renewPlatformModelAccess(request.authProvider, first.accessSessionId)).rejects.toMatchObject({ code: 'team_task_auth_session_changed' })
    await expect(issuePlatformModelAccess({ ...request, keepFromAccessSessionId: first.accessSessionId })).rejects.toMatchObject({ code: 'team_task_auth_session_changed' })
    expect(fetcher).toHaveBeenCalledTimes(2)
    await checkpointPlatformModelAccess(request.authProvider, first.accessSessionId)
    await revokePlatformModelAccess(request.authProvider, first.accessSessionId)
    expect(calls.slice(1).map(call => call.action)).toEqual(['checkpoint', 'revoke'])
    const restarted = await issuePlatformModelAccess(request)
    expect((restarted.payer as TeamTaskIdentity).authSessionId).toBe('auth-session-b')
    expect((restarted.payer as TeamTaskIdentity).funding).toEqual((first.payer as TeamTaskIdentity).funding)
    expect(calls.at(-1)?.idempotency_key).not.toBe(calls[0].idempotency_key)
  })
  it('retains an unacknowledged intent and refuses automatic replay under a new login session', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      if (String(url).includes('team-billing')) return new Response(JSON.stringify({ ok: true, data: context }))
      throw new TypeError('Synthetic lost response')
    })
    await expect(issuePlatformModelAccess(request)).rejects.toThrow()
    coreMocks.requireRuntimeAuth.mockResolvedValue({ ...teamAuth, accessToken: `head.${Buffer.from(JSON.stringify({ sub: teamAuth.userId, session_id: 'auth-session-b', app_metadata: { gugu_account_kind: 'team_member' } })).toString('base64url')}.signature` })
    await expect(issuePlatformModelAccess(request)).rejects.toMatchObject({ code: 'team_task_auth_session_changed' })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

})
