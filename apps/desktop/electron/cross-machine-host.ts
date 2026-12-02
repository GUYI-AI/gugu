// The cross-machine requester and sessions, and the agent device-action caller built on them, split out of main.ts.
// Each is built on its first use and kept. main.ts keeps crossMachine and deviceActionCaller as function declarations
// that build the deps and call these each time, so the first call builds the object at the same moment as before and
// every later call returns that same object.
import { app } from 'electron'
import { listDevices, type DeviceTableClient, type RuntimeAuth, type RuntimeAuthProvider } from '@gugu/core'
import { createDeviceActionCaller, type DeviceActionCaller } from '@gugu/core/cloud/deviceActionCaller'
import { isCloudComputerNotOpen, wakeCloudComputerUntilOnline, type CloudComputerClient } from '@gugu/core/cloud/cloudComputer'
import { createDeviceRpcRequester } from '@gugu/core/cloud/deviceRpcRequester'
import { listAccountProjects, type AccountProjectsRpcClient } from '@gugu/core/cloud/deviceProjects'
import { createLogger } from './lib/logger'
import { makeIdentityClient, supabase } from './supabase'
import { openCloudDeviceRpcPipe, openSshDeviceRpcPipe } from './device-rpc-requester'
import { createCrossMachineSessions, CrossMachineError, type CrossMachineSessions } from './cross-machine-sessions'
import { appInstallFrom } from './device-action-results'
import { readSessionpageOpenTarget } from './sessionpage/sessionpage-agent-mapping'
import type { LocalSessionPeer } from './sessionpage/emdash-agent-registry'
import type { DeviceActionsRuntime } from './device-actions/runtime'
import type { registerSshLinkIpc } from './server/ssh-link-ipc'
import type { findSshMachine, SshMachineStore } from './server/ssh-machines'
import type { TunnelMachines } from './server/tunnel-machines'

type EmdashBridgeModule = typeof import('./sessionpage/emdash-main-bridge')
type DeviceRpcRequester = ReturnType<typeof createDeviceRpcRequester>

/** Direct-link routing follows the account's mappings even when the link is temporarily down. */
export async function linkReachesDevice(deviceId: string, deps: {
  requireAuth: () => Promise<RuntimeAuth>
  sshMachineStore: () => SshMachineStore | null
  tunnelMachines: () => TunnelMachines | null
  findSshMachine: typeof findSshMachine
}): Promise<boolean> {
  const store = deps.sshMachineStore()
  return !!(store && deps.findSshMachine(store.list(), deviceId, (await deps.requireAuth()).userId))
    || !!deps.tunnelMachines()?.linkMachine(deviceId)
}

/** What deviceActionCaller reads from main.ts. */
export interface DeviceActionCallerDeps {
  /** main.ts `function crossMachine`: the cross-machine sessions below, built on first use. */
  crossMachine: () => CrossMachineSessions
  desktopAuthProvider: () => RuntimeAuthProvider
  localDeviceId: () => Promise<string | null>
  deviceActionsRuntime: () => DeviceActionsRuntime
  /** main.ts `let crossMachineRequester`, set by crossMachine(): read on each remote call, not when the caller is built. */
  crossMachineRequester: () => DeviceRpcRequester | null
}

/** What crossMachine reads from and writes to main.ts. */
export interface CrossMachineDeps {
  requireAuth: () => Promise<RuntimeAuth>
  /** main.ts `let sshLinks`: read each time a pipe opens, at the same two points as before. */
  sshLinks: () => ReturnType<typeof registerSshLinkIpc> | null
  linkReaches: (deviceId: string) => Promise<boolean>
  /** main.ts `let emdashBridge`: read on each device event. */
  emdashBridge: () => EmdashBridgeModule | null
  /** main.ts `let crossMachineRequester`, which the rest of main.ts reads. */
  setCrossMachineRequester: (requester: DeviceRpcRequester) => void
  localDeviceId: () => Promise<string | null>
  loadEmdashBridge: () => EmdashBridgeModule | null
  cloudComputerClient: () => Promise<CloudComputerClient | null>
}

// Only this file reads or writes these two; they were main.ts lets until this split.
let crossMachineSessions: CrossMachineSessions | null = null
let deviceActionCallerInstance: DeviceActionCaller | null = null

/**
 * Agent native actions stay on this computer; other devices are discovery-only.
 * Local calls go directly to this host. Receiver-side rejection also protects against remote RPC bypasses.
 */
export function sharedDeviceActionCaller(deps: DeviceActionCallerDeps): DeviceActionCaller {
  if (deviceActionCallerInstance) return deviceActionCallerInstance
  const { crossMachine, desktopAuthProvider, localDeviceId, deviceActionsRuntime, crossMachineRequester } = deps
  const machines = crossMachine()
  const caller = createDeviceActionCaller({
    listDevices: async () => {
      const auth = await desktopAuthProvider().getAuth()
      if (!auth?.accessToken || !auth.userId) throw new Error('this machine is not signed in to 咕咕')
      const thisId = await localDeviceId()
      // Native discovery needs every endpoint's full action manifest; the UI device list carries summaries only.
      // Physical machine grouping is shared with the UI by createDeviceActionCaller.
      const { data, error } = await makeIdentityClient(auth.accessToken)
        .from('gugu_devices')
        .select('device_id, machine_id, label, platform, status, last_seen_at, capabilities')
        .eq('user_id', auth.userId)
      if (error) throw new Error(`list devices failed: ${error.message}`)
      return ((data ?? []) as Array<{ device_id: string; machine_id: string | null; label: string | null; platform: string | null; status: string; last_seen_at: string | null; capabilities: Record<string, unknown> | null }>)
        .map((d) => ({
          device_id: d.device_id,
          machine_id: d.machine_id,
          label: d.label ?? d.device_id,
          platform: d.platform,
          online: d.status === 'online',
          last_seen_at: d.last_seen_at,
          host_kind: d.capabilities?.host_kind,
          actions: d.capabilities?.actions,
          this_machine: d.device_id === thisId,
        }))
    },
    rpc: async (deviceId, type, payload, options) => {
      if (await machines.isThisDevice(deviceId)) return deviceActionsRuntime().callLocal(type, payload)
      const requester = crossMachineRequester()
      if (!requester) throw new Error('device RPC requester is not ready')
      return requester.call(deviceId, type, payload, options)
    },
  })
  deviceActionsRuntime().setLocalEventSink((payload) => {
    void localDeviceId().then((id) => { if (id) caller.onEvent(id, payload) }, () => undefined)
  })
  return (deviceActionCallerInstance = caller)
}

/** 跨机器的发起方,第一次用到时才装。通道与渲染层同一条规矩:这台桌面用 SSH 装上的机器走 SSH,其余走咕咕云。 */
export function sharedCrossMachineSessions(deps: CrossMachineDeps): CrossMachineSessions {
  if (crossMachineSessions) return crossMachineSessions
  const {
    requireAuth, sshLinks, linkReaches, emdashBridge, setCrossMachineRequester, localDeviceId, loadEmdashBridge,
    cloudComputerClient,
  } = deps
  const requester = createDeviceRpcRequester({
    userId: async () => (await requireAuth()).userId,
    openPipe: async (deviceId, handlers) => (sshLinks() && await linkReaches(deviceId)
      ? openSshDeviceRpcPipe(sshLinks()!, deviceId, handlers)
      : openCloudDeviceRpcPipe({ supabase, deviceId, userId: async () => (await requireAuth()).userId, ...handlers })),
    // #7199 第二步:设备推回来的「还在跑」与结果。「收到」之后管道本来就留着(只有超时且没有在途请求才拆),
    // 拆了也无妨:重发同一个 call_id 会重开管道,设备每 5 秒重推结果。
    onEvent: (deviceId, payload) => {
      // #1607 node 5: a picture of an App projection this computer watches there.
      if (emdashBridge()?.projectionRemoteEvent(deviceId, payload)) return
      deviceActionCallerInstance?.onEvent(deviceId, payload)
    },
  })
  setCrossMachineRequester(requester)
  app.on('will-quit', () => requester.closeAll())
  return (crossMachineSessions = createCrossMachineSessions({
    thisDeviceId: async () => {
      const id = await localDeviceId()
      if (!id) throw new Error('this machine is not registered as a 咕咕 device yet')
      return id
    },
    listDevices: async () => {
      const auth = await requireAuth()
      return listDevices(makeIdentityClient(auth.accessToken) as unknown as DeviceTableClient, auth.userId, { includePhones: true })
    },
    lookupAgents: async ({ userIds, numbers }) => {
      const auth = await requireAuth()
      const query = (column: 'id' | 'gugu_number', values: Array<string | number>) => makeIdentityClient(auth.accessToken)
        .from('users').select('id, device_id, gugu_number')
        .is('removed_at', null).eq('type', 'agent').eq('owner_user_id', auth.userId).in(column, values)
      const results = await Promise.all([userIds.length ? query('id', userIds) : null, numbers.length ? query('gugu_number', numbers) : null])
      return results.flatMap((result) => {
        if (result?.error) throw new Error(`agent identity lookup failed: ${result.error.message}`)
        return ((result?.data ?? []) as Array<{ id: string; device_id: string | null; gugu_number: number | null }>)
          .map((row) => ({ userId: row.id, deviceId: row.device_id ?? null, guguNumber: row.gugu_number ?? null }))
      })
    },
    requester,
    outbound: async (action) => {
      const bridge = loadEmdashBridge()
      if (!bridge) throw new Error('Project registry is unavailable')
      await bridge.assertOutboundProjectIds(action)
    },
    // #7199 云电脑管家:地址同渲染层(开发实例的 GUGU_CLOUD_COMPUTER_URL,否则这套库的云端函数),带这台桌面登着的用户 JWT。
    cloudComputerState: async () => {
      try {
        const client = await cloudComputerClient()
        return client ? await client.state() : null
      } catch (error) {
        // 此环境未配置可选云电脑服务(云端函数还没配管家,503 not_open):和没配地址一样 = 没有云电脑这回事。
        if (isCloudComputerNotOpen(error)) return null
        createLogger('cloud-computer').warn({ err: String((error as Error)?.message ?? error) }, 'cloud computer state unavailable')
        throw error
      }
    },
    wakeCloudComputer: async (deviceId, signal) => {
      signal?.throwIfAborted()
      const client = await cloudComputerClient()
      if (!client) return false
      // 先认它是不是这个账号的云电脑:问不到管家 = 不知道 ⇒ 照普通离线说(❌ 把一台离线的笔记本说成「云电脑醒不来」)。
      try {
        if ((await client.state(signal)).deviceId !== deviceId) return false
      } catch (error) {
        createLogger('cloud-computer').warn({ deviceId, err: String((error as Error)?.message ?? error) }, 'cloud computer state unavailable; treating the device as plainly offline')
        return false
      }
      const auth = await requireAuth()
      signal?.throwIfAborted()
      const outcome = await wakeCloudComputerUntilOnline({
        client,
        deviceId,
        signal,
        isOnline: async (id) => (await listDevices(makeIdentityClient(auth.accessToken) as unknown as DeviceTableClient, auth.userId))
          .some((row) => row.device_id === id && row.is_online),
      })
      return outcome === 'online'
    },
  }))
}

interface CrossMachineSessionHostDeps {
  emdash: EmdashBridgeModule
  readAuth: RuntimeAuthProvider['getAuth']
  crossMachine: () => CrossMachineSessions
  localSessionPeers: (bridge: EmdashBridgeModule, auth: RuntimeAuth, sessionId?: string) => Promise<LocalSessionPeer[]>
  ensureSessionpageSessionReady: (sessionId: string, trigger: string) => Promise<{ status: 'ready' } | { status: 'failed'; error: string }>
}

export function installCrossMachineSessionHost(deps: CrossMachineSessionHostDeps): void {
  const { emdash, readAuth, crossMachine, localSessionPeers, ensureSessionpageSessionReady } = deps
  // 别的机器交过来的 session 动作:名录在宿主这一侧,其余交给会话页编排 —— 都与本机工具同一份实现。
  emdash.setAgentSessionHost(async (name, caller, action) => {
    const auth = await readAuth().catch(() => null)
    if (!auth?.accessToken || !auth.userId) throw new CrossMachineError('host_not_signed_in', 'that machine is not signed in to 咕咕')
    const signal = new AbortController().signal
    return crossMachine().answer(name, caller, action, {
      peers: (sessionId) => localSessionPeers(emdash, auth, sessionId),
      // app_install { device } from another machine: installed here the way a card's package is — fetched and checked
      // here (L4 10-02); the same dispatcher as this machine's app_*. D-31: that machine asks the person, as its agent's
      // approval — `consent` says hand back the ask, or install the bytes they agreed to.
      // #7290 A folder of the owner's from that machine comes over this channel part by part, then installs as a folder;
      // a card by its message.
      run: (caller, action) => action.action === 'app_manage'
        ? emdash.runEmdashExtensionAction({ ...action, action: 'manage', consent: action.consent ?? { kind: 'return' } })
        : action.action === 'app_install'
          ? emdash.runEmdashExtensionAction(appInstallFrom(caller.deviceId, action))
          : emdash.runRemoteSessionAction(caller, action as never, signal),
      app: (caller, action) => emdash.answerAppMessage(caller, action),
      appSpawn: (caller, action) => emdash.spawnAgentForExtension({ extensionId: caller.extensionId, extensionName: caller.extensionName, prompt: action.prompt, ...action.spawn }),
      appCall: (caller, action) => emdash.answerAppCall(caller, action),
    })
  })
  // 归档「连同子会话」跨机器(owner 2026-10-01「一起收」):人点的与 agent 的同一个动作,都经这里到别的机器。
  emdash.setOtherMachines({
    devices: () => crossMachine().devices(),
    isThisDevice: (deviceId) => crossMachine().isThisDevice(deviceId),
    appSpawn: (app, deviceId, action) => crossMachine().appSpawn(app, deviceId, action),
    sessions: (since, options) => crossMachine().sessionsElsewhere(since, options),
    sessionHome: (sessionId) => crossMachine().sessionHome(sessionId),
    archive: (deviceId, sessionId, removeSocialIdentity) => crossMachine().archiveOn(deviceId, sessionId, removeSocialIdentity),
    appMessage: (app, deviceId, sessionId, text, how) => crossMachine().appMessage(app, deviceId, sessionId, text, how),
    appCall: (app, deviceId, action) => crossMachine().appCall(app, deviceId, action),
    accountProjects: async () => {
      const auth = await readAuth()
      if (!auth?.accessToken) throw new Error('this machine is not signed in to 咕咕')
      return listAccountProjects(makeIdentityClient(auth.accessToken) as unknown as AccountProjectsRpcClient)
    },
  })
  // 打开会话只有一条路(gugu-links.openLink):agent 的会话先看本机映射,再到它所在的机器上找;本机会话打开前先做平台恢复。
  emdash.setSessionOpening({
    agentSession: async (agentId, deviceId) => {
      const here = await readSessionpageOpenTarget(agentId)
      return here ? { sessionId: here.sessionId } : crossMachine().sessionOfAgent(agentId, deviceId)
    },
    ensureReady: async (sessionId) => {
      const ready = await ensureSessionpageSessionReady(sessionId, 'sessionpage-open')
      if (ready.status === 'failed') createLogger('sessionpage/platform').error({ sessionId, error: ready.error }, 'sessionpage-open platform recovery failed')
    },
  })
}
