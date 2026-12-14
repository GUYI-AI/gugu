import type { AnsweredAsk, SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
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
  const presentation = sessionPresentation(session, true)
  const attention = presentationAttention(presentation)
  const handled = attention === null ? session.lastAnswered ?? null : null
  if (attention === null && !handled) return
  rows.push({ deviceId: device.device_id, machine: device.label, local: here, phoneHost: isPhoneDevice(device), session, handled })
}

/**
 * The sessions that wait on you, failed, or had an ask answered, read from the sidebar's session sources (no per-task
 * polling). `fresh`: the devices whose session list was read live this time — only their sessions can be known to be over.
 */
export function useNeedsYouSessions(): { rows: NeedsYouSession[]; error: string | null; fresh: ReadonlySet<string> } {
  const { user } = useAuth()
  const { devices, phones = [] } = useDevicesStore()
  usePhoneAgentDirectory([...devices, ...phones])
  const directory: Readonly<Partial<Record<string, DeviceSessions>>> = useLiveDeviceSessions()
  const localId = platform.capabilities.sessionHost ? devices.find(device => device.is_current_device)?.device_id : undefined
  const ownerId = user?.id
  const rows: NeedsYouSession[] = []
  const fresh = new Set<string>()
  if (!ownerId) return { rows, error: null, fresh }
  for (const device of devices) {
    const here = device.device_id === localId
    const reading = here ? localReading(directory[device.device_id]) : remoteReading(device.is_online, directory[device.device_id])
    if (reading.fresh) fresh.add(device.device_id)
    for (const session of reading.sessions) collectSession(device, here, session, rows)
  }
  return { rows, error: localId ? directory[localId]?.error ?? null : null, fresh }
}
