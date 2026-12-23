import type { PostgrestSingleResponse } from '@supabase/supabase-js'
import { archiveIdentity } from '@gugu/core/cloud/agentIdentityRemoval'
import { agentSessionArchivalRpcArgs } from '@gugu/core/cloud/sessionArchival'
import { isPhoneDevice } from '@gugu/core/cloud/devices'
import { PHONE_AGENT_HOSTING } from '@gugu/core/shared/phoneAgentHosting'
import { DeviceRpcChannelError, DeviceRpcTimeoutError } from '@gugu/core/cloud/deviceRpcRequester'
import { isRetiredAssistantAgent, pickAssistant } from '@gugu/core/shared/retiredAssistant'
import type { Device } from '@gugu/core/shared/types/chat'
import { archiveTimestamp } from '@gugu/core/shared/sessionArchival'
import type { ArchiveOutcome } from '@shared/core/sessions/sessions'
import { rpcOn } from '@renderer/lib/ipc'
import { confirmArchive } from '@renderer/features/sessions/archive-session-flow'
import { machineRpc } from '../../components/session-watch/sessionpage-rpc'
import { invokePhoneHost } from '../../mobile/local-agent/phoneHostRpc'
import { platform } from '../../platform'
import { chatService } from '../chat'
import { assistantBindingQuery } from '../assistantBindingQuery'
import { getCurrentAuthUserId, identityDb } from '../supabase'
import { i18n } from '../../i18n'

type SessionTarget = { projectId: string; sessionId: string }
type ArchiveToast = 'toast.archivedAgentIdentity' | 'toast.deletedAgent'
export type AgentArchiveOptions = { removeSocialIdentity?: boolean }

function host(device: Device) {
  return device.is_current_device ? rpcOn(null) : platform.kind === 'electron' ? rpcOn(device.device_id) : machineRpc(device.device_id)
}

/** A device binding, not proof that the device currently has a live session. This never contacts the host. */
async function registeredAgentDeviceId(agentUserId: string): Promise<string | null> {
  const owner = await getCurrentAuthUserId()
  const { data: agent, error }: PostgrestSingleResponse<{ device_id: string | null }> = await identityDb.from('users').select('id, device_id').eq('id', agentUserId).eq('owner_user_id', owner).eq('type', 'agent').single()
  if (error) throw error
  if (!agent.device_id) return null
  const { data: registered, error: deviceError } = await identityDb.from('gugu_devices').select('device_id').eq('user_id', owner).eq('device_id', agent.device_id).maybeSingle()
  if (deviceError) throw deviceError
  return registered ? agent.device_id : null
}

async function agentHostDevice(agentUserId: string): Promise<Device | null> {
  const deviceId = await registeredAgentDeviceId(agentUserId)
  if (!deviceId) return null
  const device = (await chatService.listDevices({ includePhones: true, deviceIds: [deviceId] })).find((row) => row.device_id === deviceId)
  if (!device) throw new Error('The task host could not be resolved; reconnect and retry.')
  return device
}

async function sessionOnDevice(device: Device, agentUserId: string): Promise<SessionTarget | null> {
  return isPhoneDevice(device)
    ? await invokePhoneHost<SessionTarget | null>(device.device_id, 'sessionTimeline.sessionOfAgent', [agentUserId])
    : await host(device).sessionTimeline.sessionOfAgent(agentUserId)
}

async function ownsRetiredAssistant(agentUserId: string): Promise<boolean> {
  // Retirement leaves the device registration and App binding behind. Never infer retirement from a host timeout.
  const { data, error } = await assistantBindingQuery()
  if (error) throw error
  return isRetiredAssistantAgent(agentUserId, pickAssistant(data)?.agentId)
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

function archiveUnconfirmed(cause: unknown): never {
  throw new Error(i18n.t('toast.archiveAgentUnconfirmed', { ns: 'contacts' }), { cause })
}

/** Host-only operation. Used for retained sessions and while explicitly uninstalling a reachable server. */
async function archiveAgentOnDevice(agentUserId: string, device: Device, removeSocialIdentity: boolean): Promise<boolean> {
  const session = await sessionOnDevice(device, agentUserId)
  if (!session) return false
  const args = [session.projectId, session.sessionId, { withChildren: false, removeSocialIdentity }] as const
  const outcome = isPhoneDevice(device)
    ? await invokePhoneHost<ArchiveOutcome>(device.device_id, 'sessions.archiveSession', [...args])
    : await host(device).sessions.archiveSession(...args)
  if (outcome.unreached.length) throw new Error('The task host could not be reached; reconnect and retry.')
  return true
}

function isHostTimeout(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return error instanceof DeviceRpcTimeoutError
    || error instanceof DeviceRpcChannelError && error.reason === 'unreachable'
    || code === 'timeout' || code === 'host_call_timeout'
}

async function archiveKeepingIdentity(agentUserId: string): Promise<void> {
  const device = await agentHostDevice(agentUserId)
  if (device) {
    try {
      if (await archiveAgentOnDevice(agentUserId, device, false)) return
    } catch (cause) {
      if (device.is_online === false && isHostTimeout(cause)) {
        throw new Error(i18n.t('toast.archiveAgentDeviceOffline', { ns: 'contacts' }), { cause })
      }
      throw cause
    }
  }
  throw new Error(i18n.t('confirmations.archiveAgentNoTask', { ns: 'contacts' }))
}

export async function archiveOwnedAgent(agentUserId: string, options: AgentArchiveOptions = {}): Promise<void> {
  if (options.removeSocialIdentity !== undefined && typeof options.removeSocialIdentity !== 'boolean') throw new Error('removeSocialIdentity must be a boolean')
  const removeSocialIdentity = options.removeSocialIdentity ?? true
  const retirement = ownsRetiredAssistant(agentUserId)
  if (await (removeSocialIdentity ? retirement.catch(archiveUnconfirmed) : retirement)) {
    if (options.removeSocialIdentity === true) throw new Error('Archiving the retired assistant must keep its identity.')
    await archiveRetiredAssistantInCloud(agentUserId)
    return
  }
  if (!removeSocialIdentity) return archiveKeepingIdentity(agentUserId)
  // Only the validated cloud receipt authorizes success. The host reconciles it separately, even when offline.
  await archiveIdentity(identityDb, agentUserId, true).catch(archiveUnconfirmed)
}

/** Uninstallation must still archive tasks on the host before removing its installation. Not the social archive action. */
export async function archiveServerBoundAgent(agentUserId: string): Promise<void> {
  if (await ownsRetiredAssistant(agentUserId)) throw new Error('Archiving the retired assistant must keep its identity.')
  const device = await agentHostDevice(agentUserId)
  if (!device || !(await archiveAgentOnDevice(agentUserId, device, true))) await archiveIdentity(identityDb, agentUserId, true)
}

async function archiveConfirmationMode(agentUserId: string): Promise<'keep' | 'choice' | 'only'> {
  if (await ownsRetiredAssistant(agentUserId)) return 'keep'
  return await registeredAgentDeviceId(agentUserId) ? 'choice' : 'only'
}

type ArchiveMode = Awaited<ReturnType<typeof archiveConfirmationMode>>
type ArchiveAgent = { id: string; name: string }
type ArchivePlan = { agent: ArchiveAgent; mode: ArchiveMode; removeSocialIdentity: boolean }

/** One agent's sentence, or for several the count, their names and a line for each that cannot take the identity choice. */
function archiveDescription(planned: { agent: ArchiveAgent; mode: ArchiveMode }[]): string {
  const t = (key: string, values: Record<string, unknown>) => i18n.t(key, { ns: 'contacts', ...values })
  if (planned.length === 1) {
    const [{ agent, mode }] = planned as [typeof planned[number]]
    const key = mode === 'keep' ? 'confirmations.archiveRetiredAssistant' : mode === 'choice' ? 'confirmations.archiveAgent' : 'confirmations.archiveAgentNoTask'
    return t(key, { name: agent.name })
  }
  const names = (mode: ArchiveMode) => planned.filter((plan) => plan.mode === mode).map((plan) => plan.agent.name)
  const notes = ([['only', 'confirmations.archiveAgentsNoTask'], ['keep', 'confirmations.archiveAgentsRetired']] as const)
    .filter(([mode]) => names(mode).length > 0)
    .map(([mode, key]) => t(key, { names: shortNameList(names(mode)).join(', ') }))
  const list = shortNameList(planned.map((plan) => `· ${plan.agent.name}`)).join('\n')
  return [t('confirmations.archiveAgents', { names: list }), ...notes].join('\n\n')
}

/** At most five names; the rest become one「等 N 个」entry (the confirmation and the failure notice both list this way). */
export function shortNameList(names: readonly string[]): string[] {
  const shown = 5
  if (names.length <= shown) return [...names]
  return [...names.slice(0, shown), i18n.t('confirmations.moreNames', { ns: 'contacts', count: names.length - shown })]
}

/**
 * The one archive confirmation for my agents, for one agent or several selected together: the same box (confirmArchive),
 * the same identity choice applied to each agent as its own case allows (a retired assistant keeps its identity, an agent with
 * no task can only be removed). Null when cancelled.
 */
async function confirmArchivePlan(agents: ArchiveAgent[]): Promise<ArchivePlan[] | null> {
  const modes = await Promise.all(agents.map((agent) => archiveConfirmationMode(agent.id))).catch(archiveUnconfirmed)
  const planned = agents.map((agent, index) => ({ agent, mode: modes[index]! }))
  const identity = modes.includes('choice') ? 'choice' : modes.includes('only') ? 'only' : 'keep'
  const title = agents.length > 1 ? i18n.t('confirmations.archiveAgentsTitle', { ns: 'contacts', count: agents.length }) : undefined
  const choice = await new Promise<boolean | null>((resolve) => confirmArchive({
    childCount: 0,
    title,
    confirmLabel: title,
    description: archiveDescription(planned),
    identity,
    proceed: (_withChildren, removeSocialIdentity) => resolve(removeSocialIdentity),
    onCancel: () => resolve(null),
  }))
  if (choice === null) return null
  return planned.map((plan) => ({ ...plan, removeSocialIdentity: plan.mode === 'keep' ? false : plan.mode === 'only' ? true : choice }))
}

const archivedToast = (plan: ArchivePlan): ArchiveToast => plan.mode === 'choice' && plan.removeSocialIdentity ? 'toast.archivedAgentIdentity' : 'toast.deletedAgent'

export async function confirmOwnedAgentArchive(agentUserId: string, name: string, archive: (id: string, options: AgentArchiveOptions) => Promise<void>): Promise<ArchiveToast | null> {
  const plans = await confirmArchivePlan([{ id: agentUserId, name }])
  if (!plans) return null
  const [plan] = plans as [ArchivePlan]
  await archive(agentUserId, { removeSocialIdentity: plan.removeSocialIdentity })
  return archivedToast(plan)
}

type AgentsArchiveResult = { archived: ArchiveAgent[]; failed: { agent: ArchiveAgent; error: unknown }[] }

/** Several of my agents, one confirmation: each is archived as it would be alone, and each failure is kept with its agent. */
export async function confirmOwnedAgentsArchive(agents: ArchiveAgent[], archive: (id: string, options: AgentArchiveOptions) => Promise<void>): Promise<AgentsArchiveResult | null> {
  const plans = await confirmArchivePlan(agents)
  if (!plans) return null
  const result: AgentsArchiveResult = { archived: [], failed: [] }
  for (const plan of plans) {
    try {
      await archive(plan.agent.id, { removeSocialIdentity: plan.removeSocialIdentity })
      result.archived.push(plan.agent)
    } catch (error) {
      result.failed.push({ agent: plan.agent, error })
    }
  }
  return result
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
  if (!device?.is_current_device || (isPhoneDevice(device) && !PHONE_AGENT_HOSTING)) return null
  const session = await sessionOnDevice(device, agentUserId)
  if (!session) return null
  if (isPhoneDevice(device)) await invokePhoneHost<void>(device.device_id, 'sessions.renameSession', [session.sessionId, name])
  else await host(device).sessions.renameSession(session.sessionId, name)
  return { deviceId: device.device_id }
}
