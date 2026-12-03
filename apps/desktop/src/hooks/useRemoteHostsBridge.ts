import { cloudSnapshotOf, useCloudComputer, wakeAndWaitOnline } from '../lib/cloudComputer'
import { remoteWorkspaceDevices } from './remoteWorkspaceDevices'
import { useReplica, type Reading } from '../lib/replica'
import { machineKeyOf } from '@gugu/core/shared/deviceMachines'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { serverMachineNotices } from '@gugu/core/cloud/serverMachineHealth'
import type { SshSignInState } from '../../shared/server-ssh-machines'
import { useSshSignInStates } from './useSshSignInStates'
import {
  canOpenTunnels,
  isSshMachine,
  requestSshServerUpgrade,
  signInSshMachine,
  tunnelLinks,
  wantTunnels,
} from '../lib/sshLinkChannel'
import { tunnelFacts, wantsTunnel } from '../../shared/tunnel-machines'
import { remoteLinkFacts, reportedSshUpdate } from '../lib/sshLinkOnline'
import { useSshLinkProblems } from './useSshLinkProblems'
import { useSshMachineIds } from './useSshMachines'
import { useDevicesStore } from '../store/devicesContext'
import { openMachineSessionHostPipe } from '../lib/remoteSessionHost'
import { retryServerVersionMatch } from '../lib/serverVersionRetry'
import { requestCloudVersionMatch } from '../lib/cloudVersionMatch'
import { listDevicesOnceIdentified } from '../lib/devices/listDevicesOnceIdentified'
import { CloudComputerWakeError } from '@gugu/core/cloud/cloudComputer'
import { reconnectMachine } from '../session/renderer/lib/machine-clients'
import { isCloudComputer } from '../lib/cloudComputerDevice'
import { useCloudComputerName } from './useCloudComputerName'
import {
  CloudComputerWakeFailed,
  installRemoteHostsBridge,
  type RemoteHostDevice,
  type RemoteHostsBridge,
} from '../session/shared/remote-hosts'


/** 将账号下可运行会话的其他配置及其连接交给会话页。 */
export function useRemoteHostsBridge(
  enabled: boolean,
  pickFolder: (deviceId: string, initialPath: string) => Promise<string | null>,
  openAddMachine?: () => void,
): void {
  const { devices, loading } = useDevicesStore()
  const cloudComputer = useCloudComputer()
  const currentDevice = devices.find(device => device.is_current_device)
  const currentMachineKey = currentDevice ? machineKeyOf(currentDevice) : null
  // #7199 个人助理住的那台:会话页里说到它,说的是它本人(名字由「助理」App 的壳认出来;还没认出 = 「个人助理」)。
  const homeId = cloudSnapshotOf(cloudComputer)?.deviceId ?? null
  const homeIdRef = useRef(homeId)
  homeIdRef.current = homeId
  useEffect(() => {
    const ready = (event: Event) => reconnectMachine((event as CustomEvent<{ deviceId: string }>).detail.deviceId)
    window.addEventListener('gugu:cloud-version-matched', ready)
    return () => window.removeEventListener('gugu:cloud-version-matched', ready)
  }, [])
  const homeName = useCloudComputerName()
  // This desktop's SSH machines; null = not read yet: each link is not known (remoteLinkFacts), nothing is asked.
  const sshMachines = useSshMachineIds()
  // 离线的 SSH 机器:这个账号在那台机器上的登录还在不在(侧栏与会话里说「登录已失效」而不只是「离线」)。
  const sshAddress = useCallback((deviceId: string) => (sshMachines?.has(deviceId) ? deviceId : null), [sshMachines])
  const signIns = useSshSignInStates(devices, sshAddress)
  const linkProblems = useSshLinkProblems()
  // Main's tunnel links; not read yet = none known linked (a wanted machine shows "connecting"), ❌ "down".
  const tunnelReading = useReplica(tunnelLinks, canOpenTunnels() ? [] : null)
  const tunnels = tunnelReading.state === 'value' ? tunnelReading.value : null
  // 远程隧道:在线、中转通着、这台电脑没有它的 SSH 映射的那几台,交给主进程经中转连过去(连通了就有终端 / 浏览器 / 端口)。
  useEffect(() => {
    if (!sshMachines) return
    wantTunnels(
      devices
        .filter((device) => wantsTunnel(device, sshMachines))
        .map((device) => ({ deviceId: device.device_id, label: device.label })),
    )
  }, [devices, sshMachines])
  const remote = useMemo(() => remoteWorkspaceDevices(devices, { includeConfigurations: true }).map(device => {
    const { device_id: id, capabilities } = device
    const problem = linkProblems.get(id) ?? null
    const home = isCloudComputer(device, homeId)
    const connection = () => {
      const directSsh = sshMachines?.has(id) ?? false
      const viaTunnel = sshMachines !== null && !directSsh && tunnels !== null && tunnels.ready.includes(id)
      return {
        directTerminal: directSsh || viaTunnel,
        ...(viaTunnel ? { viaTunnel: true as const } : {}),
        ...(sshMachines ? tunnelFacts(device, sshMachines, tunnels, canOpenTunnels()) : {}),
        signInExpiredAt: sshMachines === null ? undefined : directSsh && problem === 'notSignedIn' ? null : signInExpiredAt(signIns.get(id)),
      }
    }
    return {
      id,
      machineId: device.machine_id,
      ...(machineKeyOf(device) === currentMachineKey ? { isCurrentMachine: true } : {}),
      label: home ? homeName : device.label,
      ...remoteLinkFacts(id, sshMachines, reportedSshUpdate(device, problem), device.is_online),
      platform: device.platform,
      lastSeenAt: device.last_seen_at || null,
      sessionDigest: device.session_digest ?? null,
      ...connection(),
      hostKind: capabilities.host_kind === 'phone' ? undefined : capabilities.host_kind,
      connectVia: capabilities.connect_via,
      version: capabilities.app_version ?? null,
      notices: serverMachineNotices(capabilities),
      ...(capabilities.server_update ? { serverUpdate: capabilities.server_update } : {}),
      ...(device.cloud_computer ? { cloudComputer: device.cloud_computer } : {}),
      ...(home ? { cloudComputerHost: true } : {}),
      ...(device.projects ? { projects: device.projects } : {}),
      ...(device.projects_error ? { projectsError: device.projects_error } : {}),
      ...(capabilities.home_dir ? { homeDir: capabilities.home_dir } : {}),
    } satisfies RemoteHostDevice
  }), [devices, currentMachineKey, sshMachines, signIns, linkProblems, tunnels, homeId, homeName])
  const remoteRef = useRef(remote)
  // #3433 设备表读完之前 `remote` 是空的:告诉会话页「还没读」,别把空当成「名下没有别的机器」。
  const devicesReadRef = useRef(!loading)
  devicesReadRef.current = !loading
  const pickFolderRef = useRef(pickFolder)
  pickFolderRef.current = pickFolder
  const openAddMachineRef = useRef(openAddMachine)
  openAddMachineRef.current = openAddMachine
  const listenersRef = useRef(new Set<() => void>())

  useEffect(() => {
    remoteRef.current = remote
    for (const listener of listenersRef.current) listener()
  }, [remote, loading])

  // 远端说桌面版本太旧时请求匹配，宿主负责冷却及是否可降级。
  const askedRef = useRef(new Set<string>())
  useEffect(() => {
    for (const device of remote) {
      if (!device.directTerminal || !device.notices.some((notice) => notice.kind === 'desktop-too-old')) continue
      if (askedRef.current.has(device.id)) continue
      askedRef.current.add(device.id)
      void requestSshServerUpgrade(device.id, { desktopTooOld: true })
    }
  }, [remote])

  useEffect(() => {
    if (!enabled) return
    const bridge: RemoteHostsBridge = {
      listDevices: () => remoteRef.current,
      devicesRead: () => devicesReadRef.current,
      subscribeDevices: (listener) => {
        listenersRef.current.add(listener)
        return () => {
          listenersRef.current.delete(listener)
        }
      },
      // 那台机器的整套会话页宿主(一套工作台):线同上,在 deviceRpc.ts 里按机器挑。
      openSessionHost: openMachineSessionHostPipe,
      pickFolder: (deviceId, initialPath) => pickFolderRef.current(deviceId, initialPath),
      openAddMachine: () => openAddMachineRef.current?.(),
      signInSsh: async (deviceId) => (await signInSshMachine(deviceId)).ok,
      // #7199 叫醒云电脑并等它在线:在不在线现读库(心跳翻了这一行才算醒好)。失败按约定的形状抛给会话页去说。
      wakeCloudComputer,
      // #7403 那台的咕咕太旧、不认这一问:远程 SSH 由这台桌面替它升级;远程隧道 / 云电脑请它自己当场换(设备行「重试」同一条)。
      matchServerVersion: (deviceId, options) => {
        const retry = options?.retry === true
        if (isSshMachine(deviceId)) return requestSshServerUpgrade(deviceId, { force: retry })
        return homeIdRef.current === deviceId ? requestCloudVersionMatch(deviceId, retry) : retryServerVersionMatch(deviceId)
      },
    }
    return installRemoteHostsBridge(bridge)
  }, [enabled])
}

async function wakeCloudComputer(deviceId: string): Promise<void> {
  try {
    await wakeAndWaitOnline(deviceId, {
      isOnline: async (id) => (await listDevicesOnceIdentified()).some((row) => row.device_id === id && row.is_online),
    })
  } catch (error) {
    if (error instanceof CloudComputerWakeError) throw new CloudComputerWakeFailed(error.reason, error.code, error.message)
    throw new CloudComputerWakeFailed('failed', null, error instanceof Error ? error.message : String(error))
  }
}

/** 登录没了(失效 / 那台机器上登出 / 被移除)的时刻;还登着或问不到 = null。 */
function signInExpiredAt(reading: Reading<SshSignInState> | undefined): string | null | undefined {
  if (reading?.state !== 'value') return undefined
  const state = reading.value
  if (state.state === 'expired' || state.state === 'removed') return state.at
  if (state.state === 'signedOut') return null
  return undefined
}
