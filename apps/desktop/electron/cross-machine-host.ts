import { app } from 'electron'
import { listDevices, type DeviceTableClient, type RuntimeAuth, type RuntimeAuthProvider } from '@gugu/core'
import { createDeviceActionCaller, type DeviceActionCaller } from '@gugu/core/cloud/deviceActionCaller'
import { isCloudComputerNotOpen, wakeCloudComputerUntilOnline, type CloudComputerClient } from '@gugu/core/cloud/cloudComputer'
import { createDeviceRpcRequester } from '@gugu/core/cloud/deviceRpcRequester'
import { listMyMounts, mountsOf, type GroupMountsRpcClient } from '@gugu/core/cloud/groupMounts'
import { createGroupAdmin } from '@gugu/core/cloud/groupAdmin'
import { hostText } from '../shared/host-localization'
import { hostCopy } from './foundation/host-locale-store'
import { createLogger } from './lib/logger'
import { makeChatClient, makeIdentityClient, supabase } from './supabase'
import { openCloudDeviceRpcPipe, openSshDeviceRpcPipe } from './device-rpc-requester'
import { createCrossMachineSessions, CrossMachineError, type CrossMachineSessions } from './cross-machine-sessions'
import { appInstallFrom } from './device-action-results'
import { readSessionpageOpenTarget } from './sessionpage/sessionpage-agent-mapping'
import type { LocalSessionPeer } from './sessionpage/emdash-agent-registry'
import type { DeviceActionsRuntime } from './device-actions/runtime'
import type { registerSshLinkIpc } from './server/ssh-link-ipc'
import type { findSshMachine, SshMachineStore, sshTargetOf } from './server/ssh-machines'
import type { SshTarget } from './server/ssh-install/logic'
import { runScript, scriptTarget } from './server/run-script'
import type { TunnelMachines } from './server/tunnel-machines'

type EmdashBridgeModule = typeof import('./sessionpage/emdash-main-bridge')
type DeviceRpcRequester = ReturnType<typeof createDeviceRpcRequester>

const cloudComputerError = (error: unknown): string =>
  String((error as { message?: unknown } | null | undefined)?.message ?? error)

interface SshPathDeps {
  requireAuth: () => Promise<RuntimeAuth>
  sshMachineStore: () => SshMachineStore | null
  state: Readonly<{ tunnelMachines: TunnelMachines | null }>
  findSshMachine: typeof findSshMachine
}

/** How this computer reaches a device over SSH: the account's mapping, even while that link is down, or its open tunnel. */
async function sshPath(deviceId: string, deps: SshPathDeps) {
  const store = deps.sshMachineStore()
  return (store && deps.findSshMachine(store.list(), deviceId, (await deps.requireAuth()).userId))
    || deps.state.tunnelMachines?.linkMachine(deviceId) || null
}
export const linkReachesDevice = async (deviceId: string, deps: SshPathDeps): Promise<boolean> => !!(await sshPath(deviceId, deps))
/** That path as an SSH target (API 82 `gugu.runScript`); null: this computer has none to it. */
export async function sshTargetOfDevice(deviceId: string, deps: SshPathDeps & { sshTargetOf: typeof sshTargetOf }): Promise<SshTarget | null> {
  const path = await sshPath(deviceId, deps)
  return !path ? null : 'target' in path ? path.target : deps.sshTargetOf(path)
}

export interface DeviceActionCallerDeps {
  crossMachine: () => CrossMachineSessions
  desktopAuthProvider: () => RuntimeAuthProvider
  localDeviceId: () => Promise<string | null>
  deviceActionsRuntime: () => DeviceActionsRuntime
  state: Readonly<{ crossMachineRequester: DeviceRpcRequester | null }>
}

export interface CrossMachineDeps {
  requireAuth: () => Promise<RuntimeAuth>
  linkReaches: (deviceId: string) => Promise<boolean>
  state: {
    readonly sshLinks: ReturnType<typeof registerSshLinkIpc> | null
    readonly emdashBridge: EmdashBridgeModule | null
    crossMachineRequester: DeviceRpcRequester | null
  }
  localDeviceId: () => Promise<string | null>
  cloudComputerClient: () => Promise<CloudComputerClient | null>
}

let crossMachineSessions: CrossMachineSessions | null = null
let deviceActionCallerInstance: DeviceActionCaller | null = null

// Discover other devices, but route this device's actions directly to its native host.
export function sharedDeviceActionCaller(deps: DeviceActionCallerDeps): DeviceActionCaller {
  if (deviceActionCallerInstance) return deviceActionCallerInstance
  const { crossMachine, desktopAuthProvider, localDeviceId, deviceActionsRuntime, state } = deps
  const machines = crossMachine()
  const caller = createDeviceActionCaller({
    say: (text, values = {}) => hostText(hostCopy().deviceActionCaller[text], values),
    listDevices: async () => {
      const auth = await desktopAuthProvider().getAuth()
      if (!auth?.accessToken || !auth.userId) throw new Error('this machine is not signed in to 咕咕')
      const thisId = await localDeviceId()
      // Native discovery needs the full action manifest; the UI device list carries summaries.
      const { data, error } = await makeIdentityClient(auth.accessToken)
        .from('gugu_devices')
        .select('device_id, machine_id, label, platform, status, last_seen_at, capabilities')
        .eq('user_id', auth.userId)
      if (error) throw new Error(`list devices failed: ${error.message}`)
      return ((data ?? []) as Array<{ device_id: string; machine_id: string | null; label: string | null; platform: string | null; status: string; last_seen_at: string | null; capabilities: Record<string, unknown> | null }>)
        .map(({ device_id, machine_id, label, platform, status, last_seen_at, capabilities }) => ({
          device_id, machine_id, label: label ?? device_id, platform, last_seen_at,
          online: status === 'online',
          host_kind: capabilities?.host_kind, actions: capabilities?.actions,
          this_machine: device_id === thisId,
        }))
    },
    rpc: async (deviceId, type, payload, options) => {
      if (await machines.isThisDevice(deviceId)) return deviceActionsRuntime().callLocal(type, payload)
      const requester = state.crossMachineRequester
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
    requireAuth, state, linkReaches, localDeviceId,
    cloudComputerClient,
  } = deps
  const userId = async () => (await requireAuth()).userId
  const requester = createDeviceRpcRequester({
    userId,
    openPipe: async (deviceId, handlers) => (state.sshLinks && await linkReaches(deviceId)
      ? openSshDeviceRpcPipe(state.sshLinks!, deviceId, handlers)
      : openCloudDeviceRpcPipe({ supabase, deviceId, userId, ...handlers })),
    // #7199 Keep the result channel while calls are in flight. Reusing the call id can reopen a closed channel because the device republishes the result every 5 s.
    onEvent: (deviceId, payload) => {
      // #1607 node 5: a picture of an App projection this computer watches there.
      if (state.emdashBridge?.projectionRemoteEvent(deviceId, payload)) return
      deviceActionCallerInstance?.onEvent(deviceId, payload)
    },
  })
  state.crossMachineRequester = requester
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
    // #7199 Share the renderer's cloud-computer manager address; development may override it. Use the signed-in account's token.
    cloudComputerState: async () => {
      try {
        const client = await cloudComputerClient()
        return client ? await client.state() : null
      } catch (error) {
        // A 503 not_open from the manager means this environment has no optional cloud computer service.
        if (isCloudComputerNotOpen(error)) return null
        createLogger('cloud-computer').warn({ err: cloudComputerError(error) }, 'cloud computer state unavailable')
        throw error
      }
    },
    wakeCloudComputer: async (deviceId, signal) => {
      signal?.throwIfAborted()
      const client = await cloudComputerClient()
      if (!client) return false
      // Wake only the confirmed cloud computer. Manager errors leave this device plainly offline;
      // misclassifying an offline laptop here would tell the person its wake failed.
      try {
        if ((await client.state(signal)).deviceId !== deviceId) return false
      } catch (error) {
        createLogger('cloud-computer').warn({ deviceId, err: cloudComputerError(error) }, 'cloud computer state unavailable; treating the device as plainly offline')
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

// App pages need to identify this computer's mounted folders even when another process hosts the sessions.
export function installOtherMachines({ emdash, readAuth, crossMachine }: Pick<CrossMachineSessionHostDeps, 'emdash' | 'readAuth' | 'crossMachine'>): void {
  // Owner 2026-10-01「一起收」: a person and an agent use the same cross-machine action when archiving with children.
  emdash.setOtherMachines({
    devices: () => crossMachine().devices(),
    deviceRows: () => crossMachine().deviceRows(),
    isThisDevice: (deviceId) => crossMachine().isThisDevice(deviceId),
    groupFolders: async (chatId, expectedOwner) => {
      const auth = await readAuth()
      if (expectedOwner && auth?.userId !== expectedOwner) return []
      if (!auth?.accessToken) throw new Error('this machine is not signed in to 咕咕, so it cannot read the group\'s folders')
      const [mounts, here] = await Promise.all([
        listMyMounts(makeIdentityClient(auth.accessToken) as unknown as GroupMountsRpcClient),
        crossMachine().thisDevice(),
      ])
      return mountsOf(mounts, chatId).filter((mount) => mount.deviceId === here.deviceId).map((mount) => mount.path)
    },
    newAgentPolicy: async (chatId, startingAgentId) => {
      const auth = await readAuth()
      if (!auth?.accessToken || !auth.userId) throw new Error('this machine is not signed in to 咕咕, so it cannot ask the group')
      return (await createGroupAdmin(makeChatClient(auth.accessToken), startingAgentId ?? auth.userId).checkInvitePolicy(chatId, ['agent'])).answer
    },
    appSpawn: (app, deviceId, action) => crossMachine().appSpawn(app, deviceId, action),
    sessions: (since, options) => crossMachine().sessionsElsewhere(since, options),
    sessionHome: (sessionId) => crossMachine().sessionHome(sessionId),
    archive: (deviceId, sessionId, removeSocialIdentity) => crossMachine().archiveOn(deviceId, sessionId, removeSocialIdentity),
    appMessage: (app, deviceId, sessionId, text, how) => crossMachine().appMessage(app, deviceId, sessionId, text, how),
    appCall: (app, deviceId, action) => crossMachine().appCall(app, deviceId, action),
    appHistory: (app, deviceId, sessionId, before) => crossMachine().appHistory(app, deviceId, sessionId, before),
    appPut: (app, deviceId, action) => crossMachine().appPut(app, deviceId, action),
    appBundle: (app, deviceId, action) => crossMachine().appBundle(app, deviceId, action),
    runScript: async (on, script) => runScript(await scriptTarget(on, (deviceId) => crossMachine().isThisDevice(deviceId)), script),
  })
}

export function installCrossMachineSessionHost(deps: CrossMachineSessionHostDeps): void {
  const { emdash, readAuth, crossMachine, localSessionPeers, ensureSessionpageSessionReady } = deps
  emdash.setAgentSessionHost(async (name, caller, action) => {
    const auth = await readAuth()
    if (!auth?.accessToken || !auth.userId) throw new CrossMachineError('host_not_signed_in', 'that machine is not signed in to 咕咕')
    const signal = new AbortController().signal
    return crossMachine().answer(name, caller, action, {
      peers: (sessionId) => localSessionPeers(emdash, auth, sessionId),
      // Install cards or transferred folders through the same consent dispatcher as local Apps.
      // #7290 L4 10-02: check the package at the destination. D-31 The agent's source session asks the person, while the destination installs only the approved bytes.
      run: (caller, action) => action.action === 'app_manage'
        ? emdash.runEmdashExtensionAction({ ...action, action: 'manage', consent: action.consent ?? { kind: 'return' } })
        : action.action === 'app_install'
          ? emdash.runEmdashExtensionAction(appInstallFrom(caller.deviceId, action))
          : emdash.runRemoteSessionAction(caller, action as never, signal),
      app: (caller, action) => emdash.answerAppMessage(caller, action),
      appSpawn: (caller, action) => emdash.spawnAgentForApp({ extensionId: caller.extensionId, extensionName: caller.extensionName, prompt: action.prompt, ...action.spawn }),
      appCall: (caller, action) => emdash.answerAppCall(caller, action),
      appHistory: (caller, action) => emdash.answerAppHistory(caller, action),
      appPut: (caller, action) => emdash.answerAppPut(caller, action),
      appBundle: (caller, action) => emdash.answerAppBundle(caller.extensionId, action),
    })
  })
  installOtherMachines({ emdash, readAuth, crossMachine })
  // Prefer a local session mapping and recover its platform credentials before opening.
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
