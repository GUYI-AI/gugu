import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEVICE_ACTION_RESULT_ACK_RPC_TYPE, DEVICE_ACTION_RESULT_EVENT, DEVICE_ACTION_RPC_TYPE } from '@gugu/core/shared/deviceActions'
import { createDeviceActionsRuntime, type DeviceActionsRuntime } from '../../../../apps/desktop/electron/device-actions/runtime'
import { answerWindowRelay, takeWindowActionEvent, takeWindowCapability, windowDeviceActions, windowDeviceRpc } from '../../../../apps/desktop/electron/device-actions/window-relay'
import { WINDOW_ACCOUNT_NOT_SHOWN } from '../../../../apps/desktop/electron/foundation/server/attach-protocol'

// The account process's end and the window's end, with window.call between them as a direct function.
const link = vi.hoisted(() => ({ callWindow: vi.fn() }))
vi.mock('../../../../apps/desktop/electron/server/window-calls', () => link)

const ACCOUNT = 'account-a'
let root: string
let desktop: DeviceActionsRuntime
let account: DeviceActionsRuntime
const vault = vi.fn(async (_payload: unknown, ctx: { request: { user_id: string } }) => ({ result: { for: ctx.request.user_id } }))

const runtime = (userData: string, serverMode: boolean) => createDeviceActionsRuntime({
  userData, serverMode, deviceId: async () => 'device-1', nativeDir: null, isPackaged: false, platform: 'linux',
  openSystemSettings: async () => {}, log: { info: () => {}, warn: () => {} },
  deps: { clipboardRead: () => 'from the window', clipboardWrite: () => {}, notify: async () => ({ shown: true }), openExternal: async () => {}, trashItem: async () => {} },
  families: [{
    groups: [{ id: 'clipboard', platforms: ['linux'] }, { id: 'perf', platforms: ['linux'] }],
    actions: ['clipboard', 'perf'].map((group) => ({
      name: `${group}.read`, group, title: group, titleEn: group, description: group, risk: 'low' as const, confirm: 'never' as const,
      input_schema: { type: 'object' }, run: async (_args: unknown, ctx) => ({ ok: true as const, data: await ctx.deps.clipboardRead() }),
    })),
  }],
})

const call = (action: string) => ({ v: 1, call_id: `call-${action}-${Math.random()}`, action, args: {}, deadline_at: new Date(Date.now() + 60_000).toISOString(), timeout_ms: 30_000 })

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'relay-'))
  vi.stubEnv('GUGU_SERVER_ACCOUNT', ACCOUNT)
  desktop = runtime(path.join(root, 'window'), false)
  account = windowDeviceActions(runtime(path.join(root, 'account'), true))
  link.callWindow.mockReset().mockImplementation((method, params) => answerWindowRelay(method, structuredClone(params), {
    account: ACCOUNT, runtime: desktop, handlers: { ...desktop.rpcHandlers(), 'password.agent': vault },
    publishEvent: (payload) => takeWindowActionEvent(structuredClone(payload)),
  }))
  await desktop.connect('clipboard')
  await desktop.connect('perf')
})
afterEach(() => { desktop.dispose(); account.dispose(); vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }) })

const fromAnotherDevice = (publishEvent: (payload: unknown) => void, user = ACCOUNT) =>
  ({ request: { user_id: user }, env: {}, publishEvent }) as never

describe('the account process handing device actions to the window', () => {
  it('advertises what the window told it, not what it has itself', () => {
    expect(account.capability()).toBeNull()
    const changed = vi.fn()
    account.onCapabilityChanged(changed)
    takeWindowCapability(desktop.capability())
    expect(account.capability()?.actions.filter((a) => a.available).map((a) => a.name)).toEqual(['clipboard.read', 'perf.read'])
    expect(changed).toHaveBeenCalledOnce()
  })

  it('tells the window\'s listener only when what it can do moved', async () => {
    const changed = vi.fn()
    desktop.onCapabilityChanged(changed)
    const events = vi.fn()
    desktop.setLocalEventSink(events)
    await desktop.callLocal(DEVICE_ACTION_RPC_TYPE, call('clipboard.read'))
    await vi.waitFor(() => expect(events).toHaveBeenCalled())
    expect(changed).not.toHaveBeenCalled()
    await desktop.connect('perf')
    expect(changed).not.toHaveBeenCalled()
  })

  it('runs an own agent\'s call in the window and brings the result back to this process', async () => {
    const events: unknown[] = []
    account.setLocalEventSink((payload) => events.push(payload))
    const request = call('clipboard.read')
    expect(await account.callLocal(DEVICE_ACTION_RPC_TYPE, request)).toMatchObject({ result: { state: 'accepted' } })
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ type: DEVICE_ACTION_RESULT_EVENT, result: expect.objectContaining({ ok: true, data: 'from the window' }) })))
    expect(await account.callLocal(DEVICE_ACTION_RESULT_ACK_RPC_TYPE, { call_id: request.call_id })).toEqual({ result: { call_id: request.call_id, acknowledged: true } })
  })

  it('answers another device through the channel it asked on, under the window\'s cross-device rule', async () => {
    const asker: unknown[] = [], local = vi.fn()
    account.setLocalEventSink(local)
    const handlers = account.rpcHandlers()
    expect(await handlers[DEVICE_ACTION_RPC_TYPE]!(call('clipboard.read'), fromAnotherDevice((p) => asker.push(p))))
      .toMatchObject({ error: { code: 'device_scope_mismatch' } })
    const request = call('perf.read')
    await handlers[DEVICE_ACTION_RPC_TYPE]!(request, fromAnotherDevice((p) => asker.push(p)))
    await vi.waitFor(() => expect(asker).toContainEqual(expect.objectContaining({ type: DEVICE_ACTION_RESULT_EVENT, call_id: request.call_id })))
    expect(await handlers[DEVICE_ACTION_RESULT_ACK_RPC_TYPE]!({ call_id: request.call_id }, fromAnotherDevice(() => {})))
      .toEqual({ result: { call_id: request.call_id, acknowledged: true } })
    expect(local).not.toHaveBeenCalled()
  })

  it('hands on only its own account\'s requests, under that account', async () => {
    const handlers = windowDeviceRpc(['password.agent'])
    expect(await handlers['password.agent']!({ op: 'list' }, fromAnotherDevice(() => {}, 'account-b'))).toMatchObject({ error: { code: 'forbidden' } })
    expect(link.callWindow).not.toHaveBeenCalled()
    expect(await handlers['password.agent']!({ op: 'list' }, fromAnotherDevice(() => {}))).toEqual({ result: { for: ACCOUNT } })
  })

  it('asks the window to connect a group, and says why when the window cannot be asked', async () => {
    await desktop.connect('clipboard')
    expect(await account.ungrantedGroup('clipboard.read')).toBeNull()
    expect(await account.connect('clipboard')).toEqual({ ok: true })
    link.callWindow.mockRejectedValue(Object.assign(new Error('not shown'), { code: WINDOW_ACCOUNT_NOT_SHOWN }))
    expect(await account.ungrantedGroup('clipboard.read')).toBeNull()
    expect(await account.connect('clipboard')).toMatchObject({ ok: false, message: expect.stringContaining('不在前台') })
    expect(await account.callLocal(DEVICE_ACTION_RPC_TYPE, call('clipboard.read'))).toMatchObject({ error: { code: WINDOW_ACCOUNT_NOT_SHOWN } })
  })
})
