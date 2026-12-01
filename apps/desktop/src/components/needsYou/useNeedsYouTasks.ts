import { useEffect, useState } from 'react'
import type { AnsweredAsk, SessionpageSessionsListResult, SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { platform } from '@/platform'
import { useAuth } from '@/store/auth'
import { useDevicesStore } from '@/store/devicesContext'
import { useLiveDeviceSessions } from '@/session/shared/remote-sessions/session-directory'
import { startSessionListSync } from '@/session/shared/remote-sessions/session-list-sync'
import { machineSessionListClient } from '@/session/renderer/features/remote-hosts/machine-session-list'
import { sessionPresentation } from '@/lib/agent-wait/watch-status'
import { usePhoneAgentDirectory } from '@/mobile/local-agent/usePhoneAgentDirectory'
import { isPhoneDevice } from '@gugu/core/cloud/devices'
import { mostUrgentAttention, type AgentAttention } from '@gugu/core/shared/agentStatus'
import { isNeedsYou, presentationAttention } from '@gugu/core/shared/agentStatusPresentation'
import { machineRpc } from '@/components/session-watch/sessionpage-rpc'
import { invokePhoneHost } from '@/mobile/local-agent/phoneHostRpc'

export type NeedsYouSession = {
  deviceId: string
  machine: string
  local: boolean
  phoneHost: boolean
  session: SessionpageSessionSummary
  /** The approval the person already answered here, listed as handled while the session asks for nothing else. */
  handled: AnsweredAsk | null
}

/** Acknowledge through the task host's existing read bit; never clear its error or settle an ask. */
export async function markNeedsYouSessionSeen(session: Pick<NeedsYouSession, 'deviceId' | 'local' | 'phoneHost'> & { session: Pick<SessionpageSessionSummary, 'conversationId'> }): Promise<void> {
  if (session.phoneHost) return invokePhoneHost(session.deviceId, 'sessions.markSessionSeen', [session.session.conversationId])
  await machineRpc(session.deviceId, session.local).sessions.markSessionSeen(session.session.conversationId)
}

/**
 * The existing sidebar state and machine directory, including a desktop's own host. No per-task polling.
 * Like the sidebar's Needs you group, a task is listed while its state asks for attention (presentationAttention) and
 * counted only while it needs you (isNeedsYou): reading a failure drops it from `count`, never from `tasks`.
 * An answered approval stays listed as handled for as long as a failure would (`lastAnswered`), below what still waits, never counted.
 */
export function useNeedsYouSessions(): { rows: NeedsYouSession[]; count: number; attention: AgentAttention; error: string | null; loading: boolean } {
  const { user } = useAuth()
  const { devices, phones = [], loading: devicesLoading } = useDevicesStore()
  usePhoneAgentDirectory([...devices, ...phones])
  const directory = useLiveDeviceSessions()
  const current = devices.find(device => device.is_current_device)
  const localId = platform.capabilities.sessionHost ? current?.device_id : undefined
  const [local, setLocal] = useState<{ ownerId: string; deviceId: string; list: SessionpageSessionsListResult } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const ownerId = user?.id
  useEffect(() => {
    if (!ownerId || !localId) return
    const sync = startSessionListSync(machineSessionListClient, 'local', {
      onList: list => setLocal({ ownerId, deviceId: localId, list }),
      onError: setError,
    })
    const foreground = platform.subscribeAppForeground(() => sync.reconnect(), () => undefined)
    return () => { foreground(); sync.stop() }
  }, [ownerId, localId])

  const rows: NeedsYouSession[] = []
  const statuses: AgentAttention[] = []
  if (!ownerId) return { rows, count: 0, attention: null, error: null, loading: true }
  let loading = devicesLoading
  for (const device of devices) {
    const here = device.device_id === localId
    const live = directory[device.device_id]
    if (device.is_online && live?.loading) loading = true
    const sessions = here
      ? local?.ownerId === ownerId && local.deviceId === localId ? local.list.sessions : []
      : device.is_online && live && !live.cached && !live.error ? live.sessions : []
    for (const session of sessions) {
      // 列出的只有连得上的宿主;有身份的 agent 读共享 presence,与侧栏同一个判据。
      const presentation = sessionPresentation(session, true)
      const handled = presentationAttention(presentation) === null ? session.lastAnswered ?? null : null
      if (presentationAttention(presentation) === null && !handled) continue
      if (isNeedsYou(presentation, session.unseen === true)) statuses.push(presentationAttention(presentation))
      rows.push({ deviceId: device.device_id, machine: device.label, local: here, phoneHost: isPhoneDevice(device), session, handled })
    }
  }
  const at = (session: NeedsYouSession) => session.handled ? session.handled.resolvedAt ?? 0 : Date.parse(session.session.lastInteractedAt ?? '') || 0
  rows.sort((a, b) => Number(!!a.handled) - Number(!!b.handled) || at(b) - at(a))
  return { rows, count: statuses.length, attention: mostUrgentAttention(statuses), error: localId ? error : null, loading }
}
