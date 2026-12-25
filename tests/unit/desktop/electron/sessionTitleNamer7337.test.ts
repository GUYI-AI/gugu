// #7337 咕咕给新会话起名的主进程那一半:只给刚建的会话起、拿到身份才签票、模型回来的那一刻才落名;
// 没积分 / 要会员 / 超时都安静地留着当前标题;用过的票一律结掉。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const issuePlatformModelAccess = vi.fn()
const revokePlatformModelAccess = vi.fn(async (..._args: unknown[]) => undefined)
const fetchMock = vi.fn()
const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
let failureReason = 'membership-required'

vi.mock('../../../../apps/desktop/electron/model-access', () => ({
  issuePlatformModelAccess: (...args: unknown[]) => issuePlatformModelAccess(...args),
  revokePlatformModelAccess: (...args: unknown[]) => revokePlatformModelAccess(...args),
  modelAccessFailureReason: () => failureReason,
}))
vi.mock('../../../../apps/desktop/electron/lib/logger', () => ({
  createLogger: () => log,
}))

const { installEgress, createEgress } = await import('@gugu/core/shared/egress')
installEgress(createEgress({ name: 'test', fetch: (...args: unknown[]) => fetchMock(...args) as Promise<Response>, webSocket: () => { throw new Error('no socket in this test') }, classify: () => null }))
const { createSessionTitleNamer } = await import('../../../../apps/desktop/electron/session-title-namer')

const LONG = '帮我看看为什么登录之后又跳回首页了，应该是 auth.ts 里 verifyLoginOtp 那块的问题'

function ticket(overrides: Record<string, unknown> = {}) {
  return { accessSessionId: 'access-1', relayUrl: 'https://relay.test', token: 'tok', model: 'glm-5.3-flash', reasoningEfforts: ['low', 'high', 'max'], membershipLocked: [], ...overrides }
}

function reply(status: number, body: unknown) {
  return Response.json(body, { status })
}

let clock = Date.parse('2026-10-16T19:00:00Z')
const applyTitle = vi.fn(async (..._args: unknown[]) => true)
const awaitAgentIdentity = vi.fn(async (_agentUserId: string) => undefined)
let state = { fallback: true, firstUtterance: LONG as string | undefined }
let model: string | null = 'glm-5.3-flash'
let instructions = ''
let signedIn = true

function namer() {
  return createSessionTitleNamer({
    authProvider: () => signedIn ? ({}) as never : null,
    awaitAgentIdentity,
    titleSettings: async () => ({ model, instructions }),
    titleState: () => state,
    applyTitle,
    now: () => clock,
  })
}

beforeEach(() => {
  clock = Date.parse('2026-10-16T19:00:00Z')
  state = { fallback: true, firstUtterance: LONG }
  model = 'glm-5.3-flash'
  instructions = ''
  signedIn = true
  failureReason = 'membership-required'
  Object.values(log).forEach(method => method.mockClear())
  applyTitle.mockReset().mockResolvedValue(true)
  awaitAgentIdentity.mockReset().mockResolvedValue(undefined)
  issuePlatformModelAccess.mockReset().mockResolvedValue(ticket())
  revokePlatformModelAccess.mockClear()
  fetchMock.mockReset().mockImplementation(async () => reply(200, { choices: [{ message: { content: '{"title": "verifyLoginOtp 登录后跳回首页"}' } }] }))
})
afterEach(() => {
  vi.useRealTimers()
})

describe('起名', () => {
  it.each([
    ['搜索一下南京天气', '搜索一下南京天气'],
    ['  修复登录跳转  ', '修复登录跳转'],
    ['  南京\n  天气\t ', '南京 天气'],
  ])('短首轮 %j 直接成为自动名,不等待云端身份或调用模型', async (firstUtterance, title) => {
    state = { fallback: true, firstUtterance }
    const n = namer()
    n.sessionCreated({ id: 'short' })
    await expect(n.agentProvisioned('short', 'agent-short')).resolves.toBe('named')
    expect(applyTitle).toHaveBeenCalledWith('short', title)
    expect(awaitAgentIdentity).not.toHaveBeenCalled()
    expect(issuePlatformModelAccess).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([' \n\t ', '？！……', '😀🎉', 'ℹ️', '1️⃣'])('无可用文字的首轮 %j 保持默认名', async firstUtterance => {
    state = { fallback: true, firstUtterance }
    const n = namer()
    n.sessionCreated({ id: 'empty' })
    await expect(n.agentProvisioned('empty', 'agent-empty')).resolves.toBe('too-short')
    expect(applyTitle).not.toHaveBeenCalled()
    expect(issuePlatformModelAccess).not.toHaveBeenCalled()
  })

  it('新建的会话拿到身份后以它的名义签票,把首轮交给设置里的模型,落下起出来的名,结掉票', async () => {
    const n = namer()
    n.sessionCreated({ id: 's1', createdAt: '2026-10-16 19:00:00' })
    await expect(n.agentProvisioned('s1', 'agent-1')).resolves.toBe('named')

    expect(issuePlatformModelAccess).toHaveBeenCalledWith(expect.objectContaining({
      agentUserId: 'agent-1', modelId: 'glm-5.3-flash', protocol: 'openai-chat-completions', sessionId: 's1',
    }))
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://relay.test/v1/chat/completions')
    // The issued spec of glm-5.3-flash on production; its upstream rejects `thinking: {type: disabled}` with 400 since 2026-12-16.
    expect(JSON.parse(String(init.body))).toMatchObject({ reasoning_effort: 'low' })
    expect(JSON.parse(String(init.body))).not.toHaveProperty('thinking')
    expect(applyTitle).toHaveBeenCalledWith('s1', 'verifyLoginOtp 登录后跳回首页')
    expect(revokePlatformModelAccess).toHaveBeenCalledWith(expect.anything(), 'access-1')
  })

  it('签票之前先等这个 agent 的云端身份落地;身份供给失败就不签票', async () => {
    let landed: () => void = () => undefined
    awaitAgentIdentity.mockReturnValueOnce(new Promise<undefined>((resolve) => { landed = () => resolve(undefined) }))
    let n = namer()
    n.sessionCreated({ id: 's1' })
    const outcome = n.agentProvisioned('s1', 'agent-1')
    await Promise.resolve()
    expect(awaitAgentIdentity).toHaveBeenCalledWith('agent-1')
    expect(issuePlatformModelAccess).not.toHaveBeenCalled()
    landed()
    await expect(outcome).resolves.toBe('named')

    awaitAgentIdentity.mockRejectedValueOnce(new Error('cloud identity provisioning failed'))
    n = namer()
    n.sessionCreated({ id: 's2' })
    await expect(n.agentProvisioned('s2', 'agent-2')).resolves.toBe('failed')
    expect(issuePlatformModelAccess).toHaveBeenCalledTimes(1)
  })

  it('设置里的「起名要求」随请求带上,排在硬规则之前', async () => {
    instructions = '用英文'
    const n = namer()
    n.sessionCreated({ id: 's1' })
    await n.agentProvisioned('s1', 'agent-1')
    const system = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body)).messages[0].content as string
    expect(system).toContain('用英文')
    expect(system.indexOf('用英文')).toBeLessThan(system.indexOf('Return JSON'))
  })

  it('同一条会话只起一次:身份事件再来一遍不再签票', async () => {
    const n = namer()
    n.sessionCreated({ id: 's1' })
    await n.agentProvisioned('s1', 'agent-1')
    await expect(n.agentProvisioned('s1', 'agent-1')).resolves.toBe('not-pending')
    expect(issuePlatformModelAccess).toHaveBeenCalledTimes(1)
  })

  it('恢复归档的老会话(也发 session:created)不起名', async () => {
    const n = namer()
    n.sessionCreated({ id: 'old', createdAt: '2026-09-01 08:00:00' })
    await expect(n.agentProvisioned('old', 'agent-1')).resolves.toBe('not-pending')
    expect(issuePlatformModelAccess).not.toHaveBeenCalled()
  })

  it('没建过的会话(开旧会话也会供给身份)不起名', async () => {
    await expect(namer().agentProvisioned('resumed', 'agent-1')).resolves.toBe('not-pending')
    expect(issuePlatformModelAccess).not.toHaveBeenCalled()
  })

  it('设置里关掉了、已有名字、首轮没有可用文字:都不签票', async () => {
    for (const [setup, outcome] of [
      [() => { model = null }, 'disabled'],
      [() => { state = { fallback: false, firstUtterance: LONG } }, 'not-fallback'],
      [() => { state = { fallback: true, firstUtterance: '  ' } }, 'too-short'],
    ] as const) {
      model = 'glm-5.3-flash'
      state = { fallback: true, firstUtterance: LONG }
      setup()
      const n = namer()
      n.sessionCreated({ id: 's1' })
      await expect(n.agentProvisioned('s1', 'agent-1')).resolves.toBe(outcome)
    }
    expect(issuePlatformModelAccess).not.toHaveBeenCalled()
  })

  it('短首轮落名时仍尊重先到的人为或自动名', async () => {
    state = { fallback: true, firstUtterance: '南京天气' }
    applyTitle.mockResolvedValue(false)
    const n = namer()
    n.sessionCreated({ id: 'short' })
    await expect(n.agentProvisioned('short', 'agent-short')).resolves.toBe('superseded')
    expect(issuePlatformModelAccess).not.toHaveBeenCalled()
  })

  it.each(['disabled', 'not-fallback', 'too-short', 'signed-out', 'not-pending'] as const)('记录不发请求的起名结局 %s', async outcome => {
    if (outcome === 'disabled') model = null
    if (outcome === 'not-fallback') state.fallback = false
    if (outcome === 'too-short') state.firstUtterance = '  '
    if (outcome === 'signed-out') signedIn = false
    const n = namer()
    if (outcome !== 'not-pending') n.sessionCreated({ id: 's1' })
    await expect(n.agentProvisioned('s1', 'agent-1')).resolves.toBe(outcome)
    expect(log.info).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1', outcome }), 'session title: finished')
    expect(issuePlatformModelAccess).not.toHaveBeenCalled()
  })

  it('模型回来时人已经改了名 / harness 已经起了名:不收,票照样结掉', async () => {
    applyTitle.mockResolvedValue(false)
    const n = namer()
    n.sessionCreated({ id: 's1' })
    await expect(n.agentProvisioned('s1', 'agent-1')).resolves.toBe('superseded')
    expect(revokePlatformModelAccess).toHaveBeenCalledTimes(1)
  })

  it('签不出票(要会员)、模型要会员、网关 402/403:安静地留着当前标题', async () => {
    issuePlatformModelAccess.mockRejectedValueOnce(new Error('insufficient credits'))
    let n = namer()
    n.sessionCreated({ id: 'a' })
    await expect(n.agentProvisioned('a', 'agent-1')).resolves.toBe('refused')

    issuePlatformModelAccess.mockResolvedValueOnce(ticket({ membershipLocked: ['glm-5.3-flash'] }))
    n = namer()
    n.sessionCreated({ id: 'b' })
    await expect(n.agentProvisioned('b', 'agent-1')).resolves.toBe('refused')

    fetchMock.mockResolvedValueOnce(reply(402, { error: { message: '积分用完' } }))
    n = namer()
    n.sessionCreated({ id: 'c' })
    await expect(n.agentProvisioned('c', 'agent-1')).resolves.toBe('refused')

    // 积分为 0 时票照常签,网关实测回 400 + credits_exhausted(2026-10-16 预发)。
    fetchMock.mockResolvedValueOnce(reply(400, { error: { message: '咕咕积分不足。', code: 'credits_exhausted' } }))
    n = namer()
    n.sessionCreated({ id: 'd' })
    await expect(n.agentProvisioned('d', 'agent-1')).resolves.toBe('refused')

    expect(applyTitle).not.toHaveBeenCalled()
    // 签出来的三张票都结掉了(第一次没签出票)。
    expect(revokePlatformModelAccess).toHaveBeenCalledTimes(3)
  })

  it('起名的模型签不出票(下架、不在 Chat Completions 上):是故障,记 warn,不当成「不给」', async () => {
    // 2026-12-05 测试库:glm-5.3-flash 被停用,签票回 409 model_unavailable,每一条新会话都起名失败却只记了 info。
    failureReason = 'model-unavailable'
    issuePlatformModelAccess.mockRejectedValueOnce(new Error('model route is unavailable'))
    const n = namer()
    n.sessionCreated({ id: 's1' })
    await expect(n.agentProvisioned('s1', 'agent-1')).resolves.toBe('failed')
    expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1', reason: 'model-unavailable' }), 'session title: could not get a platform ticket, keeping the current title')
    expect(applyTitle).not.toHaveBeenCalled()
  })

  it('别的 4xx / 5xx 是真故障,不当成「不给」', async () => {
    fetchMock.mockResolvedValueOnce(reply(400, { error: { message: 'bad request', code: 'invalid_value' } }))
    const n = namer()
    n.sessionCreated({ id: 's1' })
    await expect(n.agentProvisioned('s1', 'agent-1')).resolves.toBe('failed')
  })

  it('模型回的不是一个能用的名:不落', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { choices: [{ message: { content: '' } }] }))
    const n = namer()
    n.sessionCreated({ id: 's1' })
    await expect(n.agentProvisioned('s1', 'agent-1')).resolves.toBe('unusable')
    expect(applyTitle).not.toHaveBeenCalled()
  })

  it.each([
    ['Payment webhook retries', 'named'],
    ['CSV export quoted commas in fields', 'named'], // 34 wide
    ['Payment webhook retry double charge flow', 'named'], // 40 wide
    ['Payment webhook retry double charge fixes', 'unusable'], // 41 wide
    ['登录跳转', 'named'],
    ['登录页反复跳回自己的问题排查与修复方案', 'named'], // 19 字 = 38 wide
    ['登录页反复跳回自己的问题排查与修复方案说明', 'unusable'], // 21 字 = 42 wide
  ])('起出来的名按显示宽度量(汉字 2、其余 1,上限 40):%j → %s,❌ 截成半句', async (title, outcome) => {
    fetchMock.mockResolvedValueOnce(reply(200, { choices: [{ message: { content: JSON.stringify({ title }) } }] }))
    const n = namer()
    n.sessionCreated({ id: 's1' })
    await expect(n.agentProvisioned('s1', 'agent-1')).resolves.toBe(outcome)
    if (outcome === 'named') expect(applyTitle).toHaveBeenCalledWith('s1', title)
    else expect(applyTitle).not.toHaveBeenCalled()
  })

  it.each([false, true])('处理 12 秒才返回的标题，已有名字=%s', async (renamed) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => {
      setTimeout(() => resolve(reply(200, { choices: [{ message: { content: '{"title": "登录跳转"}' } }] })), 12_000)
    }))
    const n = namer()
    n.sessionCreated({ id: 's1' })
    const outcome = n.agentProvisioned('s1', 'agent-1')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(applyTitle).not.toHaveBeenCalled()
    if (renamed) applyTitle.mockResolvedValueOnce(false)
    await vi.advanceTimersByTimeAsync(2_000)
    await expect(outcome).resolves.toBe(renamed ? 'superseded' : 'named')
    expect(applyTitle).toHaveBeenCalledExactlyOnceWith('s1', '登录跳转')
    expect(revokePlatformModelAccess).toHaveBeenCalledTimes(1)
  })

  it('30 秒预算到了还没回:放弃,票结掉,标题不动', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    fetchMock.mockImplementationOnce((_url: string, init: RequestInit) => new Promise((_, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
    }))
    const n = namer()
    n.sessionCreated({ id: 's1' })
    const outcome = n.agentProvisioned('s1', 'agent-1')
    await vi.advanceTimersByTimeAsync(29_999)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(revokePlatformModelAccess).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await expect(outcome).resolves.toBe('timeout')
    expect(applyTitle).not.toHaveBeenCalled()
    expect(revokePlatformModelAccess).toHaveBeenCalledWith(expect.anything(), 'access-1')
  })

  it('票在预算之后才签回来:那张票签回来就结掉', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let resolveIssue: (value: unknown) => void = () => undefined
    issuePlatformModelAccess.mockReturnValueOnce(new Promise((resolve) => { resolveIssue = resolve }))
    const n = namer()
    n.sessionCreated({ id: 's1' })
    const outcome = n.agentProvisioned('s1', 'agent-1')
    await vi.advanceTimersByTimeAsync(30_000)
    await expect(outcome).resolves.toBe('timeout')
    resolveIssue(ticket({ accessSessionId: 'late' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(revokePlatformModelAccess).toHaveBeenCalledWith(expect.anything(), 'late')
  })
})
