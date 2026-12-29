// The local session action dispatcher, split out of main.ts: the one host entry for an agent's session_* /
// device_* / group_folder_* / ask_user / activity_list actions on this machine.
import { canonicalPath } from '@gugu/session-core/files'
import { requireRuntimeAuth, resolveGuguHome, type RuntimeAuth, type RuntimeAuthProvider } from '@gugu/core'
import type { DeviceActionCaller } from '@gugu/core/cloud/deviceActionCaller'
import type { RemoteSessionCaller } from '@gugu/session-core/session-record/contract'
import { displayStatus } from '@shared/core/sessions/session-life'
import { askForCapability } from './device-actions/capability-ask'
import type { DeviceActionsRuntime } from './device-actions/runtime'
import { createLogger } from './lib/logger'
import { SANDBOX_SAME_FOLDER, sessionSandbox } from './foundation/session-sandbox'
import type { EmdashSessionStartInfo as EmdashStartInfo } from './sessionpage/host-api/session-state'
import type { SessionpageLocalDeliveryRouter } from './sessionpage/session-injection'
import { withSessionQuestionCard } from './sessionpage/question-card-store'
import type { LocalSessionPeer } from './sessionpage/emdash-agent-registry'
import type { resolveSessionpageSenderBinding } from './sessionpage/session-addressing'
import { agentStatusFeed } from './sessionpage/agent-status-feed'
import { listGroupMountCounts, listMyMounts, mountGroupFolder, unmountGroupFolder, type GroupMountCountsRpcClient, type GroupMountsRpcClient } from '@gugu/core/cloud/groupMounts'
import { makeChatClient, makeIdentityClient } from './supabase'
import { receivePhoneDeviceFile } from './phone-device-file'
import type { CrossMachineSessions } from './cross-machine-sessions'
import type { SessionAction } from './sessionpage/emdash-main-bridge'
import { createActivitySummaryQuery } from './activity-summary-query'
import { hoistDevicePictures } from './device-action-results'
import { homePath } from '@gugu/core/local/state/localData'

type EmdashBridgeModule = typeof import('./sessionpage/emdash-main-bridge')
// The PTY caller has the start info's addresses before it has a lifecycle.
type LocalSessionBridgeContext = Omit<EmdashStartInfo, 'lifecycle'> & { executionSelf?: false }

type LocalSessionActionDispatcher = (
  auth: RuntimeAuth,
  context: LocalSessionBridgeContext,
  action: unknown,
  signal: AbortSignal,
) => Promise<unknown>

export function createLocalSessionActionPort() {
  let dispatch: LocalSessionActionDispatcher | null = null

  const run: LocalSessionActionDispatcher = (auth, context, action, signal) => {
    if (!dispatch) throw new Error('local session actions are unavailable')
    return dispatch(auth, context, action, signal)
  }

  return { run, set(value: LocalSessionActionDispatcher | null) { dispatch = value } }
}

/** What the dispatcher reads from main.ts and from app.whenReady's `if (emdash)` block. */
export interface LocalSessionActionDispatcherDeps {
  /** The callback's `const emdash`, loaded before this point and never reassigned. */
  emdash: EmdashBridgeModule
  /** main.ts `let authProvider`: read each time an owner notification is verified, as before. */
  authProvider: () => RuntimeAuthProvider | null
  /** The callback's local helpers declared above the assignment. */
  senderBinding: (context: LocalSessionBridgeContext, ownerUserId: string | null) => ReturnType<typeof resolveSessionpageSenderBinding>
  remoteCaller: (auth: RuntimeAuth, context: LocalSessionBridgeContext) => Promise<RemoteSessionCaller>
  resolvePrefixes: (
    input: { sessionIds: string[]; agentIds: string[] },
    signal?: AbortSignal,
  ) => ReturnType<CrossMachineSessions['resolveIdPrefixes']>
  unifiedSessionMessage: (
    auth: RuntimeAuth,
    context: LocalSessionBridgeContext,
    record: Record<string, unknown>,
    signal: AbortSignal,
  ) => Promise<unknown>
  /** main.ts function declarations. */
  crossMachine: () => CrossMachineSessions
  deviceActionCaller: () => DeviceActionCaller
  deviceActionsRuntime: () => DeviceActionsRuntime
  getSessionpageLocalDelivery: () => SessionpageLocalDeliveryRouter
  localSessionPeers: (emdash: EmdashBridgeModule, auth: RuntimeAuth, sessionId?: string) => Promise<LocalSessionPeer[]>
}

export function createLocalSessionActionDispatcher(deps: LocalSessionActionDispatcherDeps): LocalSessionActionDispatcher {
  const {
    emdash, senderBinding, remoteCaller, resolvePrefixes, unifiedSessionMessage,
    crossMachine, deviceActionCaller, deviceActionsRuntime, getSessionpageLocalDelivery, localSessionPeers,
  } = deps
  const listActivity = createActivitySummaryQuery()
  return async (auth, context, action, signal) => {
    signal.throwIfAborted()
    if (!action || typeof action !== 'object') {
      // 宿主转发的是不透明的 IPC 输入;形状由 runSessionAction 自己按 action 判别式分派、不认识即抛。
      return emdash.runSessionAction(context, action as SessionAction, signal)
    }
    let record = action as Record<string, unknown>
    if (record.action === 'current-owner-panel-input') {
      // The native context stamps sessionId independently of any tool argument.
      return emdash.readCurrentOwnerPanelInput(context.sessionId, auth.userId)
    }
    if (record.action === 'owner-notify') {
      const input = record as unknown as Parameters<typeof emdash.commitOwnerNotification>[1]
      const verify = async () => {
        const authProvider = deps.authProvider()
        if (!authProvider) throw new Error('owner notification runtime auth is unavailable')
        const current = await requireRuntimeAuth(authProvider, 'owner notification commit')
        if (current.userId !== auth.userId) throw new Error('owner notification account changed')
        const binding = await senderBinding(context, auth.userId)
        if (binding.guguAgentUserId !== input.agent_user_id) throw new Error('owner notification sender is not bound to this native session')
      }
      await verify()
      return emdash.commitOwnerNotification(context, input, verify, signal)
    }
    if (record.action === 'devices') return crossMachine().listDeviceRows()
    // A group's folders are the account's mounts: one RPC each, wherever the folder is (`device` names it, never where to run).
    if (record.action === 'group_folder_list' || record.action === 'group_folder_add' || record.action === 'group_folder_remove') {
      return runGroupFolderAction(auth, record, crossMachine())
    }
    if (record.action === 'activity_list') {
      const caller = await remoteCaller(auth, context)
      return listActivity(record, { scope: `${auth.userId}:${context.sessionId}`,
        devices: () => crossMachine().activityDevices(),
        query: (device, query, stepSignal) => device.this_machine
          ? emdash.runSessionAction(context, { action: 'activity_list', ...query }, stepSignal)
          : crossMachine().runOnDevice(device.device_id, caller, { action: 'activity_list', ...query }, stepSignal),
      }, signal)
    }
    // gugu-dev#181 ⑨ 问自群里的那一句,问题卡也进那个群(question-card.ts)。
    if (record.action === 'ask_user') {
      const asked = await emdash.runSessionAction(context, record as SessionAction, signal)
      return withSessionQuestionCard(context.sessionId, { auth, caller: await remoteCaller(auth, context), projectId: context.projectId, asked, questions: record.questions })
    }
    // #7199 第二步:列我的设备与它们的动作 / 调某台设备的某个动作(`device` 是目标,❌ 当成「在那台机器上做」转发)。
    if (record.action === 'device_actions') {
      const device = typeof record.device === 'string' ? record.device : undefined
      const filter = {
        ...(typeof record.group === 'string' && record.group ? { group: record.group } : {}),
        ...(typeof record.name === 'string' && record.name ? { name: record.name } : {}),
      }
      const devices = await deviceActionCaller().describe(device, filter)
      if (!device) return { devices, next: 'Call device_actions with device:<id> to see each action of that device, then with group or name for the description and input_schema before device_call.' }
      if (!filter.group && !filter.name) return { devices, next: 'Call device_actions with this device and group:<group> (or name:<action>) for the description and input_schema before device_call.' }
      return { devices }
    }
    if (record.action === 'device_call') {
      // 谁调的:只用于那台设备「最近调用」里给人看,查不到就不带(❌ 为它拦下动作)。
      const who = await remoteCaller(auth, context).catch((error: unknown) => {
        createLogger('device-actions').warn({ err: error instanceof Error ? error.message : String(error) }, 'device_call caller identity unavailable')
        return null
      })
      const args = record.args && typeof record.args === 'object' ? record.args as Record<string, unknown> : {}
      const phoneFile = record.name === 'recordings.read' || record.name === 'photos.read'
      const call = {
        deviceId: String(record.device ?? ''),
        action: String(record.name ?? ''),
        ...(typeof record.timeout_ms === 'number' ? { timeoutMs: record.timeout_ms } : {}),
        ...(who ? { caller: { ...(who.agentUserId ? { agent_user_id: who.agentUserId } : {}), ...(who.name ? { name: who.name } : {}) } } : {}),
        signal,
      }
      const result = await deviceActionCaller().call({
        ...call,
        args: { ...args, ...(phoneFile ? { _phone_file_transport: 1 } : {}) },
        // A grant is requested here only for an action that runs on this computer.
        askGrant: () => askForCapability({ sessionId: context.sessionId, action: call.action, requester: { name: who?.name ?? 'Agent', agentUserId: who?.agentUserId ?? null }, runtime: deviceActionsRuntime(), signal }),
      })
      if (phoneFile) return hoistDevicePictures(await receivePhoneDeviceFile({
        first: result, args, signal,
        root: homePath(resolveGuguHome(process.env), 'device-reads', context.sessionId),
        read: next => deviceActionCaller().call({ ...call, args: { ...next, _phone_file_transport: 1 } }),
      }))
      return hoistDevicePictures(result)
    }
    // A session named by a prefix is its full id before anything routes on it (a full id returns at once, unlisted).
    for (const field of ['session_id', 'parent_session_id'] as const) {
      const id = record[field]
      if (typeof id === 'string') record = { ...record, [field]: (await resolvePrefixes({ sessionIds: [id], agentIds: [] }, signal)).sessions.get(id) ?? id }
    }
    // `device`:还没有地址的动作在那台机器上做。
    if (typeof record.device === 'string') {
      const { device, ...rest } = record
      if (!(await crossMachine().isThisDevice(device as string))) {
        if (rest.action === 'spawn' && sessionSandbox(context.sessionId)) throw new Error(SANDBOX_SAME_FOLDER)
        const caller = await remoteCaller(auth, context)
        // The other computer asks its own switch too; a server nobody has the screen of leaves it to this one.
        if (rest.action === 'spawn') await emdash.assertTerminalModeAllowed((rest.transport ?? caller.transport) as typeof caller.transport)
        return crossMachine().runOnDevice(device as string, caller, rest as { action: string }, signal)
      }
      record = rest
    }
    if (record.action === 'peers') return localSessionPeers(emdash, auth)
    // 名录类工具给 agent 行带状态:跑在这台机器上的那些,读宿主按 agent 的状态流(咕咕一侧读会话页状态的唯一入口);
    // 不在流里的由调用方去问云端 presence。
    if (record.action === 'agent-status') {
      const ids = Array.isArray(record.agentUserIds) ? record.agentUserIds.filter((id): id is string => typeof id === 'string') : []
      return ids.flatMap<{ agentUserId: string; status: string | null; detail: string | null }>((agentUserId) => {
        const entry = agentStatusFeed.get(agentUserId)
        const archived = getSessionpageLocalDelivery().sessionArchivalForAgent(agentUserId)?.archivedAt
        // A session-life session composes its lifecycle first, the same displayStatus as session_get and the pill.
        const status = entry?.life ? displayStatus(entry.life, entry.reading?.status ?? null) : entry?.reading?.status ?? null
        return archived ? [{ agentUserId, status: 'archived', detail: null }] : entry ? [{ agentUserId, status, detail: entry.reading?.detail ?? null }] : []
      })
    }
    if (record.action === 'message') return unifiedSessionMessage(auth, context, record, signal)
    // `session:<id>` 是账号级的地址:本机库里没有就在别的机器上。
    const sessionId = typeof record.session_id === 'string' ? record.session_id : undefined
    const elsewhere = sessionId !== undefined && !(await emdash.localSessionIds([sessionId])).length
    if (record.action === 'children') {
      if (elsewhere) await crossMachine().deviceOfSession(sessionId, await remoteCaller(auth, context), signal)
      const local = await emdash.runSessionAction(context, record as SessionAction, signal)
      return crossMachine().withRemoteChildren(local, sessionId, () => remoteCaller(auth, context), signal, record.metadata_only === true)
    }
    if (['get', 'stop', 'archive', 'set_parent', 'schedule_list', 'schedule_cancel'].includes(String(record.action)) && elsewhere) {
      return crossMachine().runOnSession(sessionId, await remoteCaller(auth, context), record as { action: string }, signal)
    }
    return emdash.runSessionAction(context, record as SessionAction, signal)
  }
}

/** group_folder_*: my mounts on a group (and every member's count), or one mount added / removed on one of my devices. */
async function runGroupFolderAction(auth: RuntimeAuth, record: Record<string, unknown>, machines: CrossMachineSessions): Promise<unknown> {
  const chatId = String(record.group_id ?? '')
  const identity = makeIdentityClient(auth.accessToken) as unknown as GroupMountsRpcClient
  const devices = await machines.devices()
  if (record.action === 'group_folder_list') {
    const [mounts, counts] = await Promise.all([
      listMyMounts(identity),
      listGroupMountCounts(makeChatClient(auth.accessToken) as unknown as GroupMountCountsRpcClient, chatId),
    ])
    const labels = new Map(devices.map((device) => [device.deviceId, device.label]))
    return {
      folders: mounts.filter((mount) => mount.chatId === chatId)
        .map((mount) => ({ device_id: mount.deviceId, device_label: labels.get(mount.deviceId) ?? null, path: mount.path })),
      members: counts.map((count) => ({ user_id: count.userId, folder_count: count.folderCount })),
    }
  }
  const deviceId = typeof record.device === 'string' ? record.device : (await machines.thisDevice()).deviceId
  if (!devices.some((device) => device.deviceId === deviceId)) throw new Error(`device:${deviceId} is not one of your devices; session_devices lists them`)
  const named = String(record.path ?? '')
  // A mount is written in the spelling its machine writes projects in (`@@@canonical-path`), or the Folders page draws the
  // folder twice. Removing takes the path as stored: a mount from before this rule keeps its old spelling.
  const path = record.action !== 'group_folder_add' ? named
    : await machines.isThisDevice(deviceId) ? canonicalPath(named)
      : await machines.folderOnDevice(deviceId, named)
  const place = { deviceId, chatId, path }
  const changed = record.action === 'group_folder_add' ? await mountGroupFolder(identity, place) : await unmountGroupFolder(identity, place)
  return { group_id: chatId, device_id: deviceId, path: place.path, changed }
}
