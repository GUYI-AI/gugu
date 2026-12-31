import type { PostgrestSingleResponse } from '@supabase/supabase-js'
import { archiveIdentity } from '@gugu/core/cloud/agentIdentityRemoval'
import { deviceAcceptsWork } from '@gugu/core/cloud/cloudComputer'
import { agentSessionArchivalRpcArgs } from '@gugu/core/cloud/sessionArchival'
import { isPhoneDevice } from '@gugu/core/cloud/devices'
import { DeviceRpcChannelError, DeviceRpcTimeoutError } from '@gugu/core/cloud/deviceRpcRequester'
import { isRetiredAssistantAgent, pickAssistant } from '@gugu/core/shared/retiredAssistant'
import type { Device } from '@gugu/core/shared/types/chat'
import { archiveTimestamp } from '@gugu/core/shared/sessionArchival'
import { rpcOn } from '@renderer/lib/ipc'
import { confirmArchive } from '@renderer/features/sessions/archive-session-flow'
import { machineRpc } from '../../components/session-watch/sessionpage-rpc'
import { platform } from '../../platform'
import { chatService } from '../chat'
import { readCloudSnapshotNow, wakeAndWaitOnline, withCloudComputerPresence } from '../cloudComputer'
import { assistantBindingQuery } from '../assistantBindingQuery'
import { getCurrentAuthUserId, identityDb } from '../supabase'
import { i18n } from '../../i18n'
import { messageForUser } from '../userFacingError'

type SessionTarget = { projectId: string; sessionId: string }
type ArchiveToast = 'toast.archivedAgentIdentity' | 'toast.deletedAgent' | 'common:agentStatus.removed'
export type AgentArchiveOptions = { removeSocialIdentity?: boolean; requireSession?: boolean }

function host(device: Device) {
  if (isPhoneDevice(device)) return machineRpc(device.device_id, false, true)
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

/** The host as archiving sees it: a computer that reads offline may be the cloud computer asleep, which wakes on use. */
async function archiveHostDevice(agentUserId: string): Promise<Device | null> {
  const device = await agentHostDevice(agentUserId)
  if (!device || device.is_online || device.is_current_device || isPhoneDevice(device)) return device
  const snapshot = await readCloudSnapshotNow()
  const host = withCloudComputerPresence([device], snapshot)[0]!
  // The cloud computer, but neither asleep, waking nor awake (an error, still opening, no heartbeat yet): not known to be gone.
  if (snapshot?.deviceId === host.device_id && !host.cloud_computer) throw new Error(i18n.t('toast.archiveAgentUnconfirmed', { ns: 'contacts' }))
  return host
}

/** A computer that cannot be asked to archive. Removing the identity in the cloud ends its task when it reconnects. */
function isOfflineComputer(device: Device): boolean {
  return !isPhoneDevice(device) && !device.is_current_device && !deviceAcceptsWork(device)
}

/** Before the host is asked anything: a sleeping cloud computer wakes first. */
async function wakeHost(device: Device): Promise<void> {
  if (!device.cloud_computer || device.is_online) return
  await wakeAndWaitOnline(device.device_id, {
    isOnline: async (deviceId) => (await chatService.listDevices({ deviceIds: [deviceId] })).some((row) => row.device_id === deviceId && row.is_online),
  })
}

async function sessionOnDevice(device: Device, agentUserId: string): Promise<SessionTarget | null> {
  return host(device).sessionTimeline.sessionOfAgent(agentUserId)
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
  const outcome = await host(device).sessions.archiveSession(...args)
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
  const device = await archiveHostDevice(agentUserId)
  if (device) {
    await wakeHost(device)
    try {
      if (await archiveAgentOnDevice(agentUserId, device, false)) return
    } catch (cause) {
      if (!deviceAcceptsWork(device) && isHostTimeout(cause)) {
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
  const device = await archiveHostDevice(agentUserId)
  if (!device || isOfflineComputer(device)) {
    // requireSession = confirmed as reversible, which removal is not.
    if (options.requireSession) throw new Error(i18n.t(device ? 'toast.archiveAgentDeviceOffline' : 'toast.archiveAgentUnconfirmed', { ns: 'contacts' }))
    // No task can be restored from here. The confirmation explicitly says so.
    await archiveIdentity(identityDb, agentUserId, true).catch(archiveUnconfirmed)
    return
  }
  if (!device.is_current_device && !deviceAcceptsWork(device)) throw new Error(i18n.t('toast.archiveAgentDeviceOffline', { ns: 'contacts' }))
  await wakeHost(device)
  const session = await sessionOnDevice(device, agentUserId)
  if (!session) throw new Error(i18n.t('toast.archiveAgentUnconfirmed', { ns: 'contacts' }))
  const outcome = await host(device).sessions.archiveRetainingIdentity(session.projectId, session.sessionId, { withChildren: false })
  if (outcome.unreached.length) throw new Error(i18n.t('toast.archiveAgentUnconfirmed', { ns: 'contacts' }))
}

/** Uninstallation must still archive tasks on the host before removing its installation. Not the social archive action. */
export async function archiveServerBoundAgent(agentUserId: string): Promise<void> {
  if (await ownsRetiredAssistant(agentUserId)) throw new Error('Archiving the retired assistant must keep its identity.')
  const device = await archiveHostDevice(agentUserId)
  if (device) {
    await wakeHost(device)
    await archiveAgentOnDevice(agentUserId, device, false)
  }
  await archiveIdentity(identityDb, agentUserId, true)
}

async function archiveConfirmationMode(agentUserId: string): Promise<'keep' | 'phone' | 'choice' | 'only' | 'offline'> {
  if (await ownsRetiredAssistant(agentUserId)) return 'keep'
  const device = await archiveHostDevice(agentUserId)
  if (!device) return 'only'
  if (isPhoneDevice(device)) return 'phone'
  return isOfflineComputer(device) ? 'offline' : 'choice'
}

type ArchiveMode = Awaited<ReturnType<typeof archiveConfirmationMode>>
type ArchiveAgent = { id: string; name: string }
type ArchivePlan = { agent: ArchiveAgent; mode: ArchiveMode; removeSocialIdentity: boolean }

/** Nothing can be kept or restored: every word about it says removal, never archive. */
function isRemoval(mode: ArchiveMode): boolean {
  return mode === 'offline' || mode === 'only'
}

/** One agent's sentence, or for several the count, their names and a line for each that cannot take the identity choice. */
function archiveDescription(planned: { agent: ArchiveAgent; mode: ArchiveMode }[]): string {
  const t = (key: string, values: Record<string, unknown>) => i18n.t(key, { ns: 'contacts', ...values })
  if (planned.length === 1) {
    const [{ agent, mode }] = planned as [typeof planned[number]]
    if (mode === 'phone') return t('confirmations.archivePhoneAgents', { names: agent.name })
    const key = mode === 'offline' ? 'confirmations.archiveOfflineAgent' : mode === 'keep' ? 'confirmations.archiveRetiredAssistant' : mode === 'choice' ? 'confirmations.archiveAgent' : 'confirmations.archiveAgentNoTask'
    return t(key, { name: agent.name })
  }
  const names = (mode: ArchiveMode) => planned.filter((plan) => plan.mode === mode).map((plan) => plan.agent.name)
  const notes = ([['phone', 'confirmations.archivePhoneAgents'], ['only', 'confirmations.archiveAgentsNoTask'], ['offline', 'confirmations.archiveOfflineAgents'], ['keep', 'confirmations.archiveAgentsRetired']] as const)
    .filter(([mode]) => names(mode).length > 0)
    .map(([mode, key]) => t(key, { names: shortNameList(names(mode)).join(', ') }))
  // The "keeps history" list names only what is archived; removals appear in their note alone.
  const kept = planned.filter((plan) => !isRemoval(plan.mode))
  const lead = kept.length ? [t('confirmations.archiveAgents', { names: shortNameList(kept.map((plan) => `· ${plan.agent.name}`)).join('\n') })] : []
  return [...lead, ...notes].join('\n\n')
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
  const irreversible = modes.some(isRemoval)
  const identity = modes.includes('choice') ? 'choice' : irreversible ? 'only' : 'keep'
  const title = modes.every(isRemoval) ? i18n.t('devices.replaced.remove', { ns: 'settings' })
    : agents.length > 1 ? i18n.t('confirmations.archiveAgentsTitle', { ns: 'contacts', count: agents.length }) : undefined
  const choice = await new Promise<boolean | null>((resolve) => confirmArchive({
    childCount: 0,
    title,
    confirmLabel: title,
    description: archiveDescription(planned),
    identity,
    irreversible,
    proceed: (_withChildren, removeSocialIdentity) => resolve(removeSocialIdentity),
    onCancel: () => resolve(null),
  }))
  if (choice === null) return null
  return planned.map((plan) => ({ ...plan, removeSocialIdentity: plan.mode === 'keep' || plan.mode === 'phone' ? false : isRemoval(plan.mode) ? true : choice }))
}

// A device disappearing between confirmation and execution must not turn a reversible archive into removal.
function archiveOptions(plan: ArchivePlan): AgentArchiveOptions {
  return { removeSocialIdentity: plan.removeSocialIdentity, ...(plan.mode === 'choice' && { requireSession: true }) }
}

const archivedToast = (plan: ArchivePlan): ArchiveToast => isRemoval(plan.mode) ? 'common:agentStatus.removed'
  : plan.mode === 'choice' && plan.removeSocialIdentity ? 'toast.archivedAgentIdentity' : 'toast.deletedAgent'

export async function confirmOwnedAgentArchive(agentUserId: string, name: string, archive: (id: string, options: AgentArchiveOptions) => Promise<void>): Promise<ArchiveToast | null> {
  const plans = await confirmArchivePlan([{ id: agentUserId, name }])
  if (!plans) return null
  const [plan] = plans as [ArchivePlan]
  await archive(agentUserId, archiveOptions(plan))
  return archivedToast(plan)
}

type ArchiveFailure = { agent: ArchiveAgent; error: unknown }
type AgentsArchiveResult = { archived: ArchiveAgent[]; failed: ArchiveFailure[]; notice: { title: string; description?: string } }

/** What a batch did, archives and removals each counted as what they were. */
function batchNotice(plans: ArchivePlan[], archived: ArchiveAgent[], failed: ArchiveFailure[]): AgentsArchiveResult['notice'] {
  const t = (key: string, values?: Record<string, unknown>) => i18n.t(key, { ns: 'contacts', ...values })
  const removals = plans.filter((plan) => isRemoval(plan.mode))
  const removed = removals.filter((plan) => archived.includes(plan.agent)).length
  const kept = archived.length - removed
  const lines = shortNameList(failed.map(({ agent, error }) => `· ${agent.name}: ${messageForUser(error)}`))
  if (!failed.length && !kept) return { title: i18n.t('agentStatus.removed', { ns: 'common' }) }
  if (failed.length && !removals.length) return { title: t('toast.archiveAgentsPartial', { archived: kept, count: plans.length }), description: lines.join('\n') }
  if (failed.length && removals.length === plans.length) return { title: t('toast.removeAgentsPartial', { removed, count: plans.length }), description: lines.join('\n') }
  const [title = t('toast.deleteAgentFailed'), ...rest] = [
    ...(kept ? [t('toast.archivedAgents', { count: kept })] : []),
    ...(removed ? [t('toast.removedAgents', { count: removed })] : []),
  ]
  const description = [...rest, ...(failed.length ? lines : [])].join('\n')
  return { title, ...(description && { description }) }
}

/** Several of my agents, one confirmation: each is archived as it would be alone, and each failure is kept with its agent. */
export async function confirmOwnedAgentsArchive(agents: ArchiveAgent[], archive: (id: string, options: AgentArchiveOptions) => Promise<void>): Promise<AgentsArchiveResult | null> {
  const plans = await confirmArchivePlan(agents)
  if (!plans) return null
  const result: Omit<AgentsArchiveResult, 'notice'> = { archived: [], failed: [] }
  for (const plan of plans) {
    try {
      await archive(plan.agent.id, archiveOptions(plan))
      result.archived.push(plan.agent)
    } catch (error) {
      result.failed.push({ agent: plan.agent, error })
    }
  }
  return { ...result, notice: batchNotice(plans, result.archived, result.failed) }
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
  await host(device).sessions.renameSession(session.sessionId, name)
  return { deviceId: device.device_id }
}
