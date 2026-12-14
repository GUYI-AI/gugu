import { useAndroidPushConfirmed } from '../android-push/androidPushState'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import type { Device } from '@gugu/core/shared/types/chat'
import { platform } from '@/platform'
import { useAuth } from '@/store/auth'
import { claimBackgroundWatch } from '../backgroundWatchClaims'
import { agentStatusText } from '@/lib/agentStatusText'
import { watchSessionWaits } from '@/lib/agent-wait/agent-watch-alerts'
import * as sessionpageRpc from '../../components/session-watch/sessionpage-rpc'
import { retainDeviceSessions, syncDeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory'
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

export function useAgentWatchAlerts(devices: readonly Device[]): void {
  const remotePush = useAndroidPushConfirmed()
  const { t } = useTranslation('main')
  const ownerId = useAuth().user?.id ?? null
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
  const ownerRef = useRef(ownerId)
  ownerRef.current = ownerId
  const retainedKey = devices.filter((device) => device.is_online || device.capabilities.host_kind === 'phone').map((device) => device.device_id).sort().join(',')

  useEffect(() => () => retainDeviceSessions([]), [ownerId])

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

    const onScreen = (deviceId: string) => (sessionId: string): boolean => {
      const current = watchFocus
      // 正看着这条会话:页头状态词已经在说这件事,再报一遍就是同一件事说两遍(#3566 审计)。
      return appActiveRef.current && current !== null && current.deviceId === deviceId && current.sessionId === sessionId
    }
    // 每台在线机器在目录里一条会话列表同步(@@@one-sync-per-device:列 → 订阅推送 → 退避重试 → 断过再通、回到前台就整个重来);
    // 提醒读目录(@@@one-wait-reader):每一份列表与这台机器上一份比,第一份是基线;重连之后比的是断开前后两个端点,
    // 断开期间落定的等待照样补报,每条会话最多一条。只报这里订着的机器。
    const watched = new Set(onlineIds)
    stops.push(watchSessionWaits((deviceId, alerts) => {
      if (!watched.has(deviceId)) return
      for (const alert of alerts) {
        void announceAgentWait(tRef.current('agentWatch.notify.status', { name: alert.title, status: agentStatusText(alert.label) }))
      }
    }, onScreen))
    const owns = () => ownerRef.current === ownerId
    for (const deviceId of onlineIds) stops.push(syncDeviceSessions(deviceId, sessionpageRpc, { owns }))

    return () => stops.forEach(stop => stop())
    // onlineIds 是每次渲染新建的数组，进依赖会让这个 effect 每帧重挂；key 是它的稳定投影。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ownerId, remotePush])
}

