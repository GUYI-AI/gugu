import type { RpcRouter } from '@main/rpc'
import { observeHostClock } from './devices/hostClocks'
import type { RemoteLibraryTransport } from '@renderer/features/apps/apps-host'
import { SessionInputAdmissionError, sessionInputAdmission } from '@gugu/core/shared/sessionInputAdmission'
import { invokePhoneHost, localPhoneHostRoute } from '../mobile/local-agent/phoneHostRpc'
import { rendererLogger } from '@/lib/log'
import { FOLDED, type TimelinePages } from '@/components/session-watch/folded-pages'
import { devicesModel, readCachedDevices } from '@/store/devicesCache'
import { cloudComputer, cloudSnapshotOf } from '@/lib/cloudComputer'
import { remoteHostReachable } from '@/session/shared/remote-hosts'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { appCallWaitMs, type AppCallAction, type AppMessageAction, type AppMessageReceipt, type AppSpawnAction } from '@gugu/session-core/session-record/contract'
import { REMOTE_PROTOCOL_VERSION } from '@gugu/core/cloud/serverMachineHealth'
import { callDeviceRpc } from '@/lib/deviceRpc'
import { openPhoneSessionHostPipe } from '@/lib/remoteSessionHost'
import { machineClient, machineEventOn, machineLink } from '@renderer/lib/machine-clients'
import { desktopIpc } from '@/platform/desktopIpc'
import { SESSION_HOST_RPC } from '@/session/shared/lib/ipc/session-host-device-frames'
import { SESSION_SHELL_CHANNELS } from '@/session/shared/lib/ipc/shell-port'
import { createRPCClient } from '@/session/shared/lib/ipc/rpc'
import { rpcOn } from '@/session/renderer/lib/ipc'
import { thisDeviceId } from '@/store/thisDevice'
import { linkChangesOf } from '@renderer/lib/remote-sessions/session-list-sync'
import {
  createSessionHostClient,
  SESSION_HOST_CLIENT_HEARTBEAT_MS,
  type SessionHostClient,
} from '@/session/shared/lib/ipc/session-host-client'
import {
  sessionpageRecordStatusChannel,
  sessionpageSessionListChannel,
  sessionpageSessionTimelineChannel,
} from '@/session/shared/core/session-timeline/sessionTimelineEvents'
import type {
  LeanPage,
  SessionpageOpenedFileChunk,
  SessionpageOpenedFileReadRequest,
  SessionpageSessionRespondRequest,
  SessionpageSessionRespondResult,
  SessionpageSessionOptionsRequest,
  SessionpageSessionSetOptionRequest,
  SessionpageSessionReloadModelRequest,
  SessionpageRecordStatusEvent,
  SessionpageSessionsEvent,
  SessionpageSessionEvent,
  TimelineAfterResult,
  TimelineOlderResult,
  TimelineSnapshot,
  RecordCursor,
  SessionpageSessionCreateModels,
  SessionpageSessionCreateOptions,
  SessionpageSessionView,
  SessionpageSessionCancelResult,
  SessionpageSessionCreateRequest,
  SessionpageSessionCreateResult,
  SessionpageProjectSummary,
  SessionpageSessionSummary,
} from '@gugu/session-core/session-record/contract'
// ⚠️ 只能从 `/contract` 取,❌ 不许写成 `@gugu/session-core/session-record`:那个 barrel 会往下拖
// node:fs 与 better-sqlite3(宿主侧的记录源),浏览器里首屏直接白屏 —— 实测过一次。
import type { SessionpageSessionOptionsWithMenu } from '@main/core/session-timeline/session-model-menu'
import { i18n } from '@/i18n/runtime'
import { link } from '@/lib/connection/link'

/**
 * 手机 → 某台机器的会话页:与别的电脑同一条线(`taskhost.*` 窗口)、同一张有类型的路由表(`sessionTimeline.*`)。
 * 每台机器一条窗口,懒开;断了自己按退避重开(session-host-client)。推送按订阅号走,订阅跟着窗口生灭 ——
 * 窗口重开过就要重订(`onLinkChange` 报 open)。
 *
 * 读时间线一律带 `trim`:过长的工具内容在那台机器上就裁掉,手机不收整份。
 */
const log = rendererLogger('mobile/agent-watch')
const hosts = new Map<string, SessionHostClient>()

function reachable(deviceId: string): boolean {
  // This phone's own host is in this phone, network or not.
  if (localPhoneHostRoute(deviceId)) return true
  const device = readCachedDevices().find((row) => row.device_id === deviceId)
  // A one-moment decision outside rendering (is the link worth opening now).
  const snapshot = cloudSnapshotOf(cloudComputer.peek())
  const cloud = snapshot?.deviceId === deviceId ? snapshot.state : device?.cloud_computer
  // An empty/unfinished device directory is unknown, not proof of an offline host.
  return remoteHostReachable({
    isOnline: device?.is_online !== false,
    directTerminal: false,
    ...(cloud === 'awake' || cloud === 'asleep' || cloud === 'waking' ? { cloudComputer: cloud } : {}),
  })
}

function unreachableOnDesktop(deviceId: string): SessionpageRpcError {
  return new SessionpageRpcError('unreachable', translateSessionMessage('deviceScope.unreachable', { device: deviceId.slice(0, 8) }))
}

/**
 * A subscription on that machine's window. On the desktop the machine's client can be replaced (forgotten and taken
 * back): the subscription belongs to the machine and moves to its next client (`machineEventOn`, @@@machine-subscriptions).
 * The phone's window is this file's own and is never replaced.
 */
function hostEventOn(deviceId: string, channel: string, cb: (data: unknown) => void): () => void {
  if (desktopIpc()) {
    const off = machineEventOn(deviceId, channel, cb)
    if (!off) throw unreachableOnDesktop(deviceId)
    return off
  }
  return host(deviceId).api.eventOn(channel, cb)
}

/** That machine's link: on the desktop whichever client it has now (`machineLink`), on the phone this file's window. */
function hostLink(deviceId: string): ReturnType<typeof machineLink> {
  if (!desktopIpc()) return host(deviceId)
  if (!machineClient(deviceId)) throw unreachableOnDesktop(deviceId)
  return machineLink(deviceId)
}

/**
 * The window to that machine. On the desktop it is the machine's one session-host client (`machine-clients`), the one the
 * session page uses: one window per machine, ❌ a second one of these pages' own (both opened at start and both were
 * closed and reopened when the line moved to ssh). The phone keeps its own, over its pipe.
 */
function host(deviceId: string): SessionHostClient {
  if (desktopIpc()) {
    const shared = machineClient(deviceId)
    if (!shared) throw unreachableOnDesktop(deviceId)
    return shared
  }
  let client = hosts.get(deviceId)
  if (!client) {
    client = createSessionHostClient(openPhoneSessionHostPipe(deviceId, () => localPhoneHostRoute(deviceId)), {
      isReachable: () => reachable(deviceId),
      peerVersion: () => readCachedDevices().find(device => device.device_id === deviceId)?.capabilities?.app_version ?? null,
      subscribeReachability: (listener) => {
        const stopCloud = cloudComputer.subscribe([], () => listener())
        const stopDevices = devicesModel.subscribe([], () => listener())
        return () => { stopCloud(); stopDevices() }
      },
      subscribeEvents: true,
      heartbeatMs: SESSION_HOST_CLIENT_HEARTBEAT_MS,
      retryMaxMs: 60_000,
      warn: (message, detail) => log.warn({ machine: deviceId.slice(0, 8), ...detail }, message),
      // 连不上 / 太旧时界面摆出来的那句话:说哪台机器、哪一边旧,❌ 英文的传输层原文(与桌面 machine-clients 同一组文案)。
      messages: () => {
        const device = readCachedDevices().find((row) => row.device_id === deviceId)?.label ?? deviceId.slice(0, 8)
        const unreachable = translateSessionMessage('deviceScope.unreachable', { device })
        return {
          hostNotConnected: unreachable,
          hostConnectionLost: unreachable,
          hostUnreachable: unreachable,
          hostTooOld: translateSessionMessage('deviceScope.serverTooOld', { device }),
          clientTooOld: translateSessionMessage('deviceScope.thisTooOld', { device }),
        }
      },
    })
    hosts.set(deviceId, client)
  }
  return client
}

/** The version that machine's host said when its link opened (its hello, the first frame on it), or null while none is known. */
export function machineAppVersion(deviceId: string): string | null {
  return (desktopIpc() ? machineClient(deviceId) : hosts.get(deviceId))?.hello()?.appVersion ?? null
}

/*
 * 链路回来 / 人回到 App:没通着的窗口当场重开,❌ 等退避(断网期间一次次重连失败,退避已经攒到几十秒)。
 * 通着的不动:线死没死由 lib/connection 判,频道重新站住时死了的窗口自己会关。
 */
const reopenClosed = () => {
  for (const client of hosts.values()) if (client.state() !== 'open') client.reconnectNow({ automatic: true })
}
link.onBack(reopenClosed)
link.onReturn(reopenClosed)

function rpc(deviceId: string) {
  return createRPCClient<RpcRouter>((channel, ...args) => host(deviceId).api.invoke(channel, ...args))
}

/**
 * #7199 手机助理 App 问云电脑(读记忆、列已安排):同一条线、同一张路由表上的别的动词 —— 与桌面 `rpcOn` 一样的那组,
 * ❌ 为它另开协议。
 */
/** `local`: the session lives on this computer, so its own host answers over IPC (assistant task pane on the desktop). */
export function machineRpc(deviceId: string, local = false) {
  return local ? rpcOn(null) : rpc(deviceId)
}

/** A phone's task host, asked call by call: the desktop keeps no window to a phone. */
export function phoneRpc(deviceId: string) {
  return createRPCClient<RpcRouter>((channel, ...args) => invokePhoneHost(deviceId, channel, args))
}

/** Marketplace and task screens use the same authenticated phone pipe to the selected computer. */
export function phoneLibraryTransport(deviceId: string): RemoteLibraryTransport {
  return { rpc: machineRpc(deviceId), onEvent: (event, listener) => onMachineEvent(deviceId, event, listener) }
}

/**
 * 同一张路由表,一问一答、不等窗口(`taskhost.call`)。回前台补齐用它:离开超过宿主判窗口死的那 40 s,窗口要重开、
 * 重订,补齐那一问 ❌ 排在它后面(安卓实测回前台要多 1–2.5 s)。窗口照样在后台重开,推送仍只走窗口。
 */
function once(deviceId: string) {
  return createRPCClient<RpcRouter>(async (channel, ...args) => {
    if (!reachable(deviceId)) throw new SessionpageRpcError('unreachable', translateSessionMessage('deviceScope.unreachable', { device: deviceId.slice(0, 8) }))
    const sentAt = Date.now()
    const call = localPhoneHostRoute(deviceId)?.call ?? callDeviceRpc
    const reply = await call<{ value: unknown; protocol?: number; now?: number }>(deviceId, SESSION_HOST_RPC.call,
      { channel, args, protocol: REMOTE_PROTOCOL_VERSION }, { timeoutMs: 12_000 })
    observeHostClock(deviceId, reply.result?.now, sentAt, Date.now())
    if (reply.error) throw new SessionpageRpcError(reply.error.code, reply.error.message)
    return reply.result?.value
  })
}

/**
 * owner 10-16 An App page on the phone, in a session on this machine, has one of its calls that follow the session's
 * machine (its data folder, its program) done there — the cross-machine App call the desktop makes (`agentSession.app_call`,
 * one question and answer). The wait is the desktop's (`remoteActionTimeoutMs`): a program call, its program's own request
 * bound (60 s) and the way back; dispatch uses the same route with the desktop's wake/start waits. A machine too old to have it answers `unknown_method` / no handler.
 */
type PhoneAppAction = AppCallAction | AppMessageAction | AppSpawnAction
type PhoneAppAnswer<A> = A extends AppSpawnAction ? { agentId: string } : A extends AppMessageAction ? AppMessageReceipt : unknown

export async function appCallOn<A extends PhoneAppAction>(deviceId: string, caller: unknown, action: A): Promise<PhoneAppAnswer<A>> {
  const timeoutMs = action.action === 'app_call' ? appCallWaitMs(action) : action.action === 'spawn' ? 90_000 : 180_000
  const reply = await callDeviceRpc<{ value: PhoneAppAnswer<A> }>(deviceId, SESSION_HOST_RPC.call,
    { channel: `agentSession.${action.action}`, args: [caller, action], protocol: REMOTE_PROTOCOL_VERSION }, { timeoutMs })
  if (reply.error) throw new SessionpageRpcError(reply.error.code, reply.error.message)
  if (!reply.result && action.action !== 'app_call') throw new SessionpageRpcError('failed', 'The computer returned no dispatch receipt')
  return reply.result?.value as PhoneAppAnswer<A>
}

/** A push of that machine's on a channel of its own (e.g. `extensions.program.notified`), heard through its window. */
export function onMachineChannel(deviceId: string, channel: string, cb: (data: unknown) => void): () => void {
  return hostEventOn(deviceId, channel, cb)
}

export class SessionpageRpcError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'SessionpageRpcError'
    this.code = code
  }
}

/** 那台机器回的 `{ok:false, error}`:原文原样带出来(fail loud),由调用方决定怎么呈现。 */
async function value<T>(pending: Promise<{ ok: true; value: T } | { ok: false; error: { code: string; message: string } }>): Promise<T> {
  const result = await pending
  if (!result.ok) throw new SessionpageRpcError(result.error.code, result.error.message)
  return result.value
}

export function fetchSnapshot(deviceId: string, sessionId: string, limit?: number, lean?: LeanPage): Promise<TimelineSnapshot> {
  return value(rpc(deviceId).sessionTimeline.sessionSnapshot({ conversationId: sessionId, limit, trim: true, lean }))
}

// A phone can reconcile its cached cursor via a separate request while the window subscribes.
export const reconcileOnSubscribe = !desktopIpc()
/** Over a link pages come folded (`folded-pages`), and the copy read stays for the next visit. */
export const pages: TimelinePages = { lean: FOLDED }
export const keeps = true

/** 补齐:一问一答,不等窗口(见 `once`)。 */
export function fetchAfter(deviceId: string, sessionId: string, cursor: RecordCursor, lean?: LeanPage): Promise<TimelineAfterResult> {
  return value(once(deviceId).sessionTimeline.sessionAfter({ conversationId: sessionId, cursor, trim: true, terminalPatch: true, lean }))
}

export function fetchOlder(deviceId: string, sessionId: string, beforeTurnId: string, limit?: number, lean?: LeanPage, until?: string): Promise<TimelineOlderResult> {
  return value(rpc(deviceId).sessionTimeline.sessionOlder({ conversationId: sessionId, beforeTurnId, limit, trim: true, lean, until }))
}

export function subscribeSession(deviceId: string, sessionId: string, subscriptionId: string, cursor: RecordCursor | null, lean?: LeanPage) {
  return value(rpc(deviceId).sessionTimeline.sessionSubscribe({ conversationId: sessionId, subscriptionId, cursor, trim: true, terminalPatch: true, lean }))
}

export function unsubscribeSession(deviceId: string, subscriptionId: string): Promise<unknown> {
  return rpc(deviceId).sessionTimeline.sessionUnsubscribe({ subscriptionId })
}

export function sendSessionText(deviceId: string, sessionId: string, text: string) {
  return sendSessionInput(deviceId, { conversationId: sessionId, text })
}

/** One input to a session on that machine, as its host takes it (`SessionpageSessionSendRequest`). */
export async function sendSessionInput(deviceId: string, request: import('@gugu/session-core/session-record/contract').SessionpageSessionSendRequest) {
  const result = await rpc(deviceId).sessionTimeline.sessionSend(request)
  if (!result.ok) throw new SessionInputAdmissionError(result.error.message, sessionInputAdmission(result.error), result.error.code)
  const receipt = result.value
  const { clientMessageId } = request
  if (clientMessageId && receipt.clientMessageId !== clientMessageId) throw new Error(i18n.t('composer.sessionInput.notConfirmed', { ns: 'messaging' }))
  return receipt
}

/** 附件卡(#7193):这条会话打开给人看的那份文件,读一段(那台机器核对它真的打开过)。 */
export function readOpenedFileChunk(deviceId: string, request: SessionpageOpenedFileReadRequest): Promise<SessionpageOpenedFileChunk> {
  return value(rpc(deviceId).sessionTimeline.sessionOpenedFileRead(request))
}

/** 停掉正在飞的一轮。受理即返回,停没停下来看时间线。 */
export function cancelSessionTurn(deviceId: string, sessionId: string, turnId?: string): Promise<SessionpageSessionCancelResult> {
  return value(rpc(deviceId).sessionTimeline.sessionCancel({ conversationId: sessionId, ...(turnId !== undefined && { turnId }) }))
}

/**
 * 运行时说还在跑的后台命令(#6582 的筛子,`null` = 那台机器的运行时没报这一格、不筛)。
 * 老版本电脑没有这条路由 ⇒ 抛;调用方当作「不知道」(不筛、没有停止键),同桌面遇到旧运行时。
 */
export function fetchBackgroundTasks(deviceId: string, sessionId: string): Promise<{ runningCommandTaskIds: string[] | null }> {
  return value(rpc(deviceId).sessionTimeline.sessionBackgroundTasks({ conversationId: sessionId }))
}

/** 停一个后台任务:命令给 asyncTaskId,子智能体给派它的 tool_use id(同桌面那一行的停止键)。 */
export function stopBackgroundTask(deviceId: string, sessionId: string, stopId: string): Promise<{ stopped: true }> {
  return value(rpc(deviceId).sessionTimeline.sessionStopBackgroundTask({ conversationId: sessionId, stopId }))
}

/** 重命名 / 置顶 / 归档(桌面侧栏同三条)。 */
export function updateSession(
  deviceId: string,
  input: { conversationId: string; title?: string; pinned?: boolean; archived?: true },
): Promise<{ title: string; isPinned: boolean; archived: boolean }> {
  return value(rpc(deviceId).sessionTimeline.sessionUpdate(input))
}

/**
 * @@@one-door - Answer a settlement (a card's question, an App install) in a session of `deviceId`, wherever that is.
 * The caller names the machine, never the pipe: this computer is told apart here and answered over IPC (no host link
 * reaches oneself), any other machine over its host link (`machineRpc`). On the phone the host link already routes this
 * phone to its own host (`localPhoneHostRoute`).
 */
export async function respondToSettlement(deviceId: string, input: SessionpageSessionRespondRequest): Promise<SessionpageSessionRespondResult> {
  return value(machineRpc(deviceId, await isThisComputer(deviceId)).sessionTimeline.sessionRespond(input))
}

/** Whether `deviceId` is this desktop. Before this computer knows its own id, saying "not this one" would send the answer
 *  to an unreachable host link and blame the machine, so that is refused in its own words. */
async function isThisComputer(deviceId: string): Promise<boolean> {
  if (!desktopIpc()) return false
  const here = await thisDeviceId.fetch()
  if (!here) throw new Error('This computer has not finished identifying itself yet, so the answer was not sent. Try again in a moment.')
  return deviceId === here
}

/** 这条会话订阅的推送(只有这个订阅号的:事件 topic 就是它)。 */
export function subscribeSessionEvents(deviceId: string, subscriptionId: string, onResult: (result: TimelineAfterResult) => void): () => void {
  return hostEventOn(deviceId, `${sessionpageSessionTimelineChannel.name}.${subscriptionId}`, (event) =>
    onResult((event as SessionpageSessionEvent).result))
}

/** The host ended this subscription (it could not read on) and says why. */
export function subscribeSessionErrors(deviceId: string, subscriptionId: string, onError: (error: unknown) => void): () => void {
  return hostEventOn(deviceId, `${sessionpageRecordStatusChannel.name}.${subscriptionId}`, (event) => {
    const { error } = event as SessionpageRecordStatusEvent
    if (error) onError(Object.assign(new Error(error.message), { code: error.code }))
  })
}

export function fetchSessionOptions(deviceId: string, sessionId: string, phoneHost = false, options?: Omit<SessionpageSessionOptionsRequest, 'conversationId'>): Promise<SessionpageSessionOptionsWithMenu> {
  const input = { conversationId: sessionId, ...options }
  if (phoneHost) return invokePhoneHost(deviceId, 'sessionTimeline.sessionOptions', [input])
  return value(rpc(deviceId).sessionTimeline.sessionOptions(input))
}

export function setSessionOption(deviceId: string, input: SessionpageSessionSetOptionRequest, phoneHost = false): Promise<SessionpageSessionOptionsWithMenu> {
  if (phoneHost) return invokePhoneHost(deviceId, 'sessionTimeline.sessionSetOption', [input])
  return value(rpc(deviceId).sessionTimeline.sessionSetOption(input))
}

export function reloadSessionModel(deviceId: string, input: SessionpageSessionReloadModelRequest, phoneHost = false): Promise<SessionpageSessionOptionsWithMenu> {
  if (phoneHost) return invokePhoneHost(deviceId, 'sessionTimeline.sessionReloadModel', [input])
  return value(rpc(deviceId).sessionTimeline.sessionReloadModel(input))
}

/** 新建会话前先问那台机器:有哪些项目、装了哪几家 harness。 */
export function fetchCreateOptions(deviceId: string): Promise<SessionpageSessionCreateOptions> {
  return value(rpc(deviceId).sessionTimeline.sessionCreateOptions())
}

/** 选定 harness 在那台机器上能跑哪些模型。`sessionView` 给 null = 那台电脑按自己的「终端」开关定。 */
export function fetchCreateModels(
  deviceId: string,
  harness: string,
  sessionView: SessionpageSessionView | null,
  model: string | null,
): Promise<SessionpageSessionCreateModels> {
  return value(rpc(deviceId).sessionTimeline.sessionCreateModels({
    harness,
    ...(sessionView ? { sessionView } : {}),
    ...(model ? { model } : {}),
  }))
}

/** **在那台机器上开一条新会话。**只在用户点了发送之后调 —— 它会在对方机器上起一个 agent 进程。 */
export function createSession(deviceId: string, request: SessionpageSessionCreateRequest): Promise<SessionpageSessionCreateResult> {
  return value(rpc(deviceId).sessionTimeline.sessionCreate(request))
}

/**
 * The chat of a session's agent with its owner (its DM) on that machine, made when there is none: where the person's
 * files for that session go. The same door the desktop's own task page asks (`ensureAgentAddress`).
 */
export async function ensureAgentChatOn(deviceId: string, input: { projectId: string; sessionId: string }): Promise<string> {
  const address = await host(deviceId).api.invoke(SESSION_SHELL_CHANNELS.ensureAgentAddress, input) as { chatId?: unknown } | null
  if (typeof address?.chatId !== 'string' || !address.chatId) throw new SessionpageRpcError('failed', 'The agent chat of this session is not available')
  return address.chatId
}

/** A fresh read of the same per-computer list, e.g. an App looking up the agent it just started. */
export function fetchSessionsList(deviceId: string) {
  return once(deviceId).sessionTimeline.sessionsList()
}

export function fetchPhoneSessions(deviceId: string): Promise<{ projects: SessionpageProjectSummary[]; sessions: SessionpageSessionSummary[] }> {
  return invokePhoneHost(deviceId, 'sessionTimeline.sessionsList', [])
}

export function cancelPhoneSessionTurn(deviceId: string, sessionId: string): Promise<{ cancelled: boolean }> {
  return invokePhoneHost(deviceId, 'sessionTimeline.sessionCancel', [{ conversationId: sessionId }])
}

export function fetchPhoneCreateOptions(deviceId: string): Promise<SessionpageSessionCreateOptions> {
  return invokePhoneHost(deviceId, 'sessionTimeline.sessionCreateOptions', [])
}

export function fetchPhoneCreateModels(deviceId: string, harness: string, sessionView: SessionpageSessionView | null, model: string | null): Promise<SessionpageSessionCreateModels> {
  return invokePhoneHost(deviceId, 'sessionTimeline.sessionCreateModels', [{ harness, ...(sessionView ? { sessionView } : {}), ...(model ? { model } : {}) }])
}

export function createPhoneSession(deviceId: string, request: SessionpageSessionCreateRequest): Promise<SessionpageSessionCreateResult> {
  return invokePhoneHost(deviceId, 'sessionTimeline.sessionCreate', [request], request.clientRequestId)
}

export function subscribeSessionsList(deviceId: string, subscriptionId: string): Promise<unknown> {
  return value(rpc(deviceId).sessionTimeline.sessionsSubscribe({ subscriptionId }))
}

export function unsubscribeSessionsList(deviceId: string, subscriptionId: string): Promise<unknown> {
  return rpc(deviceId).sessionTimeline.sessionsUnsubscribe({ subscriptionId })
}

/** 这条列表订阅的推送:订上那一刻一份整的,之后只有变了的行(合并见 applySessionListEvent)。 */
export function subscribeSessionsListEvents(
  deviceId: string,
  subscriptionId: string,
  onEvent: (event: SessionpageSessionsEvent) => void,
): () => void {
  return hostEventOn(deviceId, `${sessionpageSessionListChannel.name}.${subscriptionId}`, (event) =>
    onEvent(event as SessionpageSessionsEvent))
}

/**
 * 到那台机器的窗口通过一次之后:断了报 false,又通了报 true。又通 = 那台机器已经拆了上一条窗口上的订阅
 * (订阅跟着窗口生灭),调用方要重订、补齐。广播丢了一批推送也走这里:收帧有缺口时后面的帧(连心跳)都卡在
 * 缺口后面,看门狗认出静默就关掉重开。第一次就接通不报 —— 那时调用方正在订;开线失败过(落回 closed)再接通要报:
 * 调用方那时发的问已随失败的那次落空,❌ 让它等自己的退避(冷启动实撞:晚 5 s)。
 */
export function onLinkChange(deviceId: string, cb: (open: boolean) => void): () => void {
  return linkChangesOf(hostLink(deviceId), cb)
}

/**
 * 那台机器主进程推的一种不带 topic 的事件(GitHub 设备码等,手机连接应用页要听它),订在同一条窗口上;返回退订。
 * 先订、再发起会推它的那一问:❌ 反过来 —— 推送比订阅先到就丢了。
 */
export function onMachineEvent<T>(deviceId: string, event: { name: string; _data?: T }, cb: (data: T) => void): () => void {
  return hostEventOn(deviceId, event.name, (data) => cb(data as T))
}

export function changeSessionQueue(deviceId: string, conversationId: string, action: import('@gugu/session-core/session-record/contract').SessionpageQueueAction, phoneHost = false): Promise<null> {
  if (phoneHost) return invokePhoneHost(deviceId, 'sessionTimeline.sessionQueue', [{ conversationId, action }])
  return value(rpc(deviceId).sessionTimeline.sessionQueue({ conversationId, action }))
}
