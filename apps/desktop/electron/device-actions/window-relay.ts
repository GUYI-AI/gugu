/**
 * @@@window-relay — with accounts in their own processes the account's process is this computer's device on the network,
 * and the window keeps what only the desktop has: what the person connected for device actions, the Electron and macOS
 * APIs that run them, and the password vault. The account process keeps no copy of any of it: a device RPC of those kinds
 * is handed to the window as it came (window.call, server/window-calls.ts), and what the window publishes while it works
 * comes back on the control channel (account-ready.ts WindowNotice).
 */
import {
  DEVICE_ACTION_RESULT_ACK_RPC_TYPE,
  DEVICE_ACTION_RPC_TYPE,
  type DeviceActionsCapability,
} from '@gugu/core/shared/deviceActions'
import type { DeviceRpcResponse } from '@gugu/core/cloud/deviceRpcProtocol'
import type { DeviceRpcHandlers, PublishDeviceRpcEvent } from '@gugu/core/cloud/deviceRpcResponder'
import { WINDOW_ACCOUNT_NOT_SHOWN } from '../foundation/server/attach-protocol'
import { callWindow } from '../server/window-calls'
import type { DeviceActionsRuntime } from './runtime'

/** Calls whose results the window may still send: a finished one is sent again until it is acknowledged. */
const ASKERS = 256

// The account process's end.
let capability: DeviceActionsCapability | null = null
const capabilityListeners = new Set<() => void>()
const askers = new Map<string, PublishDeviceRpcEvent>()
let localSink: ((payload: unknown) => void) | null = null

function failure(error: unknown): { code: string; message: string } {
  const code = (error as { code?: unknown } | null)?.code
  if (code === WINDOW_ACCOUNT_NOT_SHOWN) return { code, message: '该账号不在前台：请先在这台电脑的咕咕里切换到这个账号。' }
  return { code: typeof code === 'string' ? code : 'window_failed', message: error instanceof Error ? error.message : String(error) }
}

async function hand(type: string, payload: unknown, local = false): Promise<DeviceRpcResponse<unknown>> {
  try {
    return await callWindow('deviceRpc', { type, payload, local }) as DeviceRpcResponse<unknown>
  } catch (error) {
    return { error: failure(error) }
  }
}

const callIdOf = (payload: unknown): string | null => {
  const id = (payload as { call_id?: unknown } | null)?.call_id
  return typeof id === 'string' ? id : null
}

/** This account process's handlers for device RPC `types` the window answers: only the account's own requests are handed on. */
export function windowDeviceRpc(types: readonly string[]): DeviceRpcHandlers {
  return Object.fromEntries(types.map((type) => [type, async (payload: unknown, { request, publishEvent }) => {
    if (request.user_id !== process.env.GUGU_SERVER_ACCOUNT) return { error: { code: 'forbidden', message: 'Not a request of this account' } }
    const callId = type === DEVICE_ACTION_RPC_TYPE ? callIdOf(payload) : null
    if (callId) {
      askers.set(callId, publishEvent)
      if (askers.size > ASKERS) askers.delete(askers.keys().next().value!)
    }
    return hand(type, payload)
  }] satisfies [string, DeviceRpcHandlers[string]]))
}

/** The account process's device actions: `local` (which runs no action) with everything a caller reads or does asked of the window. */
export function windowDeviceActions(local: DeviceActionsRuntime): DeviceActionsRuntime {
  return {
    ...local,
    capability: () => capability,
    onCapabilityChanged(listener) {
      capabilityListeners.add(listener)
      return () => capabilityListeners.delete(listener)
    },
    rpcHandlers: () => windowDeviceRpc([DEVICE_ACTION_RPC_TYPE, DEVICE_ACTION_RESULT_ACK_RPC_TYPE]),
    callLocal: (type, payload) => hand(type, payload, true),
    setLocalEventSink(sink) {
      localSink = sink
    },
    // No window, or one showing another account: nothing to ask the person about; the call itself says why.
    ungrantedGroup: async (action) => await callWindow('deviceGrant', { action }).catch(() => null) as Awaited<ReturnType<DeviceActionsRuntime['ungrantedGroup']>>,
    connect: async (group) => {
      try {
        return await callWindow('deviceGrant', { group }) as Awaited<ReturnType<DeviceActionsRuntime['connect']>>
      } catch (error) {
        return { ok: false, ...failure(error), code: 'execution_failed' }
      }
    },
  }
}

export function takeWindowCapability(next: DeviceActionsCapability | null): void {
  capability = next
  for (const listener of capabilityListeners) listener()
}

/** A progress or result the window published for a call handed to it: to who asked, or to this process's own caller. */
export function takeWindowActionEvent(payload: unknown): void {
  const callId = callIdOf(payload)
  const sink = (callId && askers.get(callId)) || localSink
  if (sink) void sink(payload)
}

/** The window's end: what its account's process handed over, run by the window's own handlers. */
export async function answerWindowRelay(method: 'deviceRpc' | 'deviceGrant', params: unknown, window: {
  account: string
  runtime: DeviceActionsRuntime
  handlers: DeviceRpcHandlers
  publishEvent: PublishDeviceRpcEvent
}): Promise<unknown> {
  if (method === 'deviceGrant') {
    const { action, group } = params as { action?: string; group?: string }
    return group === undefined ? window.runtime.ungrantedGroup(action!) : window.runtime.connect(group)
  }
  const { type, payload, local } = params as { type: string; payload: unknown; local?: boolean }
  // An agent of the account calling its own computer: every action, as callLocal says, its events back the same way.
  if (local) return window.runtime.callLocal(type, payload, window.publishEvent)
  const handler = Object.hasOwn(window.handlers, type) ? window.handlers[type] : undefined
  if (!handler) return { error: { code: 'unknown_method', message: `unknown device RPC type: ${type}` } }
  return handler(payload, { request: { user_id: window.account } as Parameters<typeof handler>[1]['request'], env: process.env, publishEvent: window.publishEvent })
}
