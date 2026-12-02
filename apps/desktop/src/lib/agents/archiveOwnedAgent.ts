import type { PostgrestSingleResponse } from '@supabase/supabase-js'
import { archiveIdentity } from '@gugu/core/cloud/agentIdentityRemoval'
import { agentSessionArchivalRpcArgs } from '@gugu/core/cloud/sessionArchival'
import { isPhoneDevice } from '@gugu/core/cloud/devices'
import { ASSISTANT_APP_ID, isRetiredAssistantAgent, pickAssistant } from '@gugu/core/shared/retiredAssistant'
import type { Device } from '@gugu/core/shared/types/chat'
import { archiveTimestamp } from '@gugu/core/shared/sessionArchival'
import type { ArchiveOutcome } from '@shared/core/sessions/sessions'
import { rpcOn } from '@renderer/lib/ipc'
import { confirmArchive } from '@renderer/features/sessions/archive-session-flow'
import { machineRpc } from '../../components/session-watch/sessionpage-rpc'
import { invokePhoneHost } from '../../mobile/local-agent/phoneHostRpc'
import { platform } from '../../platform'
import { chatService } from '../chat'
import { getCurrentAuthUserId, identityDb } from '../supabase'
import { i18n } from '../../i18n'

type SessionTarget = { projectId: string; sessionId: string }
type ArchiveTarget = { kind: 'session'; device: Device; session: SessionTarget } | { kind: 'retired' } | null
export type AgentArchiveOptions = { removeSocialIdentity?: boolean }

function host(device: Device) {
  return device.is_current_device ? rpcOn(null) : platform.kind === 'electron' ? rpcOn(device.device_id) : machineRpc(device.device_id)
}

/** The device my agent's task runs on, read from the cloud alone (no call to that device). null = no task host. */
async function agentHostDevice(agentUserId: string): Promise<Device | null> {
  const owner = await getCurrentAuthUserId()
  const { data: agent, error }: PostgrestSingleResponse<{ device_id: string | null }> = await identityDb.from('users').select('id, device_id').eq('id', agentUserId).eq('owner_user_id', owner).eq('type', 'agent').single()
  if (error) throw error
  if (!agent.device_id) return null
  const { data: registered, error: deviceError } = await identityDb.from('gugu_devices').select('device_id').eq('user_id', owner).eq('device_id', agent.device_id).maybeSingle()
  if (deviceError) throw deviceError
  if (!registered) return null
  const device = (await chatService.listDevices({ includePhones: true, deviceIds: [agent.device_id] })).find((row) => row.device_id === agent.device_id)
  if (!device) throw new Error('The task host could not be resolved; reconnect and retry.')
  return device
}

async function sessionOnDevice(device: Device, agentUserId: string): Promise<SessionTarget | null> {
  return isPhoneDevice(device)
    ? await invokePhoneHost<SessionTarget | null>(device.device_id, 'sessionTimeline.sessionOfAgent', [agentUserId])
    : await host(device).sessionTimeline.sessionOfAgent(agentUserId)
}

/** Only cloud-confirmed absence or retirement is "no runnable task". Offline hosts and failed readings still fail. */
async function resolveAgentArchiveTarget(agentUserId: string): Promise<ArchiveTarget> {
  // Retirement leaves the assistant's device registration and App binding as history. Its runtime will never answer;
  // recognise that identity from the authoritative binding, never from its name, device label or an RPC timeout.
  // Literal name and keys keep this caller visible to the release backend-contract reader.
  const { data, error } = await identityDb.rpc('my_app_agent', { p_app_id: ASSISTANT_APP_ID })
  if (error) throw error
  if (isRetiredAssistantAgent(agentUserId, pickAssistant(data)?.agentId)) return { kind: 'retired' }
  const device = await agentHostDevice(agentUserId)
  if (!device) return null
  const session = await sessionOnDevice(device, agentUserId)
  return session ? { kind: 'session', device, session } : null
}

/** The retired runtime cannot publish its archive. Use the same revisioned cloud lifecycle, retaining its identity. */
async function archiveRetiredAssistantInCloud(agentUserId: string): Promise<void> {
  const owner = await getCurrentAuthUserId()
  const { data: agent, error }: PostgrestSingleResponse<{ device_id: string | null; removed_at: string | null; session_archived_at: string | null; session_lifecycle_revision: number }> = await identityDb.from('users')
    .select('device_id,removed_at,session_archived_at,session_lifecycle_revision')
    .eq('id', agentUserId).eq('owner_user_id', owner).eq('type', 'agent').single()
  if (error) throw error
  if (agent.removed_at !== null) throw new Error('This identity has already been removed; it cannot be archived with its identity retained.')
  if (agent.session_archived_at !== null) {
    archiveTimestamp(agent.session_archived_at)
    return
  }
  if (!agent.device_id || !Number.isSafeInteger(agent.session_lifecycle_revision)
    || agent.session_lifecycle_revision < 0 || agent.session_lifecycle_revision >= Number.MAX_SAFE_INTEGER) {
    throw new Error('The retired assistant archival state could not be verified.')
  }
  const intervalId = crypto.randomUUID()
  const archivedAt = new Date().toISOString()
  // The RPC appends this live interval; historical intervals remain in the cloud unchanged.
  const operation = { operationId: crypto.randomUUID(), revision: agent.session_lifecycle_revision + 1, archivedAt,
    intervals: [{ id: intervalId, archivedAt, restoredAt: null }] }
  const args = agentSessionArchivalRpcArgs(agentUserId, agent.device_id, operation, { id: intervalId, edge: 'archived_at' })
  // Literal keys keep this caller visible to the release backend-contract reader.
  const { data: receipt, error: archiveError } = await identityDb.rpc('set_agent_session_archival', {
    p_agent_user_id: args.p_agent_user_id, p_device_id: args.p_device_id, p_operation_id: args.p_operation_id,
    p_revision: args.p_revision, p_archived_at: args.p_archived_at, p_intervals: args.p_intervals,
  })
  if (archiveError) throw archiveError
  if (receipt?.agent_user_id !== agentUserId || receipt.operation_id !== operation.operationId
    || receipt.revision !== operation.revision || typeof receipt.archived_at !== 'string') {
    throw new Error('The retired assistant archival receipt does not match the requested operation.')
  }
  archiveTimestamp(receipt.archived_at)
}

export async function archiveOwnedAgent(agentUserId: string, options: AgentArchiveOptions = {}): Promise<void> {
  if (options.removeSocialIdentity !== undefined && typeof options.removeSocialIdentity !== 'boolean') throw new Error('removeSocialIdentity must be a boolean')
  const target = await resolveAgentArchiveTarget(agentUserId)
  if (target?.kind === 'retired') {
    if (options.removeSocialIdentity === true) throw new Error('Archiving the retired assistant must keep its identity.')
    await archiveRetiredAssistantInCloud(agentUserId)
    return
  }
  const removeSocialIdentity = options.removeSocialIdentity ?? true
  if (!target) {
    if (!removeSocialIdentity) throw new Error(i18n.t('confirmations.archiveAgentNoTask', { ns: 'contacts' }))
    await archiveIdentity(identityDb, agentUserId)
    return
  }
  const { device, session } = target
  const args = [session.projectId, session.sessionId, { withChildren: false, removeSocialIdentity }] as const
  const outcome = isPhoneDevice(device)
    ? await invokePhoneHost<ArchiveOutcome>(device.device_id, 'sessions.archiveSession', [...args])
    : await host(device).sessions.archiveSession(...args)
  if (outcome.unreached.length) throw new Error('The task host could not be reached; reconnect and retry.')
}

/**
 * The chat list, contacts and agent settings archive an agent through the one archive confirmation (archive-session-flow
 * `confirmArchive`). A retired assistant keeps its identity; an orphan identity with no task uses the explicit removal path.
 */
export async function confirmOwnedAgentArchive(agentUserId: string, name: string, archive: (id: string, options: AgentArchiveOptions) => Promise<void>): Promise<boolean> {
  const target = await resolveAgentArchiveTarget(agentUserId)
  const choice = await new Promise<boolean | null>((resolve) => confirmArchive({
    childCount: 0,
    description: i18n.t(target?.kind === 'retired' ? 'confirmations.archiveRetiredAssistant' : target ? 'confirmations.archiveAgent' : 'confirmations.archiveAgentNoTask', { ns: 'contacts', name }),
    identity: target?.kind === 'retired' ? 'keep' : target ? 'choice' : 'only',
    proceed: (_withChildren, removeSocialIdentity) => resolve(removeSocialIdentity),
    onCancel: () => resolve(null),
  }))
  if (choice === null) return false
  await archive(agentUserId, { removeSocialIdentity: choice })
  return true
}

/**
 * The one rename of my agent. Its name is its task's name (electron/.../sessions/session-name.ts). On the device that runs
 * its task, it is renamed there through `sessions.renameSession` — the rename the tab and the sidebar make — which writes
 * the roster, publishes the name and tells the running agent; returns that device. Anywhere else it returns null and the
 * caller writes the identity in the cloud: the device that runs the task adopts a cloud rename (owned-agent changes and at
 * start), so a rename works while that device is off. Chosen by where the task runs, ❌ by whether a call fails.
 */
export async function renameOwnedAgent(agentUserId: string, name: string): Promise<{ deviceId: string } | null> {
  const device = await agentHostDevice(agentUserId)
  if (!device?.is_current_device) return null
  const session = await sessionOnDevice(device, agentUserId)
  if (!session) return null
  if (isPhoneDevice(device)) await invokePhoneHost<void>(device.device_id, 'sessions.renameSession', [session.sessionId, name])
  else await host(device).sessions.renameSession(session.sessionId, name)
  return { deviceId: device.device_id }
}
