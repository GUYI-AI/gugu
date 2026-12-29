// #7199 第二步:设备动作的收发规矩。被调用方:收到 / 每 15 秒还在跑 / 结果 / 没收到「结果收到」重推 /
// 按 call_id 去重 / 授权三处各查一次;调用方:不在线不发、10 秒没收到重发一次、30 秒没进度当失联、拿到结果回「结果收到」。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDeviceActionHost, type DeviceActionHostText, type DeviceActionOutcome, type DeviceActionProvider } from '@gugu/core/cloud/deviceActionHost'
import { createDeviceActionCaller, type DeviceActionCaller, type DeviceActionCallerText, type DeviceActionTarget } from '@gugu/core/cloud/deviceActionCaller'
import { DeviceRpcTimeoutError } from '@gugu/core/cloud/deviceRpcRequester'
import { hostCatalog, hostText } from '../../../../apps/desktop/shared/host-localization'
import {
  DEVICE_ACTION_PROGRESS_EVENT,
  DEVICE_ACTION_RESULT_ACK_RPC_TYPE,
  DEVICE_ACTION_RESULT_EVENT,
  DEVICE_ACTION_RPC_TYPE,
  normalizeDeviceActionsCapability,
  normalizeDeviceActionsSummary,
  readDeviceActionResult,
  type DeviceActionsCapability,
} from '@gugu/core/shared/deviceActions'

const sayIn = (locale: 'zh-CN' | 'en-US') => (text: DeviceActionCallerText, values: Readonly<Record<string, string>> = {}) =>
  hostText(hostCatalog(locale).deviceActionCaller[text], values)
const say = sayIn('zh-CN')
const hostSayIn = (locale: 'zh-CN' | 'en-US') => (text: DeviceActionHostText, values: Readonly<Record<string, string>> = {}) =>
  hostText(hostCatalog(locale).deviceActionHost[text], values)
const hostSay = hostSayIn('zh-CN')

afterEach(() => {
  vi.useRealTimers()
})

function call(overrides: Record<string, unknown> = {}) {
  return {
    v: 1,
    call_id: 'c1',
    action: 'calendar.events.create',
    args: { title: '会' },
    timeout_ms: 30_000,
    deadline_at: new Date(Date.now() + 60_000).toISOString(),
    ...overrides,
  }
}

function provider(over: Partial<DeviceActionProvider> & { granted?: () => boolean } = {}): DeviceActionProvider & { runs: number } {
  const p = {
    runs: 0,
    manifest: () => [],
    permit: () => ((over.granted ?? (() => true))() ? { ok: true as const } : { ok: false as const, code: 'not_granted' as const, message: '没开' }),
    run: async (): Promise<DeviceActionOutcome> => {
      p.runs += 1
      return { ok: true, data: { created: true } }
    },
    ...over,
  }
  return p
}

describe('被调用方(DeviceActionHost)', () => {
  it('preserves optional task metadata across the wire while keeping older calls compatible', async () => {
    const callers: unknown[] = []
    const host = createDeviceActionHost({
      say: hostSay,
      provider: provider({ run: async (_action, _args, ctx) => { callers.push(ctx.caller); return { ok: true, data: null } } }),
      publishEvent: () => undefined,
    })
    try {
      await host.handleCall(call({ caller: { agent_user_id: 'a1', name: 'Agent A', task_title: 'Task one' } }))
      await host.handleCall(call({ call_id: 'c2', caller: { name: 'Agent B' } }))
      await host.handleCall(call({ call_id: 'c3', caller: { name: 'Agent C', task_title: 42 } }))
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(callers).toEqual([{ agent_user_id: 'a1', name: 'Agent A', task_title: 'Task one' }, { name: 'Agent B' }, { name: 'Agent C' }])
    } finally { host.dispose() }
  })

  it('exposes the remaining execution budget independently of the ACK deadline', async () => {
    vi.useFakeTimers()
    let remaining: (() => number) | undefined
    const host = createDeviceActionHost({
      say: hostSay,
      provider: provider({ run: async (_action, _args, ctx) => {
        remaining = ctx.remainingMs
        return new Promise<DeviceActionOutcome>(() => undefined)
      } }),
      publishEvent: () => undefined,
    })
    try {
      await host.handleCall(call({ timeout_ms: 60_000, deadline_at: new Date(Date.now() + 25_000).toISOString() }))
      expect(remaining?.()).toBe(60_000)
      await vi.advanceTimersByTimeAsync(26_000)
      expect(remaining?.()).toBe(34_000)
      await vi.advanceTimersByTimeAsync(34_000)
      expect(remaining?.()).toBe(0)
    } finally { host.dispose() }
  })

  it('收到 → 结果事件;同一个 call_id 再来回存着的结果,❌ 再做一次;结果收到后停止重推', async () => {
    vi.useFakeTimers()
    const events: Array<Record<string, unknown>> = []
    const record = vi.fn<NonNullable<DeviceActionProvider['record']>>()
    const p = provider({ record })
    const host = createDeviceActionHost({ say: hostSay, provider: p, publishEvent: (e) => { events.push(e as Record<string, unknown>) } })
    const reply = await host.handleCall(call())
    expect(reply.result).toMatchObject({ state: 'accepted', call_id: 'c1' })
    await vi.advanceTimersByTimeAsync(0)
    const results = () => events.filter((e) => e.type === DEVICE_ACTION_RESULT_EVENT)
    expect(results()).toHaveLength(1)
    expect(readDeviceActionResult(results()[0].result)).toMatchObject({ ok: true, call_id: 'c1', data: { created: true } })
    const startedAt = new Date(Date.now()).toISOString()
    const started = { callId: 'c1', action: call().action, startedAt }
    expect(record.mock.calls).toEqual([[started], [{ ...started, finishedAt: startedAt, ok: true }]])
    // 没收到「结果收到」:5 秒后重推。
    await vi.advanceTimersByTimeAsync(5_000)
    expect(results()).toHaveLength(2)
    // 重发的请求(调用方没收到「收到」):回那份结果,不再执行。
    const again = await host.handleCall(call())
    expect(readDeviceActionResult(again.result)).toMatchObject({ ok: true, call_id: 'c1' })
    expect(p.runs).toBe(1)
    host.handleResultAck({ call_id: 'c1' })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(results()).toHaveLength(2)
    host.dispose()
  })

  it('开始前就没授权:直接在应答里回 not_granted,❌ 执行', async () => {
    const p = provider({ granted: () => false })
    const host = createDeviceActionHost({ say: hostSay, provider: p, publishEvent: () => undefined })
    const reply = await host.handleCall(call())
    expect(readDeviceActionResult(reply.result)).toMatchObject({ ok: false, code: 'not_granted' })
    expect(p.runs).toBe(0)
  })

  it('执行中撤销授权:下一次报进度时拦下,回 revoked', async () => {
    vi.useFakeTimers()
    let granted = true
    const events: Array<Record<string, unknown>> = []
    const p = provider({
      granted: () => granted,
      run: () => new Promise<DeviceActionOutcome>(() => undefined),
    })
    const host = createDeviceActionHost({ say: hostSay, provider: p, publishEvent: (e) => { events.push(e as Record<string, unknown>) } })
    await host.handleCall(call({ timeout_ms: 120_000 }))
    await vi.advanceTimersByTimeAsync(15_000)
    expect(events.filter((e) => e.type === DEVICE_ACTION_PROGRESS_EVENT)).toHaveLength(1)
    granted = false
    await vi.advanceTimersByTimeAsync(15_000)
    const result = events.find((e) => e.type === DEVICE_ACTION_RESULT_EVENT)
    expect(readDeviceActionResult(result?.result)).toMatchObject({ ok: false, code: 'revoked' })
    host.dispose()
  })

  // The grants can be another process's (a desktop's window): that one not answering is not the person taking one back.
  it('执行中或交结果前查不到授权:回 no_answer,结果不交出,❌ 说成授权被撤销', async () => {
    vi.useFakeTimers()
    for (const run of [() => new Promise<DeviceActionOutcome>(() => undefined), async (): Promise<DeviceActionOutcome> => ({ ok: true, data: { secret: 1 } })]) {
      const events: Array<Record<string, unknown>> = []
      let asked = 0
      const p = { ...provider({ run }), permit: () => asked++ === 0 ? { ok: true as const } : { ok: false as const, code: 'no_answer' as const, message: 'the window did not answer' } }
      const host = createDeviceActionHost({ say: hostSay, provider: p, publishEvent: (e) => { events.push(e as Record<string, unknown>) } })
      await host.handleCall(call({ timeout_ms: 120_000 }))
      await vi.advanceTimersByTimeAsync(15_000)
      const result = readDeviceActionResult(events.find((e) => e.type === DEVICE_ACTION_RESULT_EVENT)?.result)
      expect(result).toMatchObject({ ok: false, code: 'no_answer', message: expect.stringContaining('the window did not answer') })
      expect(JSON.stringify(result)).not.toMatch(/secret|撤销/)
      host.dispose()
    }
  })

  it('交结果前授权已撤:结果不交出,回 revoked(如实说动作可能已经做了)', async () => {
    let granted = true
    const events: Array<Record<string, unknown>> = []
    const p = provider({
      granted: () => granted,
      run: async () => {
        granted = false
        return { ok: true, data: { secret: 1 } }
      },
    })
    const host = createDeviceActionHost({ say: hostSay, provider: p, publishEvent: (e) => { events.push(e as Record<string, unknown>) } })
    await host.handleCall(call())
    await new Promise((r) => setTimeout(r, 0))
    const result = readDeviceActionResult(events.find((e) => e.type === DEVICE_ACTION_RESULT_EVENT)?.result)
    expect(result).toMatchObject({ ok: false, code: 'revoked' })
    expect(JSON.stringify(result)).not.toContain('secret')
    host.dispose()
  })

  it('到点没做完:回 timeout', async () => {
    vi.useFakeTimers()
    const events: Array<Record<string, unknown>> = []
    const host = createDeviceActionHost({
      say: hostSay,
      provider: provider({ run: () => new Promise<DeviceActionOutcome>(() => undefined) }),
      publishEvent: (e) => { events.push(e as Record<string, unknown>) },
    })
    await host.handleCall(call({ timeout_ms: 5_000 }))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(readDeviceActionResult(events.find((e) => e.type === DEVICE_ACTION_RESULT_EVENT)?.result)).toMatchObject({ ok: false, code: 'timeout' })
    const result = readDeviceActionResult(events.find((e) => e.type === DEVICE_ACTION_RESULT_EVENT)?.result)
    expect(result?.ok === false && result.message).toMatch(/已请求取消.*可能部分执行.*结果未确认/)
    expect(result?.ok === false && result.message).not.toContain('已停止')
    host.dispose()
  })

  it('says why it refused or stopped in the language of the app', async () => {
    vi.useFakeTimers()
    const HAN = /\p{Script=Han}/u
    const messages: string[] = []
    const permits = { gone: { ok: false, code: 'not_granted', message: 'Calendar is off' }, unknown: { ok: false, code: 'no_answer', message: 'the window did not answer' } } as const
    const never = () => new Promise<DeviceActionOutcome>(() => undefined)
    const done = async (): Promise<DeviceActionOutcome> => ({ ok: true, data: null })
    for (const [run, later] of [[never, null], [never, permits.gone], [never, permits.unknown], [done, permits.gone], [done, permits.unknown]] as const) {
      const events: Array<Record<string, unknown>> = []
      let asked = 0
      const host = createDeviceActionHost({ say: hostSayIn('en-US'), provider: { ...provider({ run }), permit: () => (asked++ && later) || { ok: true } }, publishEvent: (e) => { events.push(e as Record<string, unknown>) } })
      await host.handleCall(call({ timeout_ms: 20_000 }))
      const taken = readDeviceActionResult((await host.handleCall(call({ action: 'other' }))).result)
      await vi.advanceTimersByTimeAsync(20_000)
      for (const result of [taken, readDeviceActionResult(events.find((e) => e.type === DEVICE_ACTION_RESULT_EVENT)?.result)]) messages.push(result?.ok === false ? result.message : '')
      host.dispose()
    }
    const host = createDeviceActionHost({ say: hostSayIn('en-US'), provider: provider(), publishEvent: () => undefined })
    for (const payload of [{}, call({ deadline_at: new Date(Date.now() - 1).toISOString() })]) {
      const result = readDeviceActionResult((await host.handleCall(payload)).result)
      messages.push(result?.ok === false ? result.message : '')
    }
    expect(new Set(messages).size).toBe(8)
    for (const message of messages) expect(message).not.toMatch(HAN)
    expect(messages).toContain('Not finished within 20 seconds. It was asked to stop, but part of it may be done, and the result is not confirmed. Check before trying again.')
    expect(messages.filter((message) => message.includes('Calendar is off'))).toHaveLength(2)
  })

  it('过了最晚开始时刻才收到:回 expired,❌ 执行;要确认的在应答里回 needs_confirmation', async () => {
    const p = provider({
      preflight: (_action, args) => (args.confirmed === true ? null : { ok: false, code: 'needs_confirmation', message: '要确认', confirm: { question: '建吗?' } }),
    })
    const host = createDeviceActionHost({ say: hostSay, provider: p, publishEvent: () => undefined })
    const late = await host.handleCall(call({ call_id: 'late', deadline_at: new Date(Date.now() - 1).toISOString() }))
    expect(readDeviceActionResult(late.result)).toMatchObject({ ok: false, code: 'expired' })
    const ask = await host.handleCall(call({ call_id: 'ask' }))
    expect(readDeviceActionResult(ask.result)).toMatchObject({ ok: false, code: 'needs_confirmation', confirm: { question: '建吗?' } })
    expect(p.runs).toBe(0)
  })

  it('开工前就回绝的(没授权 / 过期 / 要确认)也记进「最近调用」,带调用者与原因', async () => {
    const records: Array<Record<string, unknown>> = []
    let granted = false
    const p = provider({
      granted: () => granted,
      preflight: () => ({ ok: false, code: 'needs_confirmation', message: '要确认', confirm: { question: '建吗?' } }),
      record: (entry) => { records.push({ ...entry }) },
    })
    const host = createDeviceActionHost({ say: hostSay, provider: p, publishEvent: () => undefined })
    const caller = { agent_user_id: 'a1', name: '助理' }
    await host.handleCall(call({ call_id: 'denied', caller }))
    await host.handleCall(call({ call_id: 'late', caller, deadline_at: new Date(Date.now() - 1).toISOString() }))
    granted = true
    await host.handleCall(call({ call_id: 'ask', caller }))
    expect(records.map((r) => [r.callId, r.ok, r.code])).toEqual([
      ['denied', false, 'not_granted'],
      ['late', false, 'expired'],
      ['ask', false, 'needs_confirmation'],
    ])
    expect(records.every((r) => (r.caller as { name?: string })?.name === '助理' && typeof r.finishedAt === 'string')).toBe(true)
  })
})

const manifest: DeviceActionsCapability = {
  v: 1,
  timezone: 'Asia/Shanghai',
  actions: [{
    name: 'calendar.events.create', group: 'calendar', title: '建日程', description: '', risk: 'medium', confirm: 'on_conflict',
    input_schema: { type: 'object' }, available: true,
  }],
}

function target(over: Partial<DeviceActionTarget> = {}): DeviceActionTarget {
  return { this_machine: true, device_id: 'mac', label: 'MacBook', online: true, last_seen_at: new Date().toISOString(), actions: manifest, ...over }
}

describe('调用方(DeviceActionCaller)', () => {
  it('device_actions 三层:不带设备 = 按分组汇总;带设备 = 每个动作一行(无说明 / 参数);再带 group / name = 那几个全量', async () => {
    const big: DeviceActionsCapability = {
      ...manifest,
      actions: [
        ...manifest.actions,
        { name: 'calendar.events.list', group: 'calendar', title: '查日程', description: 'list events', risk: 'medium', confirm: 'never', input_schema: { type: 'object', properties: { start: {} } }, available: true },
        { name: 'mail.send', group: 'mail', title: '发邮件', description: 'send', risk: 'high', confirm: 'always', input_schema: { type: 'object' }, available: false, unavailable_reason: 'not_granted', unavailable_detail: '去连上邮件' },
      ],
    }
    const caller = createDeviceActionCaller({ say, listDevices: async () => [target({ actions: big }), target({ device_id: 'old', actions: undefined })], rpc: async () => ({ result: null }) })
    const all = await caller.describe()
    expect(all[0]).toMatchObject({ timezone: 'Asia/Shanghai', groups: [
      { group: 'calendar', available: true, actions: ['calendar.events.create', 'calendar.events.list'] },
      { group: 'mail', available: false, actions: ['mail.send'], unavailable_reason: 'not_granted', unavailable_detail: '去连上邮件' },
    ] })
    expect(all[0]).not.toHaveProperty('actions')
    expect(all[1]).toMatchObject({ device_id: 'old', groups: null })
    const one = await caller.describe('mac')
    expect(one[0].actions).toHaveLength(3)
    expect(one[0].actions![2]).toEqual({ name: 'mail.send', title: '发邮件', available: false, risk: 'high', confirm: 'always', unavailable_reason: 'not_granted', unavailable_detail: '去连上邮件' })
    expect(JSON.stringify(one)).not.toContain('input_schema')
    expect((await caller.describe('mac', { group: 'calendar' }))[0].actions!.map((a) => a.name)).toEqual(['calendar.events.create', 'calendar.events.list'])
    expect((await caller.describe('mac', { name: 'calendar.events.list' }))[0].actions).toEqual([big.actions[1]])
    await expect(caller.describe('mac', { name: 'nope' })).rejects.toThrow('没有动作 nope')
  })

  it('设备离线:当场说清是哪台,❌ 发出去', async () => {
    const rpc = vi.fn()
    const caller = createDeviceActionCaller({ say, listDevices: async () => [target({ online: false })], rpc })
    const result = await caller.call({ deviceId: 'mac', action: 'calendar.events.create' })
    expect(result).toMatchObject({ ok: false, code: 'device_offline' })
    expect(!result.ok && result.message).toContain('MacBook')
    expect(rpc).not.toHaveBeenCalled()
  })

  it('发出去之前先问人要缺的授权:被拒就在这里结束、❌ 发出去;放行才发', async () => {
    const rpc = vi.fn()
    const caller = createDeviceActionCaller({ say, listDevices: async () => [target()], rpc })
    const askGrant = vi.fn(async () => ({ code: 'not_granted' as const, message: 'The person declined "Calendar"' }))
    expect(await caller.call({ deviceId: 'mac', action: 'calendar.events.create', askGrant })).toMatchObject({ ok: false, code: 'not_granted', message: expect.stringContaining('declined') })
    expect(askGrant).toHaveBeenCalledOnce()
    expect(rpc).not.toHaveBeenCalled()
    await caller.call({ deviceId: 'mac', action: 'calendar.events.create', askGrant: async () => null, timeoutMs: 1_000 }).catch(() => undefined)
    expect(rpc).toHaveBeenCalled()
  })

  it('不在账号下 / 没登记这个动作 / 老版本不登记:各自一个码,都 ❌ 发出去', async () => {
    const rpc = vi.fn()
    const caller = createDeviceActionCaller({ say, listDevices: async () => [target(), target({ device_id: 'old', actions: undefined })], rpc })
    expect(await caller.call({ deviceId: 'nope', action: 'x' })).toMatchObject({ code: 'unknown_device' })
    expect(await caller.call({ deviceId: 'mac', action: 'shell.run' })).toMatchObject({ code: 'unknown_action' })
    expect(await caller.call({ deviceId: 'old', action: 'calendar.events.create' })).toMatchObject({ code: 'unsupported' })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('says why a call did not go through in the language of the computer that made it', async () => {
    const old = target({ device_id: 'old', actions: undefined })
    const devices = [target(), old, target({ device_id: 'off', online: false, last_seen_at: null }), target({ device_id: 'other', this_machine: false })]
    const rpc = async () => ({ error: { code: 'device_scope_mismatch', message: '设备能力只能由这台设备上的任务 Agent 使用。' } })
    const messages = async (locale: 'zh-CN' | 'en-US') => {
      const caller = createDeviceActionCaller({ say: sayIn(locale), listDevices: async () => devices, rpc })
      const said = [await caller.describe('nope').catch((error: Error) => error.message), await caller.describe('mac', { name: 'x' }).catch((error: Error) => error.message)]
      for (const [deviceId, action] of [['nope', 'x'], ['mac', 'shell.run'], ['old', 'x'], ['off', 'x'], ['other', 'x'], ['mac', 'calendar.events.create']] as const) {
        const result = await caller.call({ deviceId, action })
        said.push(result.ok ? 'ok' : result.message)
      }
      return said
    }
    const english = await messages('en-US')
    expect(english).toHaveLength(8)
    for (const message of english) expect(message).not.toMatch(/\p{Script=Han}|\{\w+\}/u)
    for (const message of await messages('zh-CN')) expect(message).toMatch(/\p{Script=Han}/u)
  })

  it('咕咕 server 不登记动作:如实说它不提供,❌ 说成版本太旧', async () => {
    const rpc = vi.fn()
    const server = { label: 'cloud-box', host_kind: 'server', actions: undefined }
    const caller = createDeviceActionCaller({ say, listDevices: async () => [target({ ...server, device_id: 'srv' }), target({ ...server, device_id: 'other-srv', this_machine: false })], rpc })
    // Called on the server itself, and from another device: neither says "too old" nor sends the agent to the server.
    for (const deviceId of ['srv', 'other-srv']) {
      const result = await caller.call({ deviceId, action: 'clipboard.read' })
      expect(result).toMatchObject({ ok: false, code: 'unsupported' })
      expect(!result.ok && result.message).toContain('不提供设备动作')
    }
    expect(rpc).not.toHaveBeenCalled()
  })

  it('读取清单失败:带着原因报出来,和「没有动作」「没登记」都不一样,调用 ❌ 发出去', async () => {
    const rpc = vi.fn()
    const failed = { v: 1, read_error: 'boom' }
    const caller = createDeviceActionCaller({ say, listDevices: async () => [target({ actions: failed })], rpc })
    expect((await caller.describe())[0]).toMatchObject({ groups: null, read_error: 'boom' })
    expect((await caller.describe('mac'))[0]).toMatchObject({ actions: null, read_error: 'boom' })
    expect((await caller.describe('mac', { group: 'calendar' }))[0]).toMatchObject({ actions: null, read_error: 'boom' })
    const result = await caller.call({ deviceId: 'mac', action: 'calendar.events.create' })
    expect(result).toMatchObject({ ok: false, code: 'execution_failed' })
    expect(!result.ok && result.message).toContain('boom')
    expect(rpc).not.toHaveBeenCalled()
    expect(normalizeDeviceActionsSummary(failed)).toEqual({ v: 1, actions: [], read_error: 'boom' })
    expect(normalizeDeviceActionsCapability(failed)).toEqual({ v: 1, actions: [], read_error: 'boom' })
  })

  it('收到 → 结果事件 → 回「结果收到」;第一次没收到就用同一个 call_id 重发', async () => {
    const sent: Array<{ type: string; payload: Record<string, unknown> }> = []
    let attempts = 0
    const caller: DeviceActionCaller = createDeviceActionCaller({ say,
      listDevices: async () => [target()],
      newCallId: () => 'c9',
      rpc: async (_device, type, payload) => {
        sent.push({ type, payload: payload as Record<string, unknown> })
        if (type === DEVICE_ACTION_RESULT_ACK_RPC_TYPE) return { result: {} }
        attempts += 1
        if (attempts === 1) throw new DeviceRpcTimeoutError('no reply')
        setTimeout(() => caller.onEvent('mac', { payload: { type: DEVICE_ACTION_RESULT_EVENT, call_id: 'c9', result: { v: 1, ok: true, call_id: 'c9', data: { uid: 'E1' } } } }), 10)
        return { result: { v: 1, call_id: 'c9', state: 'accepted' } }
      },
    })
    const result = await caller.call({ deviceId: 'mac', action: 'calendar.events.create', args: { title: '会' } })
    expect(result).toMatchObject({ ok: true, data: { uid: 'E1' } })
    const calls = sent.filter((s) => s.type === DEVICE_ACTION_RPC_TYPE)
    expect(calls).toHaveLength(2)
    expect(calls[0].payload.call_id).toBe('c9')
    expect(calls[1].payload.call_id).toBe('c9')
    await new Promise((r) => setTimeout(r, 0))
    expect(sent.some((s) => s.type === DEVICE_ACTION_RESULT_ACK_RPC_TYPE && s.payload.call_id === 'c9')).toBe(true)
  })

  it('两次都没收到:no_answer(可能是刚关掉 / 断网)', async () => {
    const caller = createDeviceActionCaller({ say,
      listDevices: async () => [target()],
      rpc: async () => { throw new DeviceRpcTimeoutError('no reply') },
    })
    expect(await caller.call({ deviceId: 'mac', action: 'calendar.events.create' })).toMatchObject({ ok: false, code: 'no_answer' })
  })

  it('收到之后 30 秒没有进度:no_answer;有进度就接着等', async () => {
    vi.useFakeTimers()
    const caller: DeviceActionCaller = createDeviceActionCaller({ say,
      listDevices: async () => [target()],
      newCallId: () => 'c7',
      rpc: async () => ({ result: { v: 1, call_id: 'c7', state: 'accepted' } }),
    })
    const pending = caller.call({ deviceId: 'mac', action: 'calendar.events.create', timeoutMs: 120_000 })
    await vi.advanceTimersByTimeAsync(20_000)
    caller.onEvent('mac', { type: DEVICE_ACTION_PROGRESS_EVENT, call_id: 'c7', state: 'running', progress_at: new Date().toISOString() })
    await vi.advanceTimersByTimeAsync(25_000)
    let settled = false
    void pending.then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await pending).toMatchObject({ ok: false, code: 'no_answer' })
  })

  it('别的调用(另一台设备 / 别人发的)的事件不串到这一次', async () => {
    const caller: DeviceActionCaller = createDeviceActionCaller({ say,
      listDevices: async () => [target()],
      newCallId: () => 'mine',
      rpc: async (_d, type) => {
        if (type !== DEVICE_ACTION_RPC_TYPE) return { result: {} }
        setTimeout(() => {
          caller.onEvent('mac', { type: DEVICE_ACTION_RESULT_EVENT, call_id: 'other', result: { v: 1, ok: false, call_id: 'other', code: 'timeout', message: 'x' } })
          caller.onEvent('phone', { type: DEVICE_ACTION_RESULT_EVENT, call_id: 'mine', result: { v: 1, ok: false, call_id: 'mine', code: 'timeout', message: 'x' } })
          caller.onEvent('mac', { type: DEVICE_ACTION_RESULT_EVENT, call_id: 'mine', result: { v: 1, ok: true, call_id: 'mine', data: 1 } })
        }, 5)
        return { result: { v: 1, call_id: 'mine', state: 'accepted' } }
      },
    })
    expect(await caller.call({ deviceId: 'mac', action: 'calendar.events.create' })).toMatchObject({ ok: true, data: 1 })
  })

  describe('another device of this account', () => {
    const withPerf: DeviceActionsCapability = {
      ...manifest,
      actions: [...manifest.actions, { name: 'perf.capture', group: 'perf', title: '录', description: '', risk: 'low', confirm: 'never', input_schema: { type: 'object' }, available: true }],
    }
    const devices = async () => [target({ device_id: 'here', actions: withPerf }), target({ device_id: 'air', label: 'Air', this_machine: false, actions: withPerf })]

    it('sends perf.* there and takes its result; asks no grant of this computer for it', async () => {
      const askGrant = vi.fn(async () => null)
      const caller: DeviceActionCaller = createDeviceActionCaller({ say,
        listDevices: devices,
        newCallId: () => 'p1',
        rpc: vi.fn(async (deviceId: string, type: string) => {
          if (type !== DEVICE_ACTION_RPC_TYPE) return { result: {} }
          setTimeout(() => caller.onEvent(deviceId, { type: DEVICE_ACTION_RESULT_EVENT, call_id: 'p1', result: { v: 1, ok: true, call_id: 'p1', data: { seconds: 5 } } }), 5)
          return { result: { v: 1, call_id: 'p1', state: 'accepted' } }
        }),
      })
      expect(await caller.call({ deviceId: 'air', action: 'perf.capture', askGrant })).toMatchObject({ ok: true, data: { seconds: 5 } })
      expect(askGrant).not.toHaveBeenCalled()
    })

    it('a device of another account is not in the list: unknown_device, nothing sent', async () => {
      const rpc = vi.fn()
      const caller = createDeviceActionCaller({ say, listDevices: devices, rpc })
      expect(await caller.call({ deviceId: 'someone-elses-mac', action: 'perf.capture' })).toMatchObject({ ok: false, code: 'unknown_device' })
      expect(rpc).not.toHaveBeenCalled()
    })

    it('any other action there stays device_scope_mismatch, nothing sent', async () => {
      const rpc = vi.fn()
      const askGrant = vi.fn(async () => null)
      const caller = createDeviceActionCaller({ say, listDevices: devices, rpc })
      expect(await caller.call({ deviceId: 'air', action: 'calendar.events.create', askGrant })).toMatchObject({ ok: false, code: 'device_scope_mismatch' })
      expect(rpc).not.toHaveBeenCalled()
      expect(askGrant).not.toHaveBeenCalled()
    })

    it('this computer is unchanged: any action goes out and its grant is asked here', async () => {
      const rpc = vi.fn(async (_deviceId: string, _type: string) => ({ result: { v: 1, ok: true, call_id: 'h', data: 1 } }))
      const askGrant = vi.fn(async () => null)
      const caller = createDeviceActionCaller({ say, listDevices: devices, rpc })
      for (const action of ['calendar.events.create', 'perf.capture']) {
        expect(await caller.call({ deviceId: 'here', action, askGrant })).toMatchObject({ ok: true })
      }
      expect(askGrant).toHaveBeenCalledTimes(2)
      expect(rpc.mock.calls.filter((c) => c[1] === DEVICE_ACTION_RPC_TYPE).map((c) => c[0])).toEqual(['here', 'here'])
    })
  })
})

describe('登记清单的解析', () => {
  it('shares summary normalization while preserving real documentation for full action callers', () => {
    const entry = {
      name: 'files.read', group: 'files', title: 'Read a file', description: 'Returns the requested file contents',
      input_schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      available: true, risk: 'low', confirm: 'never',
    }
    const raw = {
      v: 1, timezone: 'Asia/Shanghai', actions: [null, {}, entry],
      switched_off: [{ group: 'computer', detail: 'Enable the computer app' }],
    }
    const { description: _description, input_schema: _schema, ...summary } = entry
    expect(normalizeDeviceActionsSummary(raw)).toEqual({ ...raw, actions: [summary] })
    expect(normalizeDeviceActionsCapability(raw)).toEqual({ ...raw, actions: [entry] })
    expect(normalizeDeviceActionsSummary({ nope: true })).toBeNull()
  })

  it('没授权的也登记、带原因;时区原样;不像清单的回 null', () => {
    const parsed = normalizeDeviceActionsCapability({
      v: 1, updated_at: 't', timezone: 'Asia/Shanghai',
      actions: [{ name: 'fs.read', group: 'files', title: '读文件', risk: 'medium', confirm: 'never', input_schema: {}, available: false, unavailable_reason: 'not_granted', unavailable_detail: '去设置里打开' }],
    })
    expect(parsed?.timezone).toBe('Asia/Shanghai')
    expect(parsed?.actions[0]).toMatchObject({ available: false, unavailable_reason: 'not_granted', unavailable_detail: '去设置里打开' })
    expect(normalizeDeviceActionsCapability({ nope: true })).toBeNull()
  })
})
