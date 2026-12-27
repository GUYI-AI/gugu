// A request from another device of this account: perf.* runs and its result goes back on that asker's topic; every other
// action is refused by this device itself, whatever the caller checked before sending.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDeviceActionsRuntime } from '../../../../apps/desktop/electron/device-actions/runtime'
import { DEVICE_ACTIONS_CHANNELS } from '../../../../apps/desktop/shared/device-actions-ipc'
import { createClipboardFamily } from '../../../../apps/desktop/electron/device-actions/families/clipboard'
import { createPerfFamily } from '../../../../apps/desktop/electron/device-actions/families/perf'
import { DEVICE_ACTION_RESULT_ACK_RPC_TYPE, DEVICE_ACTION_RESULT_EVENT, DEVICE_ACTION_RPC_TYPE } from '@gugu/core/shared/deviceActions'
import type { DeviceRpcHandlerContext } from '@gugu/core/cloud/deviceRpcResponder'
import { HostLocaleStore, installHostLocaleStore } from '../../../../apps/desktop/electron/host-locale-store'

const locale = new HostLocaleStore(() => ['zh-CN'])
installHostLocaleStore(locale)

let userData: string
let runtime: ReturnType<typeof createDeviceActionsRuntime>
const clipboardRead = vi.fn(() => 'secret')
const capture = vi.fn(async (seconds: number) => ({ seconds, mainThreadBusyMs: 1, longTasks: 0, longTaskMs: 0, sessions: [] }))

beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'gugu-remote-perf-'))
  runtime = createDeviceActionsRuntime({
    userData, deviceId: async () => 'mac', platform: 'linux', serverMode: false, isPackaged: false, nativeDir: null,
    families: [createPerfFamily(), createClipboardFamily()],
    deps: { clipboardRead, perf: { snapshot: vi.fn(), history: vi.fn(), capture } } as unknown as Parameters<typeof createDeviceActionsRuntime>[0]['deps'],
    openSystemSettings: async () => undefined, log: { info: vi.fn(), warn: vi.fn() },
  })
})
afterEach(() => {
  locale.apply('zh-CN')
  runtime.dispose()
  rmSync(userData, { recursive: true, force: true })
})

const call = (action: string, callId: string) => ({ v: 1, call_id: callId, action, args: {}, timeout_ms: 30_000, deadline_at: new Date(Date.now() + 60_000).toISOString() })
const remote = (publishEvent = vi.fn()) => ({ request: { type: DEVICE_ACTION_RPC_TYPE, request_id: 'r', user_id: 'u', payload: null }, env: {}, publishEvent }) as DeviceRpcHandlerContext & { publishEvent: ReturnType<typeof vi.fn> }

it('runs a remote perf.capture and publishes its result on the asker topic, not the local sink', async () => {
  await runtime.connect('perf')
  const localSink = vi.fn()
  runtime.setLocalEventSink(localSink)
  const ctx = remote()
  const handlers = runtime.rpcHandlers()
  expect(await handlers[DEVICE_ACTION_RPC_TYPE](call('perf.capture', 'c1'), ctx)).toEqual({ result: { v: 1, call_id: 'c1', state: 'accepted' } })
  await vi.waitFor(() => expect(ctx.publishEvent).toHaveBeenCalledWith(expect.objectContaining({ type: DEVICE_ACTION_RESULT_EVENT, call_id: 'c1', result: expect.objectContaining({ ok: true, data: expect.objectContaining({ seconds: 10 }) }) })))
  expect(capture).toHaveBeenCalledWith(10)
  expect(localSink).not.toHaveBeenCalled()
  expect(await handlers[DEVICE_ACTION_RESULT_ACK_RPC_TYPE]({ call_id: 'c1' }, ctx)).toEqual({ result: { call_id: 'c1', acknowledged: true } })
})

it('refuses a remote non-perf action itself, even connected and sent by a caller that skipped its own check', async () => {
  await runtime.connect('clipboard')
  const ctx = remote()
  const reply = await runtime.rpcHandlers()[DEVICE_ACTION_RPC_TYPE](call('clipboard.read', 'c2'), ctx)
  expect(reply).toMatchObject({ error: { code: 'device_scope_mismatch' } })
  expect(clipboardRead).not.toHaveBeenCalled()
  expect(ctx.publishEvent).not.toHaveBeenCalled()
  // The same action from this computer still runs.
  expect(await runtime.callLocal(DEVICE_ACTION_RPC_TYPE, call('clipboard.read', 'c3'))).toMatchObject({ result: { state: 'accepted' } })
  await vi.waitFor(() => expect(clipboardRead).toHaveBeenCalledOnce())
})

it('answers a remote perf call not_granted, pointing to Device control, when this device has not connected perf', async () => {
  const reply = await runtime.rpcHandlers()[DEVICE_ACTION_RPC_TYPE](call('perf.snapshot', 'c4'), remote())
  // Says where to connect it on that device: Device control, the page with the Connect button.
  expect(reply).toMatchObject({ result: { ok: false, code: 'not_granted', message: expect.stringMatching(/On that computer, open Gugu → Settings → Device control → ".*" → Connect\./) } })
})

it('says why perf is not allowed in English only when the App is in English, on every path', async () => {
  locale.apply('en-US')
  const refused = async (callId: string) => JSON.stringify(await runtime.rpcHandlers()[DEVICE_ACTION_RPC_TYPE](call('perf.snapshot', callId), remote()))
  const notConnected = await refused('e1')
  expect(notConnected).toContain('not_granted')
  expect(notConnected).not.toMatch(/\p{Script=Han}/u)

  await runtime.connect('perf')
  const ipc = new Map<string, (event: unknown, group: string) => unknown>()
  runtime.registerIpc({ handle: (channel: string, handler: never) => ipc.set(channel, handler) } as never, () => [])
  let release = () => {}
  capture.mockImplementationOnce((seconds: number) => new Promise((done) => { release = () => done({ seconds, mainThreadBusyMs: 1, longTasks: 0, longTaskMs: 0, sessions: [] }) }))
  const ctx = remote()
  await runtime.rpcHandlers()[DEVICE_ACTION_RPC_TYPE]({ ...call('perf.capture', 'e2'), args: { seconds: 9 } }, ctx)
  await vi.waitFor(() => expect(capture).toHaveBeenLastCalledWith(9))
  ipc.get(DEVICE_ACTIONS_CHANNELS.disconnect)!(null, 'perf')
  release()
  await vi.waitFor(() => expect(ctx.publishEvent).toHaveBeenCalledWith(expect.objectContaining({ type: DEVICE_ACTION_RESULT_EVENT, result: expect.objectContaining({ code: 'revoked' }) })))
  const withheld = JSON.stringify(ctx.publishEvent.mock.calls)
  expect(withheld).toContain('the result is withheld')
  expect(withheld).not.toMatch(/\p{Script=Han}/u)
})
