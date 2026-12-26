/**
 * #7199 第二步在主进程里的那一份:授权(本机)、各动作族、被调用方的收发(DeviceActionHost)、设置页的 IPC。
 * 一个进程只有一份 —— 设备 RPC 频道断了重订(处理器按频道重建)也还是同一份,在跑的调用、待重推的结果不丢。
 */
import os from 'node:os'
import path from 'node:path'
import type { IpcMain } from 'electron'
import { enUSDeviceActionGroups, zhCNDeviceActionGroups } from '../../shared/locale-subtables'
import { hostText } from '../../shared/host-localization'
import { hostCopy, hostLocaleStore } from '../foundation/host-locale-store'
import {
  DEVICE_ACTION_RESULT_ACK_RPC_TYPE,
  DEVICE_ACTION_RPC_TYPE,
  crossDeviceAction,
  deviceScopeError,
  type DeviceActionsCapability,
  type DeviceActionsReadFailure,
} from '@gugu/core/shared/deviceActions'
import { createDeviceActionHost, type DeviceActionHost } from '@gugu/core/cloud/deviceActionHost'
import type { DeviceRpcHandlers } from '@gugu/core/cloud/deviceRpcResponder'
import type { DeviceRpcResponse } from '@gugu/core/cloud/deviceRpcProtocol'
import {
  DEVICE_ACTIONS_CHANNELS,
  type DeviceActionsConnectResult,
  type DeviceActionsState,
} from '../../shared/device-actions-ipc'
import type { ActionFamily, FamilyDeps, Outcome } from './catalog'
import { createWindowActions, createWindowActionsAnswer, type ComputerActions, type UngrantedGroup } from './window-actions'
import { createAllFamilies } from './families'
import { createDeviceActionGrantsStore, defaultDeviceActionGrantsFile } from './grants-store'
import { execFileAsync, runJxa } from './mac-scripts'
import { createMacHelperClient, type MacHelperClient } from './native/mac-helper-client'
import { createDeviceActionsProvider } from './provider'

type Log = { info(fields: Record<string, unknown>, msg: string): void; warn(fields: Record<string, unknown>, msg: string): void }

/** 主进程注入的、只有 Electron 才有的能力。 */
type ElectronDeviceDeps = Pick<FamilyDeps, 'clipboardRead' | 'clipboardWrite' | 'clipboardReadImage' | 'notify' | 'openExternal' | 'trashItem' | 'shrinkImage' | 'perf'>

export interface DeviceActionsRuntime {
  capability(): DeviceActionsCapability | DeviceActionsReadFailure | null
  /** 挂进这台设备的设备 RPC 处理器(主账号那条频道)。 */
  rpcHandlers(): DeviceRpcHandlers
  /** 本机自己调本机(agent 跑在这台电脑上):不经频道(频道 self:false,自己发的收不到),直接交给同一个 host。 */
  callLocal(type: string, payload: unknown): Promise<DeviceRpcResponse<unknown>>
  /** 本机自调时,host 推的事件也交给这里(调用方的 onEvent)。 */
  setLocalEventSink(sink: ((payload: unknown) => void) | null): void
  /**
   * 咕咕自己读一次(#7199 会议提醒读日历):照样过授权(那一组没连上 / 系统权限没给 = 不读,回原因),
   * 不经命令频道、不进「最近调用」(那是给人看 agent 动过什么的)。只给只读的动作用。
   */
  readLocal(action: string, args: Record<string, unknown>): Promise<Outcome>
  /** The group this action still needs connected, and its names, when connecting it is all that is missing (provider.ungrantedGroup). */
  ungrantedGroup(action: string): Promise<UngrantedGroup | null> | UngrantedGroup | null
  /** Connect a group — the settings page's 「连接」 and an agent's approved ask alike (macOS permission included). */
  connect(group: string): Promise<DeviceActionsConnectResult>
  /** 原生助手(只 Mac;没编进来时 null):资源监视器借它读进程 footprint,❌ 另起一个。 */
  macHelper(): MacHelperClient | null
  /** What this computer can do for an agent changed (a grant, a system permission): its device row is to say so. */
  onCapabilityChanged(listener: () => void): () => void
  dispose(): void
}

/** The runtime of the process that is on the screen: the grants are kept and changed here, and its account processes ask it. */
export interface WindowDeviceActionsRuntime extends DeviceActionsRuntime {
  registerIpc(ipcMain: IpcMain, getWindows: () => Array<{ isDestroyed(): boolean; webContents: { send(channel: string): void } }>): void
  accounts: Omit<ReturnType<typeof createWindowActionsAnswer>, 'changed' | 'stopOthers'> & {
    /** The window shows `account` now (null: none): what another one's Agents had running stops, and what they called is not this one's to see. */
    shown(account: string | null): void
  }
}

/**
 * 拦下调用时告诉调用方的分组名 = 设置页上的那个名字。英文界面只给英文名;中文界面中英都给,因为整句是英文。
 * 名字只此一份(settings 文案表),❌ 主进程另写一份。
 */
function groupTitles(id: string): Record<'zh-CN' | 'en-US', string> {
  const key = id.replace('.', '_')
  const zh = (zhCNDeviceActionGroups as Record<string, string>)[key]
  const en = (enUSDeviceActionGroups as Record<string, string>)[key]
  return { 'zh-CN': zh ?? id, 'en-US': en ?? id }
}
function groupTitle(id: string): string {
  const titles = groupTitles(id)
  if (hostLocaleStore().current() === 'en-US' || titles['zh-CN'] === id) return titles['en-US']
  return `${titles['zh-CN']} / ${titles['en-US']}`
}

export { nativeComponentsDir } from '../foundation/mac-native'

/** The calls agents make, over whatever does them: this process, or the window of an account process. */
function deviceActionCalls(actions: ComputerActions, input: { deviceId(): Promise<string>; log: Log }): Omit<DeviceActionsRuntime, 'macHelper' | 'onCapabilityChanged'> {
  let localSink: ((payload: unknown) => void) | null = null
  const host: DeviceActionHost = createDeviceActionHost({
    say: (text, values = {}) => hostText(hostCopy().deviceActionHost[text], values),
    provider: actions.provider,
    publishEvent: (payload) => localSink?.(payload),
    log: input.log,
  })
  return {
    capability: actions.capability,
    ungrantedGroup: actions.ungrantedGroup,
    connect: (group) => actions.connect(group),
    rpcHandlers: () => ({
      // Another device of this account may run crossDeviceAction ones (decided here, whatever the caller checked);
      // every other remote request never reaches the provider, confirmation or action-result cache.
      [DEVICE_ACTION_RPC_TYPE]: async (payload, ctx) => {
        const action = (payload as { action?: unknown } | null)?.action
        if (typeof action === 'string' && crossDeviceAction(action)) return host.handleCall(payload, { publishEvent: ctx.publishEvent })
        return { error: deviceScopeError(hostText(hostCopy().deviceActionCaller.otherDevice, { id: await input.deviceId() })) }
      },
      // Only stops re-sending a finished result of a call that also came from another device.
      [DEVICE_ACTION_RESULT_ACK_RPC_TYPE]: async (payload) => host.handleResultAck(payload, true),
    }),
    async callLocal(type, payload) {
      if (type === DEVICE_ACTION_RPC_TYPE) return host.handleCall(payload)
      if (type === DEVICE_ACTION_RESULT_ACK_RPC_TYPE) return host.handleResultAck(payload)
      return { error: { code: 'unknown_method', message: `unknown device RPC type: ${type}` } }
    },
    setLocalEventSink(sink) {
      localSink = sink
    },
    async readLocal(action, args) {
      const permit = await actions.provider.permit(action)
      if (!permit.ok) return permit
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 30_000)
      try {
        return await actions.provider.run(action, args, { callId: `gugu-local-${Date.now()}`, signal: controller.signal, note: () => undefined })
      } finally {
        clearTimeout(timer)
      }
    },
    dispose: () => host.dispose(),
  }
}

function macHelperOf(input: { nativeDir: string | null; isPackaged: boolean; log: Log }, platform: NodeJS.Platform) {
  let helper: MacHelperClient | null = null
  const missingMessage = () => input.isPackaged
    ? hostCopy().deviceActions.componentsMissing
    : '开发环境还没编原生组件:在仓库根运行 node scripts/build/build-mac-native.mjs'
  const get = () => (helper ??= createMacHelperClient({
    binary: input.nativeDir ? path.join(input.nativeDir, 'gugu-mac-helper') : null, missingMessage, log: input.log,
  }))
  return {
    get,
    available: () => platform === 'darwin' && get().available().ok ? get() : null,
    dispose: () => helper?.dispose(),
  }
}

/** An account process of the desktop: the computer is the window's (window-actions.ts). */
export function createAccountDeviceActionsRuntime(input: {
  deviceId(): Promise<string>
  call: Parameters<typeof createWindowActions>[0]['call']
  onAttached: Parameters<typeof createWindowActions>[0]['onAttached']
  nativeDir: string | null
  isPackaged: boolean
  log: Log
  /** 测试注入。 */
  answerMs?: number
}): DeviceActionsRuntime {
  const actions = createWindowActions(input)
  const calls = deviceActionCalls(actions, input)
  const helper = macHelperOf(input, process.platform)
  return {
    ...calls,
    macHelper: helper.available,
    onCapabilityChanged: actions.onChanged,
    dispose() {
      actions.dispose()
      calls.dispose()
      helper.dispose()
    },
  }
}

export function createDeviceActionsRuntime(input: {
  userData: string
  deviceId(): Promise<string>
  deps: ElectronDeviceDeps
  /** 原生组件目录(见 nativeComponentsDir);没有时为 null。 */
  nativeDir: string | null
  isPackaged: boolean
  /** 咕咕 server(无界面,云电脑):不登记任何动作 —— 它不是谁的电脑,没有人能在它上面点「连接」。 */
  serverMode: boolean
  openSystemSettings(url: string): Promise<void>
  log: Log
  /** 测试注入。 */
  families?: ActionFamily[]
  platform?: NodeJS.Platform
}): WindowDeviceActionsRuntime {
  const store = createDeviceActionGrantsStore(defaultDeviceActionGrantsFile(input.userData))
  const platform = input.platform ?? process.platform
  const helper = macHelperOf(input, platform)
  const deps: FamilyDeps = {
    ...input.deps,
    platform,
    nativeDir: input.nativeDir,
    now: () => new Date(),
    homedir: () => os.homedir(),
    jxa: runJxa,
    exec: execFileAsync,
    macHelper: helper.get,
  }
  const families = input.serverMode ? [] : (input.families ?? createAllFamilies())
  const capabilityListeners = new Set<() => void>()
  const capabilityChanged = () => { for (const listener of capabilityListeners) listener() }
  const actions = createDeviceActionsProvider({ store, families, deps, groupTitle, onBlockedChanged: capabilityChanged })
  store.onChange((kind) => { if (kind === 'grants') capabilityChanged() })

  // 各分组的 App 图标(日历、提醒事项……)由原生助手一次画好(NSWorkspace → PNG)。
  // ❌ Electron 的 app.getFileIcon(size: 'large'):Electron 44 + macOS 26 上取 .app 的大图标会让整个咕咕 SIGTRAP 闪退(2026-10-15 实测)。
  // 拿不到(没有原生组件、不是 Mac)就用通用图标;每个路径只取一次。
  const icons = new Map<string, string | undefined>()
  const loadIcons = async () => {
    if (deps.platform !== 'darwin' || !input.nativeDir) return
    const wanted = [...new Set(actions.groups().flatMap((g) => (g.iconApp && !icons.has(g.iconApp) ? [g.iconApp] : [])))]
    if (wanted.length === 0) return
    for (const appPath of wanted) icons.set(appPath, undefined)
    try {
      const out = (await deps.macHelper().call('icons.files', { paths: wanted, size: 96 }, { timeoutMs: 10_000 })) as { icons?: Array<{ path: string; mimeType: string; data: string }> }
      for (const icon of out.icons ?? []) icons.set(icon.path, `data:${icon.mimeType};base64,${icon.data}`)
    } catch (error) {
      input.log.warn({ err: String(error) }, 'device actions: app icons unavailable, using generic icons')
    }
  }

  const titleOf = (name: string) => {
    for (const group of actions.groups()) {
      const hit = actions.actionsOf(group.id).find((a) => a.name === name)
      if (hit) return { title: hit.title, titleEn: hit.titleEn }
    }
    return { title: name, titleEn: name }
  }

  const state = async (): Promise<DeviceActionsState> => {
    await loadIcons()
    const grants = store.read()
    const denied = new Set(grants.deniedActions)
    const view = (g: ReturnType<typeof actions.groups>[number]) => ({
      id: g.id,
      ...(g.section ? { section: g.section } : {}),
      connected: grants.groups[g.id] === true,
      ...(grants.connectedAt[g.id] ? { connectedAt: grants.connectedAt[g.id] } : {}),
      blocked: actions.blocked(g.id),
      ...(g.settingsUrl ? { settingsUrl: g.settingsUrl } : {}),
      ...(g.iconApp && icons.get(g.iconApp) ? { icon: icons.get(g.iconApp) } : {}),
      actions: actions.actionsOf(g.id).map((a) => ({
        name: a.name,
        title: a.title,
        titleEn: a.titleEn,
        risk: a.risk,
        confirm: a.confirm,
        enabled: !denied.has(a.name),
        ...(actions.unsupportedReason(a.name) ? { unsupported: actions.unsupportedReason(a.name)! } : {}),
      })),
    })
    return {
      supported: actions.groups().length > 0,
      platform: deps.platform,
      denyAll: grants.denyAll,
      groups: actions.groups().map(view),
      recent: store.recent().map((r) => ({
        callId: r.callId,
        action: r.action,
        ...titleOf(r.action),
        ...(r.caller?.name ? { callerName: r.caller.name } : {}),
        startedAt: r.startedAt,
        ...(r.finishedAt ? { finishedAt: r.finishedAt } : {}),
        ...(r.ok !== undefined ? { ok: r.ok } : {}),
        ...(r.code ? { code: r.code } : {}),
        ...(r.message ? { message: r.message } : {}),
      })),
    }
  }

  const connect = async (group: string, stopped?: AbortSignal): Promise<DeviceActionsConnectResult> => {
    const result = await actions.connect(group, stopped)
    input.log.info({ group, ok: result.ok, ...(result.ok ? {} : { code: result.code }) }, 'device action group connect')
    // spec system-permissions: macOS no longer asks → go straight to 咕咕's page in System Settings, ❌ leave a button
    // for the person to find it. (Where it can still ask, its own box is already up; this page is behind it.)
    if (!result.ok && result.code === 'os_permission' && result.settingsUrl && !stopped?.aborted) {
      const opened = await input.openSystemSettings(result.settingsUrl).then(() => true, (error: unknown) => {
        input.log.warn({ group, err: String(error) }, 'device action group connect: could not open System Settings')
        return false
      })
      return opened ? { ...result, message: hostText(hostCopy().deviceActions.openedSettings, { message: result.message }), openedSettings: true as const } : result
    }
    return result
  }

  const here: ComputerActions = {
    provider: actions.provider,
    capability: () => actions.capability(),
    ungrantedGroup(action) {
      const group = actions.ungrantedGroup(action)
      return group ? { group, groupTitle: groupTitles(group) } : null
    },
    connect,
  }
  const calls = deviceActionCalls(here, input)
  const { changed, stopOthers, ...answering } = createWindowActionsAnswer(here)
  capabilityListeners.add(changed)
  let shownAccount: string | null = null
  const accounts = {
    ...answering,
    shown(account: string | null) {
      if (account === shownAccount) return
      shownAccount = account
      stopOthers(account)
      store.forgetRecent()
    },
  }
  return {
    ...calls,
    accounts,
    macHelper: helper.available,
    registerIpc(ipcMain, getWindows) {
      ipcMain.handle(DEVICE_ACTIONS_CHANNELS.state, () => state())
      // 先碰一下系统能力，第一次连接会弹系统授权框。
      ipcMain.handle('device-actions:connect', async (_event, group: unknown): Promise<DeviceActionsConnectResult> =>
        typeof group === 'string' ? connect(group) : { ok: false, code: 'unknown_group', message: 'group must be a string' })
      ipcMain.handle(DEVICE_ACTIONS_CHANNELS.disconnect, (_event, group: unknown) => {
        if (typeof group !== 'string') return false
        actions.disconnect(group)
        input.log.info({ group }, 'device action group disconnected')
        return true
      })
      ipcMain.handle(DEVICE_ACTIONS_CHANNELS.setActionEnabled, (_event, raw: unknown) => {
        const { action, enabled } = (raw ?? {}) as { action?: unknown; enabled?: unknown }
        if (typeof action !== 'string' || typeof enabled !== 'boolean') return false
        store.setActionEnabled(action, enabled)
        input.log.info({ action, enabled }, 'device action toggled')
        return true
      })
      ipcMain.handle(DEVICE_ACTIONS_CHANNELS.setDenyAll, (_event, on: unknown) => {
        if (typeof on !== 'boolean') return false
        store.setDenyAll(on)
        input.log.info({ denyAll: on }, 'device actions deny-all')
        return true
      })
      ipcMain.handle(DEVICE_ACTIONS_CHANNELS.resetOverrides, () => {
        store.resetActionOverrides()
        return true
      })
      // 打开 x-apple.systempreferences: 或 ms-settings: 对应的系统设置面板。
      ipcMain.handle('device-actions:open-system-settings', async (_event, url: unknown) => {
        if (typeof url !== 'string' || !/^(x-apple\.systempreferences:|ms-settings:)/.test(url)) return false
        await input.openSystemSettings(url)
        return true
      })
      const changed = () => {
        for (const win of getWindows()) {
          if (!win.isDestroyed()) win.webContents.send(DEVICE_ACTIONS_CHANNELS.changed)
        }
      }
      store.onChange(changed)
    },
    onCapabilityChanged(listener) {
      capabilityListeners.add(listener)
      return () => capabilityListeners.delete(listener)
    },
    dispose() {
      calls.dispose()
      helper.dispose()
    },
  }
}
