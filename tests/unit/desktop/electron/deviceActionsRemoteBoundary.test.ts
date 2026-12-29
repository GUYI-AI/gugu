// The target device's own boundary for device actions arriving from another device: only perf.* runs, and a call_id
// reused from another side (or for another action) never returns or acknowledges a result that is not its own.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDeviceActionsRuntime } from '../../../../apps/desktop/electron/device-actions/runtime'
import { createClipboardFamily } from '../../../../apps/desktop/electron/device-actions/families/clipboard'
import { createPerfFamily } from '../../../../apps/desktop/electron/device-actions/families/perf'
import { DEVICE_ACTION_RESULT_ACK_RPC_TYPE, DEVICE_ACTION_RPC_TYPE } from '@gugu/core/shared/deviceActions'
import type { DeviceRpcHandlerContext } from '@gugu/core/cloud/deviceRpcResponder'
import { HostLocaleStore, installHostLocaleStore } from '../../../../apps/desktop/electron/host-locale-store'

installHostLocaleStore(new HostLocaleStore(() => ['zh-CN']))

let userData: string
let runtime: ReturnType<typeof createDeviceActionsRuntime>
const clipboardRead = vi.fn(() => 'secret-clipboard')
const snapshot = vi.fn(() => ({ cpu: 1 }))

beforeEach(() => {
  clipboardRead.mockClear(); snapshot.mockClear()
  userData = mkdtempSync(join(tmpdir(), 'gugu-remote-boundary-'))
  runtime = createDeviceActionsRuntime({
    userData, deviceId: async () => 'mac', platform: 'linux', serverMode: false, isPackaged: false, nativeDir: null,
    families: [createPerfFamily(), createClipboardFamily()],
    deps: { clipboardRead, perf: { snapshot, history: vi.fn(), capture: vi.fn() } } as unknown as Parameters<typeof createDeviceActionsRuntime>[0]['deps'],
    openSystemSettings: async () => undefined, log: { info: vi.fn(), warn: vi.fn() },
  })
})
afterEach(() => {
  runtime.dispose()
  rmSync(userData, { recursive: true, force: true })
})

const call = (action: unknown, callId: string, extra: Record<string, unknown> = {}) => ({ v: 1, call_id: callId, action, args: {}, timeout_ms: 30_000, deadline_at: new Date(Date.now() + 60_000).toISOString(), ...extra })
const remote = () => ({ request: { type: DEVICE_ACTION_RPC_TYPE, request_id: 'r', user_id: 'u', payload: null }, env: {}, publishEvent: vi.fn() }) as DeviceRpcHandlerContext & { publishEvent: ReturnType<typeof vi.fn> }

it('remote non-perf names and look-alikes never reach the provider', async () => {
  await runtime.connect('clipboard')
  await runtime.connect('perf')
  const handlers = runtime.rpcHandlers()
  for (const action of ['clipboard.read', ' clipboard.read', 'clipboard.read ', 'PERF.snapshot', ' perf.snapshot', 'perf', 'perf.', 'perf.clipboard.read', 'perf./../clipboard.read', ['perf.snapshot'], { toString: () => 'perf.snapshot' }, null]) {
    const ctx = remote()
    const reply = await handlers[DEVICE_ACTION_RPC_TYPE](call(action, `x-${JSON.stringify(action)}`), ctx)
    // Either refused by the runtime gate, or (perf.-prefixed but unknown) refused by the provider before running.
    const refused = reply.error?.code === 'device_scope_mismatch' || (reply.result as { ok?: boolean } | undefined)?.ok === false
    expect(refused, `${JSON.stringify(action)} → ${JSON.stringify(reply)}`).toBe(true)
  }
  await new Promise((r) => setTimeout(r, 50))
  expect(clipboardRead).not.toHaveBeenCalled()
})

it('remote result_ack runs nothing', async () => {
  await runtime.connect('clipboard')
  const ctx = remote()
  expect(await runtime.rpcHandlers()[DEVICE_ACTION_RESULT_ACK_RPC_TYPE]({ call_id: 'zz', action: 'clipboard.read', args: {} }, ctx)).toEqual({ result: { call_id: 'zz', acknowledged: false } })
  await new Promise((r) => setTimeout(r, 50))
  expect(clipboardRead).not.toHaveBeenCalled()
  expect(ctx.publishEvent).not.toHaveBeenCalled()
})

it('a remote perf request reusing a local call_id does not get that local call\'s finished result', async () => {
  await runtime.connect('clipboard')
  await runtime.connect('perf')
  runtime.setLocalEventSink(() => undefined)
  expect(await runtime.callLocal(DEVICE_ACTION_RPC_TYPE, call('clipboard.read', 'local-1'))).toMatchObject({ result: { state: 'accepted' } })
  await vi.waitFor(() => expect(clipboardRead).toHaveBeenCalledOnce())
  await new Promise((r) => setTimeout(r, 20))
  const reply = await runtime.rpcHandlers()[DEVICE_ACTION_RPC_TYPE](call('perf.snapshot', 'local-1'), remote())
  expect(JSON.stringify(reply)).not.toContain('secret-clipboard')
})

it('a remote result_ack for a local call_id does not stop that local result being re-sent', async () => {
  await runtime.connect('clipboard')
  runtime.setLocalEventSink(() => undefined)
  await runtime.callLocal(DEVICE_ACTION_RPC_TYPE, call('clipboard.read', 'local-2'))
  await vi.waitFor(() => expect(clipboardRead).toHaveBeenCalledOnce())
  await new Promise((r) => setTimeout(r, 20))
  expect(await runtime.rpcHandlers()[DEVICE_ACTION_RESULT_ACK_RPC_TYPE]({ call_id: 'local-2' }, remote())).toEqual({ result: { call_id: 'local-2', acknowledged: false } })
  expect(await runtime.callLocal(DEVICE_ACTION_RESULT_ACK_RPC_TYPE, { call_id: 'local-2' })).toEqual({ result: { call_id: 'local-2', acknowledged: true } })
})

it('a remote retry with the same call_id but another action is refused, not answered from the earlier call', async () => {
  await runtime.connect('perf')
  const handlers = runtime.rpcHandlers()
  expect(await handlers[DEVICE_ACTION_RPC_TYPE](call('perf.snapshot', 'r-1'), remote())).toMatchObject({ result: { state: 'accepted' } })
  await vi.waitFor(() => expect(snapshot).toHaveBeenCalledOnce())
  expect(await handlers[DEVICE_ACTION_RPC_TYPE](call('perf.history', 'r-1'), remote())).toMatchObject({ result: { ok: false, code: 'invalid_args' } })
  // The same call repeated still gets its own result back.
  await vi.waitFor(async () => expect(await handlers[DEVICE_ACTION_RPC_TYPE](call('perf.snapshot', 'r-1'), remote())).toMatchObject({ result: { ok: true, data: { cpu: 1 } } }))
})
