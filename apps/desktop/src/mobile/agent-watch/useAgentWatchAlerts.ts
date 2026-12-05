import { mobileWorkspaceText } from '@/i18n/registerMobileWorkspaceCatalog'
import { useAndroidPushConfirmed } from '../android-push/androidPushState'
import { useEffect, useRef, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { Device } from '@gugu/core/shared/types/chat'
import { platform } from '@/platform'
import { changeSystemPermission } from '@/lib/systemPermissions'
import { useAuth } from '@/store/auth'
import { claimBackgroundWatch } from '../backgroundWatchClaims'
import { agentStatusText } from '@/lib/agentStatusText'
import {
  diffAlerts,
  statusMapOf,
  type AgentWatchAlert,
  type AgentWatchStatusMap,
} from '@/lib/agent-wait/agent-watch-alerts'
import * as sessionpageRpc from '../../components/session-watch/sessionpage-rpc'
import { startSessionListSync } from '@renderer/lib/remote-sessions/session-list-sync'
import { registerDeviceSessionsRetry, retainDeviceSessions, updateDeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory'
import { workspaceDevices } from '../../components/session-watch/machine-list'
import { announceAgentWait } from '@/lib/agent-wait/agent-wait-banner'

/**
 * AgentWatchRoot 在登录期间订阅各机器，覆盖列表、会话和刚切到后台的页面（2026-09-15 实测）。
 * 等批准或回答才提醒（2026-10-30）；前台显示应用内提示，存活的后台页面发本地通知。
 * Android 系统推送确认后接管后台提醒（#3123）。权限由用户打开会话时单独请求。
 */
/** 人此刻正盯着的那条会话:它的「在等你」页头已经写着,再弹提示条就是同一件事报两遍。 */

// Root mounting matters: the old timeline-only subscription was silent when someone watched machine or session lists, exactly where they needed the alert.
type AgentWatchFocus = { deviceId: string; sessionId: string } | null

let watchFocus: AgentWatchFocus = null

export function useAgentWatchFocus(focus: AgentWatchFocus): void {
  const deviceId = focus?.deviceId
  const sessionId = focus?.sessionId
  useEffect(() => {
    watchFocus = deviceId && sessionId ? { deviceId, sessionId } : null
    return () => { watchFocus = null }
  }, [deviceId, sessionId])
}

function startWatchedDeviceSync(
  deviceId: string,
  ownerId: string | null,
  { retryScope, statusRef, deliver, watching, stops }: {
    retryScope: RefObject<{ ownerId: string | null; onlineIds: readonly string[] }>
    statusRef: RefObject<Record<string, AgentWatchStatusMap>>
    deliver: (alerts: readonly AgentWatchAlert[]) => void
    watching: (deviceId: string) => (sessionId: string) => boolean
    stops: Array<() => void>
  },
) {
  const ownsSync = () => retryScope.current.ownerId === ownerId
  const sync = startSessionListSync(sessionpageRpc, deviceId, {
    onList: (result) => {
      if (!ownsSync()) return
      updateDeviceSessions(deviceId, { projects: result.projects, sessions: result.sessions, cached: false, connected: true })
      deliver(diffAlerts(statusRef.current[deviceId] ?? {}, result.sessions, watching(deviceId)))
      statusRef.current[deviceId] = statusMapOf(result.sessions)
    },
    onLoading: (loading) => { if (ownsSync()) updateDeviceSessions(deviceId, { loading }) },
    onLink: (connected) => { if (ownsSync()) updateDeviceSessions(deviceId, { connected }) },
    onError: (error) => { if (ownsSync()) updateDeviceSessions(deviceId, { error, ...(error ? { connected: false } : {}) }) },
  })
  if (ownerId) stops.push(registerDeviceSessionsRetry(ownerId, deviceId, () => {
    if (!ownsSync() || !retryScope.current.onlineIds.includes(deviceId)) throw new Error(mobileWorkspaceText('directory.deviceChanged'))
    sync.reconnect()
  }))
  return sync
}

export function useAgentWatchAlerts(devices: readonly Device[]): void {
  const remotePush = useAndroidPushConfirmed()
  const { t } = useTranslation('main')
  const ownerId = useAuth().user?.id ?? null
  const statusRef = useRef<Record<string, AgentWatchStatusMap>>({})
  const tRef = useRef(t)
  tRef.current = t
  // 只有真实前台会压掉当前会话的提示。Android 前台服务在后台仍可能报告页面 visible。
  const appActiveRef = useRef(true)
  useEffect(() => {
    if (platform.subscribeAppActive) {
      return platform.subscribeAppActive((active) => { appActiveRef.current = active })
    }
    const sync = (): void => { appActiveRef.current = document.visibilityState === 'visible' }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => document.removeEventListener('visibilitychange', sync)
  }, [])
  // 只订有 workspace 的在线机器；手机摘要由独立同步器写入同一目录，不开这条 pipe。
  const onlineIds = workspaceDevices(devices).filter((device) => device.is_online).map((device) => device.device_id)
  // 设备列表按 last_seen_at 倒序:两台在线机器轮流心跳,顺序十几秒就换一次。key ❌ 带顺序,
  // 否则每换一次整套订阅拆掉重来 —— 旧写法里那正是一次次重赌「第一次列表别超时」(#6738)。
  const key = [...onlineIds].sort().join(',')
  const retryScope = useRef({ ownerId, onlineIds })
  retryScope.current = { ownerId, onlineIds }
  const retainedKey = devices.filter((device) => device.is_online || device.capabilities.host_kind === 'phone').map((device) => device.device_id).sort().join(',')

  useEffect(() => {
    statusRef.current = {}
    return () => retainDeviceSessions([])
  }, [ownerId])

  useEffect(() => {
    retainDeviceSessions(retainedKey ? retainedKey.split(',') : [])
  }, [retainedKey])

  useEffect(() => {
    if (onlineIds.length === 0) return
    const stops: Array<() => void> = []

    /*
     * 「后台守着」——(product spec)。没有它,这一整套订阅在 App 切到后台之后就是聋的:
     * 实测(安卓 16)按 HOME 五秒后,页面里每一次请求都在 5～24 毫秒内被系统当场拒掉(不是超时),
     * 再过约 55 秒连定时器也停;agent 干完那一刻的推送根本到不了手机。
     * 代价是一条常驻通知 —— 安卓拿它换一条不被掐的连接,没有第二条路。
     * 谁开谁关:它跟着这套订阅的寿命走,没有在线机器或退出登录就关掉,❌ 不留一条没人要的常驻通知在通知栏。
     */
    // 与 #7199 手机当设备共用这一条常驻通知:各自登记,最后一个放手才关(backgroundWatchClaims)。起不来的错在那里照实记。
    if (platform.capabilities.backgroundWatch && !remotePush) {
      stops.push(claimBackgroundWatch('agentWatch', tRef.current('agentWatch.backgroundWatch', { count: onlineIds.length })))
    }

    const deliver = (alerts: readonly AgentWatchAlert[]): void => {
      for (const alert of alerts) {
        void announceAgentWait(tRef.current('agentWatch.notify.status', { name: alert.title, status: agentStatusText(alert.label) }))
      }
    }
    // 正看着这条会话:页头状态词已经在说这件事,再报一遍就是同一件事说两遍(#3566 审计)。
    const watching = (deviceId: string) => (sessionId: string): boolean => {
      const current = watchFocus
      return appActiveRef.current && current !== null && current.deviceId === deviceId && current.sessionId === sessionId
    }

    /**
     * 每台在线机器一条会话列表同步 —— 与会话列表页**同一份** `startSessionListSync`:列一次 → 订阅推送 → 保活;
     * 列不出来退避重试、机器不认这条订阅就整个重来、漏收推送当场重列、频道重订上重列。
     * ⚠️ 这里原先手写了一份「列 → 订 → 保活」,唯独少了重试:第一次列表恰好超时(机器一时没应答),catch 吞掉,
     * 这台机器此后既没有订阅也没有 live 行,时间线页头一直停在进页那一帧的快照上 —— 整轮在跑,页头说「做完了」,
     * 停止键却是红的(#6738)。❌ 再手写第二份:两份拷贝漂掉的就是这种只有一份有的东西。
     *
     * 每一份列表都与上一份比:第一份没有「上一份」,`diffAlerts` 对第一次见到的会话不报,它就是基线;
     * 断线重连 / 重订之后那一份比的是断开前后两个端点,断开期间落定的终态照样补报,每条会话最多一条。
     */
    const syncs = onlineIds.map((deviceId) => startWatchedDeviceSync(deviceId, ownerId, {
      retryScope, statusRef, deliver, watching, stops,
    }))
    for (const sync of syncs) stops.push(() => sync.stop())

    /*
     * 回到前台:每台机器整个重来一遍(新订阅号、重新列,补报照常)。后台里定时器会停,保活断了 90 秒,
     * 机器就把这条订阅清掉;只重列一次的话,要等下一次保活(最长 25 秒)才发现订阅没了,这期间的变化推不过来。
     * 两条来路都要听:网页宿主只有 visibilitychange;安卓上「后台守着」会让页面一直自称可见
     * (见上面 appActiveRef 的说明),那一边 visibilitychange 根本不响,只能靠 App 的 resume。
     * 同一次回到前台两条来路可能都响;reconnect 本来就先停后起,响两声也只留下后一轮。
     */
    const reconnectAll = (): void => { for (const sync of syncs) sync.reconnect() }
    const onVisible = (): void => { if (document.visibilityState === 'visible') reconnectAll() }
    document.addEventListener('visibilitychange', onVisible)
    stops.push(() => document.removeEventListener('visibilitychange', onVisible))
    stops.push(platform.subscribeAppForeground(reconnectAll, () => undefined))

    return () => stops.forEach(stop => stop())
    // onlineIds 是每次渲染新建的数组，进依赖会让这个 effect 每帧重挂；key 是它的稳定投影。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ownerId, remotePush])
}

let nativeAlertPermissionAsked = false

/** 用户已经做了动作（点进一台机器）之后要一次权限，且只要一次。 */
export function requestAlertPermissionOnce(): void {
  if (platform.systemPermissions.includes('notifications')) {
    // 「只要一次」按本次启动算：拒过一次、系统还肯再弹的，下次启动再进机器时再问；
    // 系统已经不肯弹的（blocked）就不问了，去「我的 → 权限」开（product spec）。
    if (nativeAlertPermissionAsked) return
    nativeAlertPermissionAsked = true
    // 失败原因由 changeSystemPermission 记进日志(iOS 上原生 owner 没就绪时请求会被拒)。
    void platform.checkSystemPermission('notifications')
      .then((state) => (state === 'prompt' ? changeSystemPermission('notifications', state) : undefined))
      .catch(() => undefined)
    return
  }
  if (typeof Notification === 'undefined') return
  if (Notification.permission !== 'default') return
  void Notification.requestPermission().catch(() => undefined)
}
