import { useEffect, useState } from 'react'
import type { AnsweredAsk, SessionpageSessionsListResult, SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { platform } from '@/platform'
import { useAuth } from '@/store/auth'
import { useDevicesStore } from '@/store/devicesContext'
import { useLiveDeviceSessions, type DeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory'
import { startSessionListSync } from '@renderer/lib/remote-sessions/session-list-sync'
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
export async function markNeedsYouSessionSeen(row: Pick<NeedsYouSession, 'deviceId' | 'local' | 'phoneHost'> & { session: Pick<SessionpageSessionSummary, 'conversationId'> }): Promise<void> {
  if (row.phoneHost) return invokePhoneHost(row.deviceId, 'sessions.markSessionSeen', [row.session.conversationId])
  await machineRpc(row.deviceId, row.local).sessions.markSessionSeen(row.session.conversationId)
}

type LocalSessions = { ownerId: string; deviceId: string; list: SessionpageSessionsListResult }

function needsYouSessionTime(row: NeedsYouSession): number {
  return row.handled ? row.handled.resolvedAt ?? 0 : Date.parse(row.session.lastInteractedAt ?? '') || 0
}

// Use the sidebar's session sources. Count unseen needs; list failures and handled approvals until their state changes.
// There is no per-task polling. Reading a failure removes it only from the count; handled approvals stay below open items.
export function useNeedsYouSessions(): { rows: NeedsYouSession[]; count: number; attention: AgentAttention; error: string | null; loading: boolean } {
  const { user } = useAuth()
  const { devices, phones = [], loading: devicesLoading } = useDevicesStore()
  usePhoneAgentDirectory([...devices, ...phones])
  const directory: Readonly<Partial<Record<string, DeviceSessions>>> = useLiveDeviceSessions()
  const localId = platform.capabilities.sessionHost ? devices.find(device => device.is_current_device)?.device_id : undefined
  const [local, setLocal] = useState<LocalSessions | null>(null)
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
  const localSessions = local?.ownerId === ownerId && local.deviceId === localId ? local.list.sessions : []
  let loading = devicesLoading
  for (const device of devices) {
    const here = device.device_id === localId
    const live = directory[device.device_id]
    if (device.is_online && live?.loading) loading = true
    const sessions = here ? localSessions : device.is_online && live && !live.cached && !live.error ? live.sessions : []
    sessions.forEach(session => {
      // 列出的只有连得上的宿主;有身份的 agent 读共享 presence,与侧栏同一个判据。
      const presentation = sessionPresentation(session, true)
      const attention = presentationAttention(presentation)
      const handled = attention === null ? session.lastAnswered ?? null : null
      if (attention === null && !handled) return
      if (isNeedsYou(presentation, session.unseen === true)) statuses.push(attention)
      rows.push({ deviceId: device.device_id, machine: device.label, local: here, phoneHost: isPhoneDevice(device), session, handled })
    })
  }
  rows.sort((a, b) => Number(!!a.handled) - Number(!!b.handled) || needsYouSessionTime(b) - needsYouSessionTime(a))
  return { rows, count: statuses.length, attention: mostUrgentAttention(statuses), error: localId ? error : null, loading }
}
