import { mobileWorkspaceText } from '@/i18n/registerMobileWorkspaceCatalog'
import { useEffect, useRef } from 'react'
import type { Device } from '@gugu/core/shared/types/chat'
import { isAgentHostDevice, isPhoneDevice } from '@gugu/core/cloud/devices'
import type { SessionpageProjectSummary, SessionpageSessionSummary, SessionpageSessionsListResult } from '@gugu/session-core/session-record/contract'
import { fetchPhoneSessions } from '../../components/session-watch/sessionpage-rpc'
import { liveDeviceSessions, registerDeviceSessionsRetry, updateDeviceSessions, type DeviceSessions } from '@/session/shared/remote-sessions/session-directory'
import { readCachedSessionList, writeCachedSessionList } from '@/session/shared/remote-sessions/session-list-cache'
import { reconnectDelayMs } from '@/session/shared/remote-reconnect'
import { getCurrentAuthUserId } from '@/lib/supabase'
import { useAuth } from '@/store/auth'
import { thisPhoneDeviceId } from '../phone-device/phoneDeviceSettings'
import { nativeAgent, phoneAgentAvailable } from './nativeAgent'
import { reportNativePersonalPublication } from '@/lib/nativePersonalPublication'

const REFRESH_MS = 5_000

/** Migrate the existing native journal even when an older App never saved directory summaries. */
async function readLocalPhoneSessions(deviceId: string): Promise<SessionpageSessionsListResult | null> {
  if (!phoneAgentAvailable()) return null
  const ownerId = await getCurrentAuthUserId()
  if (thisPhoneDeviceId(ownerId) !== deviceId) return null
  const host = await nativeAgent.hostState({ ownerId })
  if (!host.sessions.length) return null
  if (host.ownerId !== ownerId || host.deviceId !== deviceId) throw new Error(mobileWorkspaceText('phoneDevice.sessionMismatch'))
  reportNativePersonalPublication(ownerId, host.accountRevision)
  const previous = liveDeviceSessions()[deviceId]
  const sessions = host.sessions.map((agent): SessionpageSessionSummary => {
    const existing = previous?.sessions.find((entry) => entry.conversationId === agent.sessionId)
    return { ...existing, conversationId: agent.sessionId, projectId: host.project?.id ?? existing?.projectId ?? '', title: agent.displayName,
      harness: 'pi', runtime: 'acp', agentStatus: agent.status, status: { status: agent.status, detail: agent.status === 'working' ? 'running' : agent.status === 'needs_user' ? 'question' : null },
      lastInteractedAt: agent.lastActiveAt ?? null, supported: host.taskTimeline === true,
      recordState: host.taskTimeline === true ? undefined : 'harness-unsupported', agent: { userId: agent.agentUserId }, chatId: agent.chatId }
  })
  return { projects: host.project ? [host.project] : [...(previous?.projects ?? [])], sessions }
}

type PhoneDirectorySyncState = { stopped: boolean; received: boolean }

function publishCachedPhoneDirectory(deviceId: string, stored: Pick<DeviceSessions, 'projects' | 'sessions'>) {
  const current = liveDeviceSessions()[deviceId]
  updateDeviceSessions(deviceId, { ...stored, cached: true, loading: current?.loading ?? false, error: current?.error ?? null })
}

function restorePhoneDirectory(deviceId: string, state: PhoneDirectorySyncState, readLocal?: typeof readLocalPhoneSessions): void {
  const waiting = () => !state.stopped && !state.received
  void readCachedSessionList<SessionpageProjectSummary, SessionpageSessionSummary>(deviceId).then((stored) => {
    if (!waiting() || !stored || liveDeviceSessions()[deviceId]?.sessions.length) return
    publishCachedPhoneDirectory(deviceId, stored)
  }).then(async () => {
    if (!waiting() || !readLocal) return
    const stored = await readLocal(deviceId)
    if (!waiting() || !stored) return
    state.received = true
    publishCachedPhoneDirectory(deviceId, stored)
    writeCachedSessionList(deviceId, stored)
  }).catch((cause: unknown) => {
    if (waiting()) updateDeviceSessions(deviceId, { cached: true, error: cause instanceof Error ? cause.message : String(cause) })
  })
}

function pollPhoneDirectory(deviceId: string, reachable: boolean, fetch: typeof fetchPhoneSessions, state: PhoneDirectorySyncState) {
  let requesting: Promise<void> | null = null
  let failures = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  const refresh = (): Promise<void> => {
    if (state.stopped || !reachable) return Promise.resolve()
    if (requesting) return requesting
    if (timer) clearTimeout(timer)
    const pending = (async () => {
      try {
        const result: SessionpageSessionsListResult = await fetch(deviceId)
        if (state.stopped) return
        state.received = true
        failures = 0
        updateDeviceSessions(deviceId, { ...result, cached: false, connected: true, loading: false, error: null })
        writeCachedSessionList(deviceId, result)
      } catch (cause) {
        if (state.stopped) return
        failures += 1
        updateDeviceSessions(deviceId, { cached: true, connected: false, loading: false, error: cause instanceof Error ? cause.message : String(cause) })
      } finally {
        if (!state.stopped && reachable) timer = setTimeout(() => { void refresh() }, failures ? reconnectDelayMs(failures + 1) : REFRESH_MS)
      }
    })()
    requesting = pending
    void pending.then(() => { if (requesting === pending) requesting = null })
    return pending
  }
  const onVisible = (): void => { if (document.visibilityState === 'visible') void refresh() }
  if (reachable) {
    void refresh()
    document.addEventListener('visibilitychange', onVisible)
  }
  const stop = () => {
    state.stopped = true
    if (timer) clearTimeout(timer)
    if (reachable) document.removeEventListener('visibilitychange', onVisible)
    updateDeviceSessions(deviceId, { cached: true, connected: false, loading: false })
  }
  return Object.assign(stop, { refresh })
}

/** 手机目录沿用摘要接口；任务记录通过手机专用的游标接口读取。 */
function startPhoneAgentDirectorySync(deviceId: string, reachable: boolean, fetch = fetchPhoneSessions, readLocal?: typeof readLocalPhoneSessions): (() => void) & { refresh: () => Promise<void> } {
  const state: PhoneDirectorySyncState = { stopped: false, received: false }
  const previous = liveDeviceSessions()[deviceId]
  updateDeviceSessions(deviceId, { cached: true, connected: false, loading: reachable && !previous?.sessions.length, error: null })
  restorePhoneDirectory(deviceId, state, readLocal)
  return pollPhoneDirectory(deviceId, reachable, fetch, state)
}

function phoneHostReachable(device: Device): boolean {
  return device.is_online && isAgentHostDevice(device)
}

/** The owning shell reads remote phones on explicit demand; native journal migration stays local. */
export function usePhoneAgentDirectory(devices: readonly Device[], options?: { remote: true }): void {
  const ownerId = useAuth().user?.id ?? null
  const phones = options?.remote || phoneAgentAvailable() ? devices.filter(isPhoneDevice) : []
  const active = phones.filter(phoneHostReachable).map((device) => device.device_id)
  const retryScope = useRef({ ownerId, active })
  retryScope.current = { ownerId, active }
  const key = phones.map((device) => `${device.device_id}:${phoneHostReachable(device) ? 'online' : 'offline'}`).sort().join(',')
  useEffect(() => {
    const stops = phones.flatMap((device) => {
      const reachable = phoneHostReachable(device)
      const sync = startPhoneAgentDirectorySync(device.device_id, reachable, fetchPhoneSessions, readLocalPhoneSessions)
      if (!ownerId || !reachable) return [sync]
      const stillActive = () => retryScope.current.ownerId === ownerId && retryScope.current.active.includes(device.device_id)
      const unregister = registerDeviceSessionsRetry(ownerId, device.device_id, async () => {
        if (!stillActive()) throw new Error(mobileWorkspaceText('directory.hostChanged'))
        await sync.refresh()
        if (!stillActive()) return
        const error = liveDeviceSessions()[device.device_id]?.error
        if (error) throw new Error(error)
      })
      return [sync, unregister]
    })
    return () => { for (const stop of stops) stop() }
    // 设备心跳只改变排序/时间,不应重启整张目录。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ownerId])
}
