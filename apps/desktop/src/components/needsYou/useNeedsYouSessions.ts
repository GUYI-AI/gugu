import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { platform } from '@/platform'
import { useAuth } from '@/store/auth'
import { useDevicesStore } from '@/store/devicesContext'
import { useLiveDeviceSessions, type DeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory'
import { sessionPresentation } from '@/lib/agent-wait/watch-status'
import { usePhoneAgentDirectory } from '@/mobile/local-agent/usePhoneAgentDirectory'
import { isPhoneDevice } from '@gugu/core/cloud/devices'
import type { Device } from '@gugu/core/shared/types/chat'
import { presentationAttention } from '@gugu/core/shared/agentStatusPresentation'
import { machineRpc } from '@/components/session-watch/sessionpage-rpc'
import { invokePhoneHost } from '@/mobile/local-agent/phoneHostRpc'

/**
 * A host whose session list was read live this time: the bell reads its journal when that list changes. `journal`: the host
 * keeps one, as its device row says (`attention_events`; this machine's own host, the same build, does); a host from before
 * it has none to read.
 */
export type NeedsYouHostList = { deviceId: string; machine: string; local: boolean; phoneHost: boolean; journal: boolean; sessions: readonly SessionpageSessionSummary[] }

export type NeedsYouSession = {
  deviceId: string
  machine: string
  local: boolean
  phoneHost: boolean
  session: SessionpageSessionSummary
}

/** Acknowledge through the task host's existing read bit; never clear its error or settle an ask. */
export async function markNeedsYouSessionSeen(row: Pick<NeedsYouSession, 'deviceId' | 'local' | 'phoneHost'> & { session: Pick<SessionpageSessionSummary, 'conversationId'> }): Promise<void> {
  if (row.phoneHost) return invokePhoneHost(row.deviceId, 'sessions.markSessionSeen', [row.session.conversationId])
  await machineRpc(row.deviceId, row.local).sessions.markSessionSeen(row.session.conversationId)
}

/** A remote host's list: listed only when read live (not a cached copy, not an error); fresh once it is done loading. */
function remoteReading(online: boolean, live: DeviceSessions | undefined): { sessions: readonly SessionpageSessionSummary[]; fresh: boolean } {
  if (!online || !live || live.cached || live.error) return { sessions: [], fresh: false }
  return { sessions: live.sessions, fresh: !live.loading }
}

/** This machine's own host (its row is the shell's local sync, useLocalSessionDirectory): the last list it gave stays listed through a reconnect or an error. */
function localReading(live: DeviceSessions | undefined): { sessions: readonly SessionpageSessionSummary[]; fresh: boolean } {
  return live && !live.cached ? { sessions: live.sessions, fresh: true } : { sessions: [], fresh: false }
}

function collectSession(device: Pick<Device, 'device_id' | 'label' | 'capabilities'>, here: boolean, session: SessionpageSessionSummary, rows: NeedsYouSession[]) {
  // 列出的只有连得上的宿主;有身份的 agent 读共享 presence,与侧栏同一个判据。
  if (presentationAttention(sessionPresentation(session, true)) === null) return
  rows.push({ deviceId: device.device_id, machine: device.label, local: here, phoneHost: isPhoneDevice(device), session })
}

/**
 * The sessions that wait on you or failed, read from the sidebar's session sources (no per-task polling). `hosts`: the
 * hosts whose session list was read live this time.
 */
export function useNeedsYouSessions(): { rows: NeedsYouSession[]; error: string | null; hosts: NeedsYouHostList[] } {
  const { user } = useAuth()
  const { devices, phones = [] } = useDevicesStore()
  usePhoneAgentDirectory([...devices, ...phones])
  const directory: Readonly<Partial<Record<string, DeviceSessions>>> = useLiveDeviceSessions()
  const localId = platform.capabilities.sessionHost ? devices.find(device => device.is_current_device)?.device_id : undefined
  const ownerId = user?.id
  const rows: NeedsYouSession[] = []
  const hosts: NeedsYouHostList[] = []
  if (!ownerId) return { rows, error: null, hosts }
  for (const device of devices) {
    const here = device.device_id === localId
    const reading = here ? localReading(directory[device.device_id]) : remoteReading(device.is_online, directory[device.device_id])
    if (reading.fresh) hosts.push({ deviceId: device.device_id, machine: device.label, local: here, phoneHost: isPhoneDevice(device),
      journal: here || device.capabilities.attention_events === 1, sessions: reading.sessions })
    for (const session of reading.sessions) collectSession(device, here, session, rows)
  }
  return { rows, error: localId ? directory[localId]?.error ?? null : null, hosts }
}
