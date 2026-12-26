/**
 * 设备动作的「调用方」(#7199 第二步):agent 的 device_call 从这里发。先查那台设备在不在,在才发「请执行」;
 * 10 秒没回「收到」用同一个 call_id 重发一次;执行中 30 秒收不到「还在跑」当失联;拿到结果回「结果收到」。
 * ❌ 设备不在线时排队、❌ 装作已经发出去 —— 当场说清是哪台、为什么。
 *
 * 不碰 node / electron:管道(设备 RPC 请求方)与设备清单由调用方给;设备推来的事件经 `onEvent` 交进来。
 */
import { serverNow } from '../shared/serverClock'
import {
  DEVICE_ACTION_ACK_TIMEOUT_MS,
  DEVICE_ACTION_PROGRESS_EVENT,
  DEVICE_ACTION_PROGRESS_INTERVAL_MS,
  DEVICE_ACTION_PROTOCOL_VERSION,
  DEVICE_ACTION_RESULT_ACK_RPC_TYPE,
  DEVICE_ACTION_RESULT_EVENT,
  DEVICE_ACTION_RPC_TYPE,
  clampDeviceActionTimeout,
  crossDeviceAction,
  isDeviceActionAccepted,
  normalizeDeviceActionsCapability,
  readDeviceActionResult,
  switchedOffGroupOf,
  type DeviceActionCallPayload,
  type DeviceActionErrorCode,
  type DeviceActionManifestEntry,
  type DeviceActionResult,
} from '../shared/deviceActions'
import type { DeviceRpcResponse } from './deviceRpcProtocol'
import { unwrapPayload } from './payload'
import { deviceMachines } from '../shared/deviceMachines'

/** 调用方看到的一台设备(gugu_devices 那一行里用得上的几格)。 */
export interface DeviceActionTarget {
  device_id: string
  machine_id?: string | null
  label: string
  platform?: string | null
  online: boolean
  last_seen_at: string | null
  /** `capabilities.host_kind`:咕咕 server 不登记动作,没有清单是设计如此,❌ 说成版本太旧。 */
  host_kind?: unknown
  /** `capabilities.actions`(原样,这里再解析)。 */
  actions?: unknown
  /** 是不是发起调用的这台机器自己。 */
  this_machine?: boolean
}

/** What the caller says when a call does not go through. The host words them, in its language. */
export type DeviceActionCallerText =
  | 'timeUnknown' | 'justNow' | 'minutesAgo' | 'hoursAgo' | 'daysAgo'
  | 'serverHasNone' | 'otherDevice' | 'offline' | 'listUnreadable' | 'notSupported' | 'actionUnknown' | 'noActions'
  | 'callUnknown' | 'deviceError' | 'replyUnreadable' | 'noSuchDevice' | 'noSuchAction' | 'noSuchGroup'
  | 'noAnswer' | 'cancelled' | 'timedOut' | 'lost'

interface DeviceActionCallerDeps {
  say(text: DeviceActionCallerText, values?: Readonly<Record<string, string>>): string
  listDevices(): Promise<DeviceActionTarget[]>
  rpc(deviceId: string, type: string, payload: unknown, options: { timeoutMs: number; signal?: AbortSignal }): Promise<DeviceRpcResponse<unknown>>
  newCallId?: () => string
  now?: () => number
}

interface DeviceActionCallInput {
  deviceId: string
  action: string
  args?: Record<string, unknown>
  timeoutMs?: number
  caller?: DeviceActionCallPayload['caller']
  signal?: AbortSignal
  /**
   * Before the call goes out: ask the person for what this device has not granted yet (the desktop asks in the calling
   * agent's session). Null = send it; otherwise the call ends here with that result.
   */
  askGrant?(): Promise<{ code: DeviceActionErrorCode; message: string } | null>
}

export interface DeviceActionCaller {
  call(input: DeviceActionCallInput): Promise<DeviceActionResult>
  /** 设备频道上收到的、不是应答的广播;是本模块的(进度 / 结果)就吃掉并回 true。 */
  onEvent(deviceId: string, payload: unknown): boolean
  /**
   * 按上下文预算逐层列出设备动作。省略 deviceId 时按设备分组汇总，指定设备时列动作摘要，
   * 再指定 group 或 name 时列出调用所需的说明和参数 schema。
   */
  describe(deviceId?: string, filter?: { group?: string; name?: string }): Promise<DeviceActionDeviceView[]>
}

interface DeviceActionDeviceView {
  device_id: string
  label: string
  platform: string | null
  online: boolean
  last_seen_at: string | null
  this_machine: boolean
  /** 这台设备的时区(IANA):「明天下午 3 点」按它算。 */
  timezone: string | null
  /** null = 这台设备上的咕咕没登记动作,或读取失败(见 read_error)。不带 device 时是分组汇总,见 describe。 */
  groups?: DeviceActionGroupBrief[] | null
  actions?: Array<DeviceActionManifestEntry | DeviceActionBrief> | null
  /** 那台设备读自己的动作清单失败:动作未知,❌ 当成没有动作。 */
  read_error?: string
}

type DeviceActionBrief = Pick<DeviceActionManifestEntry, 'name' | 'title' | 'available' | 'risk' | 'confirm' | 'unavailable_reason' | 'unavailable_detail'>

interface DeviceActionGroupBrief {
  group: string
  /** 这一组里有能用的动作。 */
  available: boolean
  /** 名下全部动作名(能不能用以 available 为准)。 */
  actions: string[]
  /** 整组都不能用时:为什么、去哪打开(取自组里第一个不可用动作)。 */
  unavailable_reason?: DeviceActionManifestEntry['unavailable_reason']
  unavailable_detail?: string
}

type Waiter = {
  deviceId: string
  onProgress(): void
  onResult(result: DeviceActionResult): void
}

function lastSeen(iso: string | null, now: number, say: DeviceActionCallerDeps['say']): string {
  if (!iso) return say('timeUnknown')
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000))
  if (minutes < 1) return say('justNow')
  if (minutes < 60) return say('minutesAgo', { count: String(minutes) })
  const hours = Math.round(minutes / 60)
  return hours < 48 ? say('hoursAgo', { count: String(hours) }) : say('daysAgo', { count: String(Math.round(hours / 24)) })
}

export function createDeviceActionCaller(deps: DeviceActionCallerDeps): DeviceActionCaller {
  const { say } = deps
  const now = deps.now ?? (() => Date.now())
  const newCallId = deps.newCallId ?? (() => globalThis.crypto.randomUUID())
  const waiters = new Map<string, Waiter>()

  const fail = (callId: string, code: DeviceActionErrorCode, message: string): DeviceActionResult =>
    ({ v: DEVICE_ACTION_PROTOCOL_VERSION, ok: false, call_id: callId, code, message })

  function unavailableAction(device: DeviceActionTarget, callId: string, input: DeviceActionCallInput): DeviceActionResult | null {
    // Before the scope check: "create an agent on that server" would only lead here again.
    if (device.host_kind === 'server' && !normalizeDeviceActionsCapability(device.actions)) {
      return fail(callId, 'unsupported', say('serverHasNone', { device: device.label }))
    }
    // this_machine is computed by the host's device directory, not by model input.
    if (device.this_machine !== true && !crossDeviceAction(input.action)) {
      return fail(callId, 'device_scope_mismatch', say('otherDevice', { id: device.device_id }))
    }
    if (!device.online) {
      return fail(callId, 'device_offline', say('offline', { device: device.label, seen: lastSeen(device.last_seen_at, now(), say) }))
    }
    const manifest = normalizeDeviceActionsCapability(device.actions)
    if (manifest?.read_error) {
      return fail(callId, 'execution_failed', say('listUnreadable', { device: device.label, detail: manifest.read_error }))
    }
    if (!manifest) {
      return fail(callId, 'unsupported', say('notSupported', { device: device.label }))
    }
    if (!manifest.actions.some((a) => a.name === input.action)) {
      // Its group is there but its App is off (#7317): say so, not "no such action".
      const off = switchedOffGroupOf(manifest, input.action)
      if (off) return fail(callId, 'not_granted', `${device.label}: ${off.detail}`)
      return fail(callId, 'unknown_action', say('actionUnknown', { device: device.label, action: input.action, actions: manifest.actions.map((a) => a.name).join(', ') || say('noActions') }))
    }
    return null
  }

  function immediateActionResult(device: DeviceActionTarget, callId: string, reply: DeviceRpcResponse<unknown>): DeviceActionResult | null {
    const { error, result } = reply
    if (error?.code === 'unknown_method') return fail(callId, 'unsupported', say('callUnknown', { device: device.label }))
    if (error?.code === 'device_scope_mismatch') return fail(callId, error.code, say('otherDevice', { id: device.device_id }))
    if (error) return fail(callId, 'execution_failed', say('deviceError', { device: device.label, detail: error.message }))
    if (isDeviceActionAccepted(result)) return null
    const final = readDeviceActionResult(result)
    return final ? { ...final, call_id: final.call_id || callId } : fail(callId, 'execution_failed', say('replyUnreadable', { device: device.label }))
  }

  const view = (device: DeviceActionTarget, depth: 'groups' | 'actions' | 'full', filter: { group?: string; name?: string } = {}): DeviceActionDeviceView => {
    const manifest = normalizeDeviceActionsCapability(device.actions)
    const brief = (a: DeviceActionManifestEntry): DeviceActionBrief => ({
      name: a.name,
      title: a.title,
      available: a.available,
      risk: a.risk,
      confirm: a.confirm,
      ...(a.unavailable_reason ? { unavailable_reason: a.unavailable_reason } : {}),
      ...(a.unavailable_detail ? { unavailable_detail: a.unavailable_detail } : {}),
    })
    const base = {
      device_id: device.device_id,
      label: device.label,
      platform: device.platform ?? null,
      online: device.online,
      last_seen_at: device.last_seen_at,
      this_machine: device.this_machine === true,
      timezone: manifest?.timezone ?? null,
    }
    if (!manifest || manifest.read_error) {
      return { ...base, ...(depth === 'groups' ? { groups: null } : { actions: null }), ...(manifest?.read_error ? { read_error: manifest.read_error } : {}) }
    }
    if (depth === 'groups') {
      const groups = new Map<string, DeviceActionManifestEntry[]>()
      for (const a of manifest.actions) groups.set(a.group, [...(groups.get(a.group) ?? []), a])
      return {
        ...base,
        groups: [...groups.entries()].map(([group, list]) => {
          const available = list.some((a) => a.available)
          const blocked = available ? undefined : list.find((a) => a.unavailable_reason)
          return {
            group,
            available,
            actions: list.map((a) => a.name),
            ...(blocked?.unavailable_reason ? { unavailable_reason: blocked.unavailable_reason } : {}),
            ...(blocked?.unavailable_detail ? { unavailable_detail: blocked.unavailable_detail } : {}),
          }
        }),
      }
    }
    if (depth === 'actions') return { ...base, actions: manifest.actions.map(brief) }
    const picked = manifest.actions.filter((a) => (!filter.name || a.name === filter.name) && (!filter.group || a.group === filter.group))
    return { ...base, actions: picked }
  }

  return {
    async describe(deviceId, filter = {}) {
      const devices = await deps.listDevices()
      if (!deviceId) return deviceMachines(devices.map(device => ({
        ...device, is_online: device.online, is_current_device: device.this_machine,
      }))).map(machine => view(machine.device, 'groups'))
      const device = devices.find((d) => d.device_id === deviceId)
      if (!device) throw new Error(say('noSuchDevice', { id: deviceId }))
      if (!filter.group && !filter.name) return [view(device, 'actions')]
      const full = view(device, 'full', filter)
      if (full.actions && full.actions.length === 0) {
        const manifest = normalizeDeviceActionsCapability(device.actions)
        const off = manifest && switchedOffGroupOf(manifest, filter.name ?? `${filter.group}.`)
        if (off) throw new Error(`${device.label}: ${off.detail}`)
        throw new Error(filter.name ? say('noSuchAction', { device: device.label, action: filter.name }) : say('noSuchGroup', { device: device.label, group: filter.group ?? '' }))
      }
      return [full]
    },

    onEvent(deviceId, payload) {
      const inner = unwrapPayload(payload)
      const type = typeof inner.type === 'string' ? inner.type : ''
      if (type !== DEVICE_ACTION_PROGRESS_EVENT && type !== DEVICE_ACTION_RESULT_EVENT) return false
      const callId = typeof inner.call_id === 'string' ? inner.call_id : ''
      const waiter = waiters.get(callId)
      // 别人(同账号的另一台桌面 / 手机)发的调用的事件也会出现在这条频道上:只认自己在等的。
      if (!waiter || waiter.deviceId !== deviceId) return true
      if (type === DEVICE_ACTION_PROGRESS_EVENT) {
        waiter.onProgress()
        return true
      }
      const result = readDeviceActionResult(inner.result)
      if (result) waiter.onResult({ ...result, call_id: result.call_id || callId })
      return true
    },

    async call(input) {
      const callId = newCallId()
      const devices = await deps.listDevices()
      const device = devices.find((d) => d.device_id === input.deviceId)
      if (!device) return fail(callId, 'unknown_device', say('noSuchDevice', { id: input.deviceId }))
      const deviceId = device.device_id
      const unavailable = unavailableAction(device, callId, input)
      if (unavailable) return unavailable
      // Only this computer's grants can be asked for here; another device answers not_granted for itself.
      const refused = input.askGrant && device.this_machine === true ? await input.askGrant() : null
      if (refused) return fail(callId, refused.code, refused.message)
      const timeoutMs = clampDeviceActionTimeout(input.timeoutMs)
      const startedAt = now()
      const payload: DeviceActionCallPayload = {
        v: DEVICE_ACTION_PROTOCOL_VERSION,
        call_id: callId,
        action: input.action,
        args: input.args ?? {},
        timeout_ms: timeoutMs,
        // 最晚开始时刻:两次「收到」等待之内还没开始的,设备就不该再做(掉线后才收到的旧请求)。
        // On the server's clock: the device that reads it may run a different local clock (`@@@server-clock`).
        deadline_at: new Date(serverNow() + 2 * DEVICE_ACTION_ACK_TIMEOUT_MS + 5_000).toISOString(),
        ...(input.caller ? { caller: input.caller } : {}),
      }

      // 先挂上等结果的位置:结果可能比「收到」的应答先到(快动作 + 广播乱序)。
      let lastSign = now()
      const pending: { early?: DeviceActionResult; settle?: (result: DeviceActionResult) => void } = {}
      waiters.set(callId, {
        deviceId,
        onProgress: () => { lastSign = now() },
        onResult: (result) => {
          if (pending.settle) pending.settle(result)
          else pending.early = result
        },
      })
      try {
        // ② 请执行 → ③ 收到(10 秒;没回就同一个 call_id 再发一次)。
        let reply: DeviceRpcResponse<unknown> | null = null
        let lastError: unknown = null
        for (let attempt = 0; attempt < 2 && !reply; attempt += 1) {
          try {
            reply = await deps.rpc(deviceId, DEVICE_ACTION_RPC_TYPE, payload, { timeoutMs: DEVICE_ACTION_ACK_TIMEOUT_MS, signal: input.signal })
          } catch (error) {
            // 超时与管道断了都再发一次(同一个 call_id,设备按它去重);结果已经先到了就不必。
            lastError = error
            if (pending.early) break
          }
        }
        if (pending.early) return ackAndReturn(pending.early)
        if (!reply) {
          return fail(callId, 'no_answer', say('noAnswer', { device: device.label, seconds: String(Math.round((2 * DEVICE_ACTION_ACK_TIMEOUT_MS) / 1000)), detail: lastError instanceof Error ? lastError.message : String(lastError) }))
        }
        const final = immediateActionResult(device, callId, reply)
        if (final) return final
        lastSign = now()
        // ④ 还在跑 → ⑤ 结果。
        return await new Promise<DeviceActionResult>((resolve) => {
          const finish = (result: DeviceActionResult) => {
            clearInterval(watch)
            input.signal?.removeEventListener('abort', onAbort)
            pending.settle = undefined
            resolve(result)
          }
          const onAbort = () => finish(fail(callId, 'execution_failed', say('cancelled')))
          input.signal?.addEventListener('abort', onAbort, { once: true })
          pending.settle = (result) => finish(ackAndReturn(result))
          if (pending.early) {
            finish(ackAndReturn(pending.early))
            return
          }
          const watch = setInterval(() => {
            const t = now()
            if (t - startedAt > timeoutMs + 5_000) {
              finish(fail(callId, 'timeout', say('timedOut', { device: device.label, seconds: String(Math.round(timeoutMs / 1000)) })))
            } else if (t - lastSign > 2 * DEVICE_ACTION_PROGRESS_INTERVAL_MS) {
              finish(fail(callId, 'no_answer', say('lost', { device: device.label, seconds: String(Math.round((t - lastSign) / 1000)) })))
            }
          }, 1_000)
          ;(watch as { unref?: () => void }).unref?.()
        })
      } finally {
        waiters.delete(callId)
      }

      function ackAndReturn(result: DeviceActionResult): DeviceActionResult {
        // ⑥ 结果收到:尽力而为,设备没收到就会再推几次,❌ 为它拖住这次调用。
        void deps.rpc(deviceId, DEVICE_ACTION_RESULT_ACK_RPC_TYPE, { call_id: callId }, { timeoutMs: DEVICE_ACTION_ACK_TIMEOUT_MS }).catch(() => undefined)
        return result
      }
    },
  }
}
