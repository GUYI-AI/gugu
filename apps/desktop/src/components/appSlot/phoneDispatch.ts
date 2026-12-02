import type { AppMessageAction, AppSpawnAction, UnreachedMachine } from '@gugu/session-core/session-record/contract'
import { agentReport, agentViewOf, type ListedSession } from '../../session/shared/extensions/agent-view'
import type { ExtensionAgentView } from '../../session/shared/extensions/bridge-protocol'
import { rendererLogger } from '../../lib/log'
import { isCloudComputer } from '../../lib/cloudComputerDevice'
import { readCachedDevices } from '../../store/devicesCache'
import { appDeviceId } from '../../session/shared/extensions/machine-call'
import { directoryRows, liveDeviceSessions, rowOpens } from '../../session/shared/remote-sessions/session-directory'
import { visibleMachines, workspaceDevices } from '../session-watch/machine-list'
import { composeSessionDraft } from '@/lib/composeDraft'
import { AppSendError, type AppDispatchPlatform, type DispatchAgent } from '../../session/shared/extensions/app-send-core'
import { grantedReach, type ExtensionCapability } from '../../session/shared/extensions/manifest'
import { phoneAppCaller } from './phoneProgramCall'
import { accountProjectsStore } from '@/session/renderer/features/projects/stores/account-projects-store'

/** Read the phone's existing directory; never open another set of machine subscriptions for an App. */
export function phoneDispatch(app: { extensionId: string; extensionName: string }, capabilities: readonly ExtensionCapability[], context: { deviceId?: string; chatId?: string | null; agents?: readonly string[] }) {
  const cached = readCachedDevices()
  const devices = workspaceDevices(cached)
  const live = liveDeviceSessions()
  const rows = directoryRows(devices, live)
  const directory: Partial<typeof live> = live
  const local = rows.flatMap(({ deviceId, session }) => {
    const listed = directory[deviceId]
    return cached.find(device => device.device_id === deviceId)?.is_online && listed
      && !listed.cached && !listed.loading && !listed.error && rowOpens(session) && session.agent
      ? [`user:${session.agent.userId}`] : []
  })
  const computers = visibleMachines(devices, (device) => isCloudComputer(device, null)).filter((device) => device.is_online)
    .sort((a, b) => b.last_seen_at.localeCompare(a.last_seen_at))
  const inGroup = (deviceId: string) => rows.some(({ deviceId: id, session }) => id === deviceId &&
    ((context.chatId && session.chatId === context.chatId) || (session.agent && context.agents?.includes(`user:${session.agent.userId}`))))
  const spawnOn = (computers.find(device => device.device_id === context.deviceId)
    ?? computers.find(device => inGroup(device.device_id)))?.device_id ?? (computers.length ? computers[0].device_id : null)
  function listAgents(): Promise<ExtensionAgentView[]>
  function listAgents(report: true): Promise<ReturnType<typeof agentReport>>
  async function listAgents(report?: true) {
    const { rows, unreached } = await readPhoneDispatchDirectory()
    if (unreached.length) rendererLogger('app-slot/phone-dispatch').warn(
      { extensionId: app.extensionId, machines: unreached.map(device => device.label) }, 'listAgents: computers were not read')
    const agents = viewsOf(rows, app.extensionId, capabilities)
    if (!report) return agents
    const all = grantedReach(capabilities, 'agents:read') === 'all-machines'
    return agentReport(agents, all ? unreached : [], all ? readCachedDevices().map(({ device_id, label, is_online }) => ({ deviceId: device_id, label, online: is_online, thisMachine: false })) : [])
  }
  const request = async <A extends AppMessageAction | AppSpawnAction>(deviceId: string, action: A) => {
    const { appCallOn } = await import('../session-watch/sessionpage-rpc')
    return appCallOn(deviceId, phoneAppCaller(app), action)
  }
  const agents: NonNullable<AppDispatchPlatform['agents']> = {
    async draft(agent: DispatchAgent, text) {
      if (!text) throw new AppSendError('invalid', 'Nothing to compose: text is empty')
      const row = await locatePhoneDispatchAgent(agent.agent)
      if (!rowOpens(row.session)) throw new AppSendError('not-found', `${agent.agent} has no task composer on this phone`)
      await composeSessionDraft(row, `${text}\n`, true)
      return agent.agent
    },
    async tell(agent, text, how) {
      const row = await locatePhoneDispatchAgent(agent.agent)
      if (agent.named && grantedReach(capabilities, 'agents:control') !== 'all-machines' && row.session.spawnedByExtensionId !== app.extensionId) {
        throw new AppSendError('not-found', `${agent.agent} is not an agent this App started; agents:control:all-machines or the person's sheet pick reaches other agents`)
      }
      const receipt = await request(row.deviceId, { action: 'message', session_ids: [row.session.conversationId], text, ...how })
      return { agent: agent.agent, ...receipt }
    },
    async spawn(prompt, spawn, selectedDevice) {
      const { device, ...options } = spawn
      const deviceId = selectedDevice ?? (device !== undefined ? appDeviceId(device) : spawnOn)
      if (!deviceId || !visibleMachines(workspaceDevices(readCachedDevices()), (device) => isCloudComputer(device, null)).some((device) => device.device_id === deviceId && device.is_online)) throw new AppSendError('failed', 'No online computer is available to start this agent')
      const receipt = await request(deviceId, { action: 'spawn', prompt, spawn: options })
      return receipt.agentId
    },
  }
  return { agents, local, spawnOn, listAgents }
}

// Read the same list as the task tab, afresh for an App call: a just-started agent may precede its subscription push.
async function readPhoneDispatchDirectory() {
  const { fetchSessionsList } = await import('../session-watch/sessionpage-rpc')
  const answers = await Promise.all(workspaceDevices(readCachedDevices()).map(async ({ device_id: deviceId, label, is_online }) => {
    try {
      if (!is_online) throw new Error(`${label} is offline`)
      const { sessions } = await fetchSessionsList(deviceId)
      if (sessions.some(session => session.agent === undefined)) throw new Error(`${label} is too old to list its agents`)
      return { rows: sessions.map((session): ListedSession & { deviceId: string } => ({ session, deviceId, deviceLabel: label })) }
    } catch (cause) {
      return { failure: { deviceId, label, detail: cause instanceof Error ? cause.message : String(cause) } satisfies UnreachedMachine }
    }
  }))
  return { rows: answers.flatMap(answer => answer.rows ?? []), unreached: answers.flatMap(answer => answer.failure ? [answer.failure] : []) }
}

async function locatePhoneDispatchAgent(agent: string) {
  const { rows, unreached } = await readPhoneDispatchDirectory()
  const row = rows.find((one) => `user:${one.session.agent?.userId}` === agent)
  if (row) return row
  const unread = unreached.map(device => device.label)
  throw new AppSendError(unread.length ? 'failed' : 'not-found', `${agent} is not in your computers' current agent lists${unread.length ? ` (not read: ${unread.join(', ')})` : ''}`)
}

function viewsOf(rows: ListedSession[], extensionId: string, capabilities: readonly ExtensionCapability[]) {
  const visible = rows.filter(({ session }) => grantedReach(capabilities, 'agents:read') === 'all-machines' || session.spawnedByExtensionId === extensionId)
  const ids = new Map(visible.flatMap(({ session }) => session.agent ? [[session.conversationId, `user:${session.agent.userId}`] as const] : []))
  return visible.flatMap((row) => agentViewOf(row, ids, extensionId, null, accountProjectsStore.projectOfLocal(row.session.projectId, row.deviceId)?.chatId ?? null) ?? [])
}

/** Events observe the shell's existing directory, without opening another computer subscription. */
export function cachedPhoneAgents(extensionId: string, capabilities: readonly ExtensionCapability[]) {
  const devices = workspaceDevices(readCachedDevices())
  return viewsOf(directoryRows(devices, liveDeviceSessions()).map((row) => ({ ...row, deviceLabel: devices.find((device) => device.device_id === row.deviceId)?.label ?? null })), extensionId, capabilities)
}
