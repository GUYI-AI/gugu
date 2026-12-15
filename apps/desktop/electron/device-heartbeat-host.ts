import { BrowserWindow } from 'electron'
import { createLocalDeviceIdResolver, type DeviceHeartbeatTableClient } from '@gugu/core/cloud/deviceRuntime'
import { serverDeviceLabel } from '@gugu/core/cloud/serverConnectVia'
import type { DeviceActionsRuntime } from './device-actions/runtime'
import { announceLocalDeviceIdentity } from './local-device-identity'
import { reportAccountDevice } from './account-ready'
import { correctIpLikeDeviceLabel } from './device-label-correction'
import { machineDisplayName } from '@gugu/core/device/machineDisplayName'
import { makeIdentityClient } from './supabase'
import { desktopAccountFacts } from './foundation/machine-facts'
import { deviceKind } from './device-kind'

type ResolveDeviceInputs = Parameters<typeof createLocalDeviceIdResolver>[0]
type DeviceDigestBridge = Pick<typeof import('./sessionpage/emdash-main-bridge'), 'sessionpageSessionDigest'>

interface DeviceHeartbeatHostDeps {
  serverMode: boolean
  /**
   * A window whose accounts run in their own processes: each account process is the only writer of its device row
   * (design §12), and resolving the id here would register the row. The id is the one the account's process reported.
   */
  accountProcessDevice: ((options?: { owner?: string }) => Promise<string | null>) | null
  getAuth: ResolveDeviceInputs['getAuth']
  loadEmdashBridge: () => DeviceDigestBridge | null
  deviceActionsRuntime: () => Pick<DeviceActionsRuntime, 'capability'>
  localCapabilitiesOnce: ResolveDeviceInputs['capabilities']
  warn: ResolveDeviceInputs['warn']
}

export function createDeviceHeartbeatHost(deps: DeviceHeartbeatHostDeps) {
  const { serverMode } = deps
  // 这台设备首次登记时报的名字:server 报登录时记在 connect-via.json 的名字(远程 SSH 填的别名、云电脑开通给的「云电脑」),
  // 没有就报空名由库取 `Linux 1`;桌面不传,沿用 hostname。**登记设备的每一处都用这一份** —— #7199 远程隧道让
  // localDeviceId 在 server 一起来就先登记一次,那笔没带名字,行就按沙箱 hostname(iZbp…)建了,之后改不回来。
  const deviceLabelOption: { label?: () => string } = serverMode ? { label: () => serverDeviceLabel(process.env) } : {}

  /**
   * 这台机器那一行里,只有心跳写得出的几样:每个写这一行的心跳都带齐(行是整块覆盖的:`capabilities`、`session_digest`
   * 少带一样,就把别的写者刚登记的抹掉)。#7317 真机:`liveResolveLocalDeviceId` 那一次登记心跳没带动作清单,
   * 开机后第一次 device_actions 之后,紧接着的 device_call 读到一行没有动作的记录 ⇒ 报「版本太旧」,直到下一次心跳。
   */
  const heartbeatRowSources = {
    // 会话摘要随心跳上云:机器离线后手机就只剩它可读了(product spec 的验收)。
    // 经桥拿,与设备 RPC 同一条规矩。桥没起来就报空 —— 那时这台机器上确实一条会话页会话
    // 都还没有,❌ 不为此把心跳判失败(心跳是 presence 的唯一写者,拿主要的换次要的)。
    sessionDigest: (limit: number) => deps.loadEmdashBridge()?.sessionpageSessionDigest?.(limit) ?? [],
    // #7199 第二步:这台电脑能被调用的动作随心跳登记(没授权的也登记、标不可用)。
    deviceActions: () => {
      const facts = desktopAccountFacts()
      return facts ? facts.deviceActions : deps.deviceActionsRuntime().capability()
    },
  }

  // 本机在当前账号下的设备 id:按 owner 记一次,第一次先登记心跳(createLocalDeviceIdResolver)。设备自查、会话页身份供给、
  // 设备动作、跨机器、server 隧道都问这一个;❌ 先等设备运行时一轮 tick(#4181 / #4320② 的等待环)。
  const resolveLocalDeviceId = createLocalDeviceIdResolver({
    getAuth: deps.getAuth,
    deviceKind: deviceKind(),
    heartbeatClient: (accessToken) => makeIdentityClient(accessToken) as unknown as DeviceHeartbeatTableClient,
    capabilities: () => deps.localCapabilitiesOnce(),
    ...heartbeatRowSources,
    ...deviceLabelOption,
    warn: deps.warn,
  })
  // 认出来的那一刻告诉各个窗口(device:self-identified):登录交过来之前读的设备表分不出哪行是本机,要重读。
  // A window whose accounts run in their own processes reads the id its account process reported; it never resolves one.
  const localDeviceId = announceLocalDeviceIdentity(deps.accountProcessDevice ?? resolveLocalDeviceId, (deviceId) => {
    // A desktop account process tells its window (account-ready.ts); elsewhere nobody listens there.
    reportAccountDevice(deviceId)
    // The row's writer (a desktop that resolves its own device, or a desktop account process) fixes an IP-like name; a
    // window whose accounts run in their own processes writes no device row.
    if (deviceKind() === 'desktop' && !deps.accountProcessDevice) void correctIpLikeDeviceLabel(deps.getAuth, deviceId, machineDisplayName())
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send('device:self-identified', deviceId)
    }
  })

  return { heartbeatRowSources, deviceLabelOption, localDeviceId }
}
