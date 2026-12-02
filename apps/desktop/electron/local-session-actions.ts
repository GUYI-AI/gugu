// The local session action dispatcher, split out of main.ts: the one host entry for an agent's session_* /
// device_* / project_* / ask_user / activity_list actions on this machine.
import { join } from 'path'
import { requireRuntimeAuth, resolveGuguHome, type RuntimeAuth, type RuntimeAuthProvider } from '@gugu/core'
import type { DeviceActionCaller } from '@gugu/core/cloud/deviceActionCaller'
import type { RemoteSessionCaller } from '@gugu/session-core/session-record/contract'
import { displayStatus } from '@shared/core/sessions/session-life'
import { askForCapability } from './device-actions/capability-ask'
import type { DeviceActionsRuntime } from './device-actions/runtime'
import { createLogger } from './lib/logger'
import { linkProjectDevice } from './sessionpage/host-api/projects'
import type { EmdashSessionStartInfo as EmdashStartInfo } from './sessionpage/host-api/session-state'
import type { SessionpageLocalDeliveryRouter } from './sessionpage/session-injection'
import { withSessionQuestionCard } from './sessionpage/question-card-store'
import type { LocalSessionPeer } from './sessionpage/emdash-agent-registry'
import type { resolveSessionpageSenderBinding } from './sessionpage/session-addressing'
import { agentStatusFeed } from './sessionpage/agent-status-feed'
import { ensureProjectNoticeAccess } from './sessionpage/sessionpage-project-group-binding'
import { prepareProjectAgentNotice } from './sessionpage/project-agent-notice'
import { receivePhoneDeviceFile } from './phone-device-file'
import type { CrossMachineSessions } from './cross-machine-sessions'
import type { SessionAction } from './sessionpage/emdash-main-bridge'
import { createActivitySummaryQuery } from './activity-summary-query'
import { hoistDevicePictures } from './device-action-results'

type EmdashBridgeModule = typeof import('./sessionpage/emdash-main-bridge')
// The PTY caller has the start info's addresses before it has a lifecycle.
type LocalSessionBridgeContext = Omit<EmdashStartInfo, 'lifecycle'>

export type LocalSessionActionDispatcher = (
  auth: RuntimeAuth,
  context: LocalSessionBridgeContext,
  action: unknown,
  signal: AbortSignal,
) => Promise<unknown>

export function createLocalSessionActionPort() {
  let dispatch: LocalSessionActionDispatcher | null = null

  function set(value: LocalSessionActionDispatcher | null): void {
    dispatch = value
  }

  const run: LocalSessionActionDispatcher = (auth, context, action, signal) => {
    if (!dispatch) throw new Error('local session actions are unavailable')
    return dispatch(auth, context, action, signal)
  }

  return { run, set }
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
    const projectResult = (result: unknown) => typeof record.action === 'string' && record.action.startsWith('project_')
      ? prepareProjectAgentNotice(result, {
        agentUserId: () => senderBinding(context, auth.userId).then((binding) => binding.guguAgentUserId),
        ensureAccess: (agent, project) => ensureProjectNoticeAccess(auth, agent, project, { founding: record.action === 'project_create' }),
      })
      : result
    if (record.action === 'devices') return crossMachine().listDeviceRows()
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
      const call = {
        device: String(record.device ?? ''),
        name: String(record.name ?? ''),
        args: { ...(record.args && typeof record.args === 'object' ? record.args as Record<string, unknown> : {}), ...((record.name === 'recordings.read' || record.name === 'photos.read') ? { _phone_file_transport: 1 } : {}) },
      }
      const caller = who ? { ...(who.agentUserId ? { agent_user_id: who.agentUserId } : {}), ...(who.name ? { name: who.name } : {}) } : undefined
      const result = await deviceActionCaller().call({
        deviceId: call.device,
        action: call.name,
        args: call.args,
        ...(typeof record.timeout_ms === 'number' ? { timeoutMs: record.timeout_ms } : {}),
        ...(caller ? { caller } : {}),
        signal,
        // Only this computer's actions are called (device_scope_mismatch otherwise): what it lacks is asked here.
        askGrant: () => askForCapability({ sessionId: context.sessionId, action: call.name, requester: { name: who?.name ?? 'Agent', agentUserId: who?.agentUserId ?? null }, runtime: deviceActionsRuntime(), signal }),
      })
      if (record.name === 'recordings.read' || record.name === 'photos.read') {
        const args = record.args && typeof record.args === 'object' ? record.args as Record<string, unknown> : {}
        const transfer = await receivePhoneDeviceFile({
          first: result,
          args,
          root: join(resolveGuguHome(process.env), 'device-reads', context.sessionId),
          signal,
          read: (next) => deviceActionCaller().call({
            deviceId: String(record.device ?? ''), action: String(record.name), args: { ...next, _phone_file_transport: 1 },
            ...(typeof record.timeout_ms === 'number' ? { timeoutMs: record.timeout_ms } : {}),
            ...(who ? { caller: { ...(who.agentUserId ? { agent_user_id: who.agentUserId } : {}), ...(who.name ? { name: who.name } : {}) } } : {}),
            signal,
          }),
        })
        return hoistDevicePictures(transfer)
      }
      return hoistDevicePictures(result)
    }
    if (record.action === 'project_add_device') {
      const caller = await remoteCaller(auth, context)
      const onDevice = async (device: string | undefined, step: Record<string, unknown>) =>
        device && !(await crossMachine().isThisDevice(device))
          ? crossMachine().runOnDevice(device, caller, step as { action: string }, signal)
          : emdash.runSessionAction(context, step as SessionAction, signal)
      if (typeof record.project_id === 'string' && typeof record.target_device === 'string' && typeof record.path === 'string') {
        return projectResult(await onDevice(record.target_device, {
          action: 'project_bind_folder',
          chat_id: record.project_id,
          name: record.path.split(/[\\/]/).filter(Boolean).at(-1) ?? record.project_id,
          path: record.path,
          merge_existing: record.merge_existing,
        }))
      }
      return projectResult(await linkProjectDevice(record as unknown as Parameters<typeof linkProjectDevice>[0], onDevice))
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
        return projectResult(await crossMachine().runOnDevice(device as string, await remoteCaller(auth, context), rest as { action: string }, signal))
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
    return projectResult(await emdash.runSessionAction(context, record as SessionAction, signal))
  }
}
