import { serverNow } from '../shared/serverClock'
import { bindBackendProbe, noteBackendAnswer } from './backendReachability'
import {
  createAgentRuntimeStateReporter,
  DeviceCapabilityTimeoutError,
  DEVICE_COMMAND_DRAIN_RETRY_INTERVAL_MS,
  DEVICE_SUPERVISE_INTERVAL_MS,
  DEVICE_HEARTBEAT_INTERVAL_MS,
  resolveLocalDeviceId,
  runDeviceRuntimeTick,
  markDeviceOffline,
  syncDeviceHeartbeat,
  cleanupLegacyDeviceRows,
  type AgentRuntimeStateRpcClient,
  type DeviceCapabilitiesSource,
  type DeviceSessionDigestSource,
  type DeviceActionsSource,
  type DeviceIdCacheWriter,
  type DeviceHeartbeatOptions,
  type DeviceMachineIdentifier,
  type DeviceRuntimeTickResult as CoreDeviceRuntimeTickResult,
  type DeviceHeartbeatTableClient
} from './deviceRuntime'
import {
  readLiveDeviceRuntimeInstanceIds,
  reportRuntimeInstanceHeartbeat,
  retireRuntimeInstance,
  type DeviceCommandTableClient,
  type ProcessDeviceCommandResult,
  RUNTIME_INSTANCE_STALE_MS,
  type RuntimeInstanceHeartbeatReading,
} from './deviceCommands'
import {
  RuntimeAuthExpiredError,
  type RuntimeAuth,
  type RuntimeAuthProvider
} from './runtimeAuthProvider'
import { listAgents, removeAgents, type LocalAgentRecord } from '../local/state/agents'
import { CLOUD_AGENT_TYPE } from '../agentTypes'
import {
  clearLocalAgentRuntimesForOwnerChange,
  pruneStaleGuestRecords,
  syncAgentRuntimeSessions,
  type AgentRosterRemovalReason,
  type AgentRuntimeBridge,
} from '../local/agent/deviceCommandRuntime'
import { agentsForOwner } from '../local/state/agentOwner'
import { agentCloudIdentityPending } from '../local/state/agentCloudIdentity'
// @@@5912 清扫者停摆的判据取一个完整的租约 TTL —— 与库里那条 `interval '2 minutes'` 同源。
import { DEVICE_ONLINE_STALE_MS } from '../shared/enums/deviceModels'
import {
  publishAgentStatusTransitions,
  publishedStatusOf,
  samePublishedStatus,
  createAgentRuntimeStatePublisher,
  recentActionsKey,
  recentActionsPublication,
  type PublishedAgentActions,
  type PublishedAgentStatus,
} from './deviceRuntimeSweep'
import type { AgentStatusReading } from '../shared/agentStatus'
import type { AgentRuntimeStateWrite } from './agentRuntimeStateReporter'
import { parseAgentPresencePayload } from './agentPresenceProtocol'
import type { RemovedSessionIdentity } from '../shared/sessionArchival'
import { isDeviceRemovedError } from './devices'
import { MACHINE_LIMIT_NEXT_STEP, machineLimitMessage, machineLimitRefusalFromError } from './machineLimit'
import {
  DeviceOperationTimeoutError,
  type DeviceOperationTimeoutOverrides,
} from './deviceOperationTimeouts'
import { hostname } from 'node:os'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWriteText, stateDir } from '../local/state/paths'

export type DeviceRuntimeIdentityClient = DeviceCommandTableClient &
  DeviceHeartbeatTableClient &
  AgentRuntimeStateRpcClient & {
    rpc(fn: 'get_agent_presence_batch', args: { p_agent_user_ids: string[] }): PromiseLike<{ data: unknown; error: { message: string } | null }>
  }

/**
 * 一轮 tick 被什么叫起来的。两种做的事相同,区别只在**归因**:`event` 有事件说「该取命令了」;`reconcile`
 * 是对账节拍 —— 队列本该是空的,取到了行就说明有一条没被任何事件通知过。合同见 spec device-runtime。
 */
type DeviceRuntimeTickTrigger = 'event' | 'reconcile'

export type SubscribeDeviceCommandWake = (input: {
  deviceId: string
  /** 有行变成 pending 了。事件点名了哪一行就带上它的 id(广播负载里有);不带 = 泛指(订上时的补拉)。 */
  onCommand: (commandId?: string) => Promise<void>
  /**
   * 频道真的订上了(含每一次重订)。`subscribe()` 返回 ≠ 订上了,真实结果之后才异步到。实现方还应在这一刻补拉一轮。
   */
  onSubscribed?: () => void
  /**
   * 订上过的频道掉了(实现方在退避重连)。不报这一声,宿主会把掉线期间入队的行记成「广播丢了」。
   */
  onSubscriptionLost?: () => void
  onSubscribeFailure: () => void
}) => Promise<() => void> | (() => void)

// 账号客户端拥有认证;订阅只跟设备与 owner 生灭,令牌续期不拆掉手机的窗口。
export type SubscribeDeviceRpc = (input: {
  deviceId: string
}) => Promise<() => void> | (() => void)

export type SubscribeOwnedAgentChanges = (input: {
  ownerUserId: string
  onChanged: () => Promise<void>
}) => Promise<() => void> | (() => void)

export interface DeviceRuntimeHostOptions {
  env?: NodeJS.ProcessEnv
  /** 排空跟进的间隔(上一轮取到过命令却没有一条落终态时,隔多久复查)。❌ 不是轮询周期,见 spec device-runtime。 */
  intervalMs?: number
  /** 对账节拍(孤儿恢复闸 / activity 对账闸 / 订阅自检,并取一次命令)。 */
  superviseIntervalMs?: number
  heartbeatIntervalMs?: number
  capabilityTimeoutMs?: number
  // @@@1676 — 周期性 orphan 恢复间隔(ms);缺省 ORPHAN_RECOVERY_INTERVAL_MS。
  orphanRecoveryIntervalMs?: number
  /** activity 周期对账间隔(@@@activity-reconcile);缺省 ACTIVITY_RECONCILE_INTERVAL_MS。 */
  activityReconcileIntervalMs?: number
  /** @@@5912 legacy / 陈旧设备行清理的周期;缺省 LEGACY_DEVICE_CLEANUP_INTERVAL_MS。 */
  legacyCleanupIntervalMs?: number
  /** @@@safety-cadence wake 订着时对账 tick 与定时任务重排的间隔;缺省 DEVICE_SAFETY_INTERVAL_MS。 */
  safetyIntervalMs?: number
  nowMs?: () => number
  authProvider: RuntimeAuthProvider
  /** Native account-closure admission. A false value pauses this owner's work
   * without pretending its auth disappeared or stopping another owner's host. */
  ownerWorkAllowed?: (ownerId: string) => Promise<boolean>
  makeIdentityClient: (accessToken: string) => DeviceRuntimeIdentityClient
  nowIso?: () => string
  capabilities?: DeviceCapabilitiesSource
  /** 会话状态摘要（离线时手机读它）。缺省 = 这台机器不报摘要。 */
  sessionDigest?: DeviceSessionDigestSource
  /** #7199 这台设备能被调用的动作清单(随心跳登记)。缺省 = 不登记。 */
  deviceActions?: DeviceActionsSource
  /** 设备在「在哪跑」里的默认名；缺省 = hostname 第一段。用户改过名后心跳不会覆写（见 rename_device）。 */
  label?: () => string
  operationTimeouts?: DeviceOperationTimeoutOverrides
  /** P4: ACP 运行时桥（electron 注入）；agent.cache.acp_engine_id 有值时走 ACP。 */
  runtimeBridge?: AgentRuntimeBridge
  /**
   * Reconcile a roster row at an owner switch or after a cloud response:
   * `cloud-gone` revokes cards after removal; `cloud-removed` must persist the receipt before roster removal.
   */
  onAgentRosterRemoved?: (agent: LocalAgentRecord, reason: AgentRosterRemovalReason, receipt?: RemovedSessionIdentity) => Promise<void> | void
  /**
   * #4277 owner 边界确立/变更时通知宿主(首次鉴权 tick 也算一次)。宿主拿它切按账号分的日志文件等
   * 「跟着当下登录走」的东西。回调抛错只 warn,❌ 不拖垮 tick。
   */
  onOwnerEstablished?: (ownerUserId: string, previousOwnerUserId: string | null) => Promise<void> | void
  /** Account delivery shares this runtime's existing lease and reconciliation cadence. */
  onRuntimeLeaseRenewed?: () => void
  // @@@scheduled-tasks (#987) - 评估 owner 的到期定时任务并经 ACP deliver 触发（electron 注入实现，
  // 内部用全量 client 建 gateway 调 runDueScheduledTasks）。best-effort，异常不影响设备命令。
  // 返回**最早的未来到期时刻**:宿主据此挂一次性定时器、到点才再扫,❌ 不搭任何 tick 的车。
  runScheduledTasks?: (ctx: { ownerUserId: string; accessToken: string; nowMs: number; /** 这台宿主自己的设备 id(还没注册上 = null)。 */ deviceId: string | null }) => Promise<{ nextDueAtMs: number | null }>
  /**
   * 新命令的事件源。`start()` 要求它在场:宿主不轮询命令,没有事件源的宿主收不到任何新命令。
   */
  subscribeCommandWake?: SubscribeDeviceCommandWake
  subscribeDeviceRpc?: SubscribeDeviceRpc
  subscribeOwnedAgentChanges?: SubscribeOwnedAgentChanges
  onOwnedAgentsChanged?: (ownerUserId: string) => Promise<void> | void
  warn?: (message: string) => void
  // @@@auth-expired-signal - fired exactly once when the host's auth is PERMANENTLY lost (refresh
  onAuthExpired?: (message: string) => void
  /**
   * #6264 账号主人在「设置 → 设备」里移除了这台机器(库对这台的心跳回 DEVICE_REMOVED)。
   * 只触发一次。咕咕 server 据此退出这个账号的登录;桌面不传(桌面行不会被这样拦)。
   */
  onDeviceRemoved?: (message: string) => void
  machineIdentifier?: DeviceMachineIdentifier
  deviceIdCacheWriter?: DeviceIdCacheWriter
}

export interface DeviceRuntimeHostTickResult {
  skipped: boolean
  deviceId?: string
  commands?: CoreDeviceRuntimeTickResult['commands']
}

export interface DeviceRuntimeHostDebugSnapshot {
  status: 'idle' | 'running' | 'ticking' | 'stopped'
  started: boolean
  ticking: boolean
  hasAuth: boolean
  // @@@auth-expired-flag - distinct from `hasAuth: false` (which also covers "not logged in yet").
  authExpired: boolean
  commandWakeSubscribed: boolean
  queuedCommandWake: boolean
  /** 排空跟进是否已挂上(= 上一轮取到过命令,队列还没静默)。 */
  drainFollowUpArmed: boolean
  lastDeviceId: string | null
  lastTickAt: number | null
  lastError: string | null
}

export interface DeviceRuntimeHost {
  /** Identity of this live publisher's existing database lease. */
  readonly instanceId: string
  getRuntimeLease: () => { ownerId: string; deviceId: string; runtimeInstanceId: string } | null
  tickOnce: () => Promise<DeviceRuntimeHostTickResult>
  beginAgentRemoval: (agentUserId: string) => Promise<(removed: boolean) => void>
  /**
   * 登录态变了(登录 / 换号 / 登出)⇒ 立刻跑一轮,❌ 别让对账节拍去「发现」一个本来就有事件的事实。
   * ⚠️ 调用方要先让 auth provider 忘掉缓存的旧令牌,否则这一轮问到的还是上一个人。
   */
  notifyAuthChanged: () => void
  /**
   * 本机把一条命令放回了 pending(失败条的「重试」)。那是 UPDATE,而广播只挂在 INSERT 上 ⇒ 库那侧没有事件,由发起方说这一声。
   */
  notifyCommandsChanged: () => void
  /**
   * 心跳里报的事实变了 ⇒ 当场写一次心跳,别的端立刻读到:能被调用的动作(一组授权开 / 关、电脑控制的 App 开 / 关,#7317),
   * 或者这台 server 刚接下一次确认重启(它马上就要退出,❌ 等下一拍,否则它带着「正在重启」走掉,谁也没看见)。
   * ❌ 为这件事调 `tickOnce()` —— tick 只在心跳到期(30 s 一拍)时才写,最多旧 30 s。还没 start 就什么都不做:首轮按那时的事实登记。
   * 停机会先等在路上的心跳落地,再标离线(见 stop)。
   */
  notifyHostInfoChanged: () => Promise<void>
  /** 本机刚建 / 改 / 删了定时任务(表上没有事件):当场重排,❌ 等兜底周期。 */
  notifyScheduledTasksChanged: () => void
  start: () => void
  stop: () => Promise<void>
  /** Caller first persists ownerWorkAllowed=false, then drains admitted IO. */
  quiesceOwnerForClosure?: (ownerId: string) => Promise<void>
  getDebugSnapshot: () => DeviceRuntimeHostDebugSnapshot
}

export interface RuntimeStopHost {
  stop: () => Promise<void> | void
}

export async function stopRuntimeHostWithTimeout(
  host: RuntimeStopHost,
  timeoutMs: number
): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | null = null
  try {
    await Promise.race([
      Promise.resolve(host.stop()),
      new Promise<never>((_, reject) => {
        // @@@runtime-stop-timeout - This bounds shutdown waiting; it cannot cancel already-started cleanup.
        timeout = setTimeout(() => reject(new Error(`runtime stop timed out after ${timeoutMs}ms`)), timeoutMs)
      })
    ])
  } finally {
    if (timeout) clearTimeout(timeout)
  }
}

// @@@1676 — 周期性 orphan 恢复的默认间隔(可注入覆盖,便于测试)。见下方使用处说明。
const ORPHAN_RECOVERY_INTERVAL_MS = 60_000
// @@@activity-reconcile — activity 周期对账间隔:响应性(卡死 running 最多存活约一个周期)与写放大
// (N 个本机 agent × 幂等 upsert)的折中。
const ACTIVITY_RECONCILE_INTERVAL_MS = 120_000
// @@@safety-cadence — wake 订着时,新命令由事件送来,对账 tick(取命令 + 孤儿恢复)与定时任务重排只是兜底:5 分钟一次。
// 没订着(从没订上 / 掉线在重连)照旧每个监督节拍一次 —— 那时它们是唯一的来源。
const DEVICE_SAFETY_INTERVAL_MS = 5 * 60_000
// @@@5912 legacy / 陈旧设备行清理的周期。它此前挂在每一拍心跳上(空闲时每 30 秒一个请求),
// 而它清的是历史垃圾:一行多留半小时没有任何人会注意到。但也**不能只跑一次** —— 判据带时间,
// 同一个 owner 下答案会改口(见使用处)。
const LEGACY_DEVICE_CLEANUP_INTERVAL_MS = 30 * 60_000

function deviceRuntimeOwnerFile(env: NodeJS.ProcessEnv): string {
  return join(stateDir(env), 'device-runtime-owner.json')
}

/** The account this machine's device runtime last ran for; null before it ever ran. */
export async function readDeviceRuntimeOwner(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const path = deviceRuntimeOwnerFile(env)
  let raw: string
  try {
    raw = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error(`Invalid device runtime owner state at ${path}`)
  }
  const ownerUserId = (parsed as { owner_user_id?: unknown } | null)?.owner_user_id
  if (typeof ownerUserId !== 'string' || !ownerUserId) {
    throw new Error(`Invalid device runtime owner state at ${path}`)
  }
  return ownerUserId
}

async function writeDeviceRuntimeOwner(ownerUserId: string, env: NodeJS.ProcessEnv): Promise<void> {
  await atomicWriteText(
    deviceRuntimeOwnerFile(env),
    `${JSON.stringify({ owner_user_id: ownerUserId }, null, 2)}\n`,
  )
}

/** 相邻两次心跳成功落库的间隔超过它就告警(正常 30 s 一拍,允许丢一拍)。 */
const HEARTBEAT_LANDED_GAP_WARN_MS = 60_000
/** 心跳定时器比预定晚到超过它就告警(事件循环被堵)。 */
const HEARTBEAT_TIMER_LAG_WARN_MS = 5_000

const WAKE_SUBSCRIBE_FAILURE_ESCALATE_AT = 3
const TICK_FAILURE_ESCALATE_AT = 3

class DeviceRuntimeLoop {
  private readonly options: DeviceRuntimeHostOptions
  private readonly env: NodeJS.ProcessEnv
  private readonly intervalMs: number
  private readonly superviseIntervalMs: number
  private readonly heartbeatIntervalMs: number
  private readonly orphanRecoveryIntervalMs: number
  private readonly activityReconcileIntervalMs: number
  private readonly safetyIntervalMs: number
  private readonly legacyCleanupIntervalMs: number
  private readonly nowMs: () => number
  private readonly instanceId: string
  // @@@event-driven-work (#5906) — 宿主里没有公共节拍器,每件事由它自己的事实驱动(合同见 spec device-runtime):
  //  · 事件 / drainFollowUp  新命令靠 wake 事件进来;取到过行就再跑一轮,直到取空。
  //  · superviseTimer        对账节拍:事件之外唯一周期性的一轮 tick,取到没被事件通知过的行就响亮告警。
  //  · heartbeatTimer        设备心跳与实例租约,自己的节律。 · scheduledTasks  按最早到期时刻挂的一次性定时器。
  private superviseTimer: ReturnType<typeof setInterval> | null = null
  private drainFollowUpTimer: ReturnType<typeof setTimeout> | null = null
  private scheduledTasksTimer: ReturnType<typeof setTimeout> | null = null
  private activeScheduledTasksRun: Promise<void> | null = null
  private scheduledTasksPlanned = false
  // 本机刚改了任务、而重排正在飞:飞完再排一次(在飞那一轮读表的时刻早于这次改动)。
  private scheduledTasksAgain = false
  private lastSafetyAt: number | null = null
  private workFailureStreak = 0
  private drainFollowUpDueAt = 0
  // wake 此刻是不是真的订着(由订阅实现的 onSubscribed / onSubscribeFailure 写,❌ 不由「subscribe() 调用返回了」推断)。
  private wakeSubscribed = false
  private wakeSubscribeFailures = 0
  // 诊断(#1760):这次订上的时刻、最后一次真收到广播的时刻。对账发现没被通知的行时一起报出来。
  private wakeSubscribedAt: number | null = null
  private lastWakeEventAt: number | null = null
  // 上一轮取命令取到的是不是空集。对账 tick 据此判「这一轮取到的行有没有被事件通知过」:
  // 上一轮非空 ⇒ 排空跟进本来就在复查它们,取到是预期;上一轮为空 ⇒ 这些行是悄悄出现的。
  private queueBelievedEmpty = false
  // 「这些行没被事件通知过」的判定(见 reportUnannouncedCommands):这一轮期间被点名的行 / 泛指的通知,
  // 以及等着落槌的那批行 id。
  private readonly announcedDuringTick: Set<string>
  private blanketAnnouncementDuringTick = false
  private unannouncedVerdict: { pending: Map<string, string>; timer: ReturnType<typeof setTimeout> } | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private unbindBackendProbe: (() => void) | null = null
  private activeHeartbeat: Promise<void> | null = null
  private activeLeaseRenewal: Promise<void> | null = null
  // Suppress immediate retry storms after a capability timeout; the next explicit work tick
  // clears this latch and starts a fresh probe.
  private heartbeatCapabilityTimedOut = false
  // #4008 —— activity 的发布有自己的节律与单飞,**不挂在 work tick 上**:work tick 会被它要描述的那件事
  // 本身占满(一条 ACP 的 agent.deliver 是被 tick await 的,而它底下等的是整轮 sendPrompt)⇒ 挂在 tick 上
  // 的发布器在整个回合里一次也轮不到,权威于是整轮停在 idle,群聊(纯 presence 驱动)全程显示空闲。
  private activityTimer: ReturnType<typeof setInterval> | null = null
  private activeActivityPublish: Promise<void> | null = null
  private activityPublishQueued = false
  private unsubscribeAgentTurnState: (() => void) | null = null
  private ticking = false
  private activeTick: Promise<DeviceRuntimeHostTickResult> | null = null
  private activeTickAbortController: AbortController | null = null
  private readonly heartbeatFlights: Map<string, Promise<void>>
  private readonly publishedCapabilities: Map<string, string>
  private lastHeartbeatAt: number | null = null
  // 心跳诊断(只记日志,不改行为):上一次心跳**成功落库**的时刻,和心跳定时器下一拍该在何时触发。
  // 用来区分「进程卡住(定时器晚到)」「心跳没发出 / 没写成(两次落库间隔过长)」「写被吞(0 行,见 syncDeviceHeartbeat)」。
  private lastHeartbeatLandedAt: number | null = null
  private heartbeatTimerDueAt: number | null = null
  // @@@5912 上一次实例租约续成功的时刻(**不分是哪条腿续的**)。tick 据此跳过自己那一次续租。
  private lastLeaseRenewAt: number | null = null
  // @@@5912 上一次跑 legacy / 陈旧行清理的时刻。换 owner 要重来 —— 那是另一批行。
  private lastLegacyCleanupAt: number | null = null
  private commandWake: { deviceId: string; unsubscribe: () => void } | null = null
  private commandWakeEpoch = 0
  private deviceRpc: { deviceId: string; unsubscribe: () => void } | null = null
  private ownedAgentChanges: { ownerUserId: string; unsubscribe: () => void } | null = null
  private ownedAgentChangesEpoch = 0
  private lifecycleGeneration = 0
  private lastAuth: RuntimeAuth | null = null
  private activeOwnerUserId: string | null = null
  private persistedOwnerUserId: string | null | undefined = undefined
  private lastDeviceId: string | null = null
  private lastTickAt: number | null = null
  private lastError: string | null = null
  private authExpired = false
  private lastOrphanRecoveryAt: number | null = null
  private lastActivityReconcileAt: number | null = null
  // 本生命周期里有没有拿云端的行对上过一次账(见 reconcileWithCloud);没对上就按对账节拍重试。
  private cloudReconciled = false
  // 本机 agent 的令牌档最近一次整批写成时用的 access token,与没写成时下一次重试的时刻(见 maintainLocalAgents)。
  private runtimeSessionsAccessToken: string | null = null
  private runtimeSessionsRetryAt = 0
  // @@@activity-edge (#3961) — 「已发布过什么」的记忆,让 2 秒一轮的节律只在读数**变化**时才写。
  // presence 行的每一次写(对账、边沿、建 / 停的收敛写、下线)都经 reportPresence 记进这里,
  // 所以谁都不会把另一个写回旧值,也不会对一个已经写过的值再写一遍。
  private readonly publishedActivity: Map<string, PublishedAgentStatus & Pick<AgentRuntimeStateWrite, 'runtimeKind' | 'runtimeLabel'>>
  private readonly publishedRecentActions: Map<string, PublishedAgentActions>
  private stopped = false
  private queuedCommandWake: {
    promise: Promise<void>
    resolve: () => void
    reject: (reason: unknown) => void
  } | null = null
  /** Every caller publishes the session writer's current reading, including create/stop completion. */
  private readonly publishRuntimeState: ReturnType<typeof createAgentRuntimeStatePublisher>
  private deviceRemovedNotified = false
  private machineLimitWarned = false
  private consecutiveTickFailures = 0
  private scheduledTickObserver: Promise<DeviceRuntimeHostTickResult> | null = null

  constructor(options: DeviceRuntimeHostOptions) {
    this.options = options
    this.env = options.env ?? process.env
    this.intervalMs = options.intervalMs ?? DEVICE_COMMAND_DRAIN_RETRY_INTERVAL_MS
    this.superviseIntervalMs = options.superviseIntervalMs ?? DEVICE_SUPERVISE_INTERVAL_MS
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEVICE_HEARTBEAT_INTERVAL_MS
    // @@@1676 — orphan 恢复改为**周期性**(非仅启动一次)。多并发 runtime 下,某实例运行中崩溃后其在途命令
    // (claimed_by=死实例)需被回收重派;若只在实例启动时恢复,得等下一个实例启动才清理 → 并发测试里崩溃常态
    // 下孤儿长期卡 running。恢复已按实例归属(只回收心跳过期/缺失或 legacy 的孤儿),对活兄弟零误伤,故周期化纯增益。
    // 周期 ≈ stale 窗口量级:死实例心跳过期(默认 90s)后,下一轮恢复(~60s 一次)即重派 → 端到端 ~90-150s 自愈。
    this.orphanRecoveryIntervalMs = options.orphanRecoveryIntervalMs ?? ORPHAN_RECOVERY_INTERVAL_MS
    // @@@activity-reconcile — agent_runtime_states 的 activity 周期对账。settle 时的 idle 上报是单次
    // best-effort 写:丢一次(网络抖动/auth 瞬断)且 host 不重启,行就永远卡 running(实测:成员回合正常结束、
    // 会话正常闲置驱逐,UI 却整夜「运行中」;#1947 的 UI 自愈信权威行,权威行错了反而治不到)。对账 = 复用
    // @@@1528 的 online/idle sweep,但跳过真有 turn 在飞的 agent(runtimeBridge.agentStatus 的读数是权威真值),
    // 周期化后单次写丢失的伤害从「永久」降到「一个对账周期」。
    this.activityReconcileIntervalMs = options.activityReconcileIntervalMs ?? ACTIVITY_RECONCILE_INTERVAL_MS
    this.safetyIntervalMs = options.safetyIntervalMs ?? DEVICE_SAFETY_INTERVAL_MS
    this.legacyCleanupIntervalMs = options.legacyCleanupIntervalMs ?? LEGACY_DEVICE_CLEANUP_INTERVAL_MS
    this.nowMs = options.nowMs ?? (() => Date.now())
    // @@@1676 — 本 runtime 进程的实例 id,host loop 生命周期内固定一次。一台 device 可并发多进程(deviceId
    // 相同),靠它把命令认领归属到具体进程,orphan 恢复只回收死实例(心跳过期)的孤儿,不误清活兄弟在途命令。
    this.instanceId = `${hostname().split('.')[0]}:${randomUUID()}`
    this.announcedDuringTick = new Set<string>()
    this.heartbeatFlights = new Map<string, Promise<void>>()
    this.publishedCapabilities = new Map<string, string>()
    this.publishedActivity = new Map<string, PublishedAgentStatus & Pick<AgentRuntimeStateWrite, 'runtimeKind' | 'runtimeLabel'>>()
    this.publishedRecentActions = new Map<string, PublishedAgentActions>()
    this.publishRuntimeState = createAgentRuntimeStatePublisher({ published: this.publishedActivity, recent: this.publishedRecentActions, nowMs: this.nowMs })
  }

  private readNowMs(): number {
    const nowMs = this.nowMs
    return nowMs()
  }

  private async readWorkAuth() {
    const auth = await this.options.authProvider.getAuth()
    if (auth?.userId && this.options.ownerWorkAllowed && !await this.options.ownerWorkAllowed(auth.userId)) return null
    return auth
  }

  // @@@gate-slack — 孤儿恢复(60 s)与 activity 对账(120 s)两个闸恰是对账节拍的整数倍,「距上次 59 998 ms」这种抖动
  // 会让闸整整滑到下一拍。⇒ 留十分之一拍的余量(生产 3 s)。2 秒一轮时这点量化误差可以忽略,现在不行。
  private gateOpen(lastAt: number | null, intervalMs: number, at: number): boolean {
    return lastAt === null || at - lastAt >= intervalMs - Math.min(intervalMs, this.superviseIntervalMs) / 10
  }

  // @@@2151 gone-agent 守卫收口:所有 runtime-state 写点都经此 guarded reporter。RPC 命中「not writable」
  // (agent 别处删/非本 owner)时 → 本地 drop + swallow(❌ 不 throw、不 stderr),一处覆盖全部写点
  // (startup sweep / 周期 tick-report / command-wake 触发的 tick)。drop 以
  // gugu_user_id(= reporter 拿到的 agentUserId)本身就是这一行的身份,直接按它删。
  // #5331 例外:公网身份**还在飞**的行不是「别处删了」,是还没铸出来。守卫的前提(名册有行 ⇒ 云端
  // 必然有过对应行)在本地优先铸身份之后不再成立,而这里删掉的正是一条刚起、正在用的会话的行。
  // fail-loud:跳过要说出来,否则「守卫没发作」和「守卫误删了」在日志里同形。
  // Not writable only revokes routing/cards; only an explicit account_status='removed' proves deletion.
  private async dropLocalAgentByGuguUserId(
    agentUserId: string,
    reason: 'cloud-gone' | 'cloud-removed' = 'cloud-gone',
    receipt?: RemovedSessionIdentity,
  ): Promise<void> {
    if (!agentUserId) return
    if (reason === 'cloud-removed') {
      if (receipt?.userId !== agentUserId) throw new Error('Confirmed removal does not match the local identity')
      // The callback archives the same task and persists its replacement marker. Failure keeps its binding.
      for (const agent of await listAgents(this.env)) {
        if (agent.gugu_user_id === agentUserId && !agentCloudIdentityPending(agent)) {
          await this.options.onAgentRosterRemoved?.(agent, reason, receipt)
        }
      }
    }
    const removed = await removeAgents(
      (agent) => {
        if (agent.gugu_user_id !== agentUserId) return false
        if (agentCloudIdentityPending(agent)) {
          this.options.warn?.(
            `[device-runtime] agent ${agentUserId} is not writable yet because its public identity is still ` +
              'being minted (#5331) — keeping the roster row; the runtime state will be reported on a later tick',
          )
          return false
        }
        return true
      },
      this.env,
    )
    if (reason !== 'cloud-removed') for (const agent of removed) await this.options.onAgentRosterRemoved?.(agent, reason)
  }

  private readonly onGoneAgent = (agentUserId: string): Promise<void> =>
    this.dropLocalAgentByGuguUserId(agentUserId)

  private makeRuntimeStateReporter(client: DeviceRuntimeIdentityClient) {
    const report = createAgentRuntimeStateReporter(client, { onGoneAgent: this.onGoneAgent }, this.options.operationTimeouts)
    const generation = this.lifecycleGeneration
    return (state: AgentRuntimeStateWrite) => this.publishRuntimeState(async () => {
      const recent = await this.recentActionsForAgent(state.agentUserId)
      if (generation !== this.lifecycleGeneration || this.stopped) throw new Error('device runtime was stopped before state publication')
      return { ...state, ...this.presenceFields(publishedStatusOf(this.agentStatusOf(state.agentUserId), this.lastInteractedAtOf(state.agentUserId), this.modelNameOf(state.agentUserId))),
        ...(recent ? { recentActions: recent.actions, lastActionAt: recent.lastActionAt } : {}) }
    }, report)
  }

  private unsubscribeCommandWake(): void {
    this.commandWake?.unsubscribe()
    this.commandWake = null
    this.wakeSubscribed = false
    this.commandWakeEpoch += 1
  }

  private unsubscribeDeviceRpc(): void {
    this.deviceRpc?.unsubscribe()
    this.deviceRpc = null
  }

  private unsubscribeOwnedAgentChanges(): void {
    this.ownedAgentChanges?.unsubscribe()
    this.ownedAgentChanges = null
    this.ownedAgentChangesEpoch += 1
  }

  private async establishOwnerBoundary(ownerUserId: string): Promise<void> {
    if (this.persistedOwnerUserId === undefined) {
      this.persistedOwnerUserId = await readDeviceRuntimeOwner(this.env)
    }
    const previousOwnerUserId = this.activeOwnerUserId ?? this.persistedOwnerUserId
    if (previousOwnerUserId !== null && previousOwnerUserId !== ownerUserId) {
      this.unsubscribeCommandWake()
      this.unsubscribeDeviceRpc()
      this.unsubscribeOwnedAgentChanges()
      if (this.activeHeartbeat) await this.activeHeartbeat
      await clearLocalAgentRuntimesForOwnerChange({
        env: this.env,
        runtimeBridge: this.options.runtimeBridge,
        onAgentRosterRemoved: this.options.onAgentRosterRemoved,
        ownerUserId,
      })
      this.cloudReconciled = false
      this.runtimeSessionsAccessToken = null
      this.runtimeSessionsRetryAt = 0
      // 上一个身份的队列取空过,不说明下一个身份的队列是空的。
      this.queueBelievedEmpty = false
      this.clearUnannouncedVerdict()
      this.scheduledTasksPlanned = false
      this.clearScheduledTasksTimer()
      this.lastActivityReconcileAt = null
      this.lastOrphanRecoveryAt = null
      this.lastHeartbeatAt = null
      this.lastHeartbeatLandedAt = null
      this.lastLeaseRenewAt = null
      this.lastLegacyCleanupAt = null
      this.lastDeviceId = null
      this.publishedCapabilities.clear()
      // #3961 —— 上一个身份「已发布过什么」不属于下一个人:留着会让新 owner 的第一轮对账把旧账当成现状
      // (该写的不写、不该写的写)。与上面那批 latch 同一处重置。
      this.publishedActivity.clear()
      this.publishedRecentActions.clear()
    }
    if (this.persistedOwnerUserId !== ownerUserId) {
      await writeDeviceRuntimeOwner(ownerUserId, this.env)
      this.persistedOwnerUserId = ownerUserId
    }
    const previousActive = this.activeOwnerUserId
    this.activeOwnerUserId = ownerUserId
    if (previousActive !== ownerUserId && this.options.onOwnerEstablished) {
      try {
        await this.options.onOwnerEstablished(ownerUserId, previousActive)
      } catch (error) {
        this.options.warn?.(`onOwnerEstablished failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  private async ensureDeviceRpc(deviceId: string, generation: number): Promise<void> {
    if (!this.options.subscribeDeviceRpc) return
    if (generation !== this.lifecycleGeneration) return
    if (this.deviceRpc?.deviceId === deviceId) return
    this.unsubscribeDeviceRpc()
    const unsubscribe = await this.options.subscribeDeviceRpc({ deviceId })
    if (generation !== this.lifecycleGeneration) {
      unsubscribe()
      return
    }
    this.deviceRpc = { deviceId, unsubscribe }
  }

  private async ensureOwnedAgentChanges(ownerUserId: string, generation: number): Promise<void> {
    if (!this.options.subscribeOwnedAgentChanges || generation !== this.lifecycleGeneration) return
    if (this.ownedAgentChanges?.ownerUserId === ownerUserId) return
    this.unsubscribeOwnedAgentChanges()
    const epoch = this.ownedAgentChangesEpoch
    const current = () => generation === this.lifecycleGeneration && epoch === this.ownedAgentChangesEpoch && this.activeOwnerUserId === ownerUserId
    const unsubscribe = await this.options.subscribeOwnedAgentChanges({
      ownerUserId,
      onChanged: async () => {
        if (current()) await this.options.onOwnedAgentsChanged?.(ownerUserId)
      },
    })
    if (!current()) {
      unsubscribe()
      return
    }
    this.ownedAgentChanges = { ownerUserId, unsubscribe }
  }

  // 一次「该取命令了」的请求。没有 tick 在飞就立刻跑一轮;有就排一个后续的 ——
  // ❌ 不能只是旁观在飞的那一轮:它取命令的时刻早于这次事件。
  private requestCommandWake(): Promise<void> {
    if (!this.ticking) return this.tickOnce('event').then(() => undefined)
    if (!this.queuedCommandWake) {
      let resolveQueued!: () => void
      let rejectQueued!: (reason: unknown) => void
      const promise = new Promise<void>((resolve, reject) => {
        resolveQueued = resolve
        rejectQueued = reject
      })
      this.queuedCommandWake = {
        promise,
        resolve: resolveQueued,
        reject: rejectQueued
      }
    }
    return this.queuedCommandWake.promise
  }

  private noteDeviceRegistrationFailure(error: unknown): void {
    // #6264 这台机器已被账号主人在「设置 → 设备」里移除:库拒收它的心跳(DEVICE_REMOVED)。
    // 只通知一次,由宿主决定怎么收场(server 退出这个账号的登录)。错误照旧抛出,心跳本身按失败处理。
    if (!this.deviceRemovedNotified && isDeviceRemovedError(error)) {
      this.deviceRemovedNotified = true
      try {
        this.options.onDeviceRemoved?.((error as Error).message)
      } catch (callbackError) {
        this.options.warn?.(`[device-runtime] onDeviceRemoved threw: ${(callbackError as Error).message}`)
      }
    }
    // #6264 这个账号的咕咕 server 数到上限了(库拒收这台的第一次心跳,DEVICE_LIMIT_REACHED)。
    // 说成人话打一次,❌ 每 30 秒刷一遍同一句;心跳照旧按失败处理,移除一台 / 升级后下一拍自然接上。
    const refusal = machineLimitRefusalFromError(error)
    if (refusal && !this.machineLimitWarned) {
      this.machineLimitWarned = true
      this.options.warn?.(`[device-runtime] 这台机器没能加入账号:${machineLimitMessage(refusal)}${MACHINE_LIMIT_NEXT_STEP}`)
    }
  }

  private readonly noteHeartbeatLanded = (): void => {
    const at = this.readNowMs()
    if (this.lastHeartbeatLandedAt !== null && at - this.lastHeartbeatLandedAt > HEARTBEAT_LANDED_GAP_WARN_MS) {
      this.options.warn?.(
        `[device-runtime] heartbeat landed ${at - this.lastHeartbeatLandedAt} ms after the previous landed heartbeat (interval ${this.heartbeatIntervalMs} ms)`,
      )
    }
    this.lastHeartbeatLandedAt = at
  }

  private writeHeartbeatSingleFlight(
    client: DeviceHeartbeatTableClient,
    heartbeatOptions: DeviceHeartbeatOptions,
    heartbeatEnv: NodeJS.ProcessEnv,
  ): Promise<void> {
    const active = this.heartbeatFlights.get(heartbeatOptions.userId)
    if (active) return active
    const flight = syncDeviceHeartbeat(client, heartbeatOptions, heartbeatEnv, this.publishedCapabilities).then(this.noteHeartbeatLanded).catch((error: unknown) => {
      this.noteDeviceRegistrationFailure(error)
      throw error
    }).finally(() => {
      if (this.heartbeatFlights.get(heartbeatOptions.userId) === flight) {
        this.heartbeatFlights.delete(heartbeatOptions.userId)
      }
    })
    this.heartbeatFlights.set(heartbeatOptions.userId, flight)
    return flight
  }

  private async ensureCommandWake(deviceId: string, generation: number): Promise<void> {
    if (!this.options.subscribeCommandWake) return
    if (generation !== this.lifecycleGeneration) return
    if (this.commandWake?.deviceId === deviceId) return
    this.unsubscribeCommandWake()
    const wakeEpoch = this.commandWakeEpoch
    let failed = false
    const unsubscribe = await this.options.subscribeCommandWake({
      deviceId,
      onCommand: async (commandId) => {
        if (wakeEpoch !== this.commandWakeEpoch || generation !== this.lifecycleGeneration) return
        if (commandId !== undefined) this.lastWakeEventAt = this.readNowMs()
        this.noteCommandAnnouncement(commandId)
        await this.requestCommandWake()
      },
      onSubscribed: () => {
        if (wakeEpoch !== this.commandWakeEpoch || generation !== this.lifecycleGeneration) return
        this.wakeSubscribed = true
        this.wakeSubscribedAt = this.readNowMs()
        this.wakeSubscribeFailures = 0
      },
      onSubscriptionLost: () => {
        if (wakeEpoch !== this.commandWakeEpoch || generation !== this.lifecycleGeneration) return
        this.wakeSubscribed = false
        // 刚取到的「没被通知的行」有了解释:频道当时就是断的。
        this.clearUnannouncedVerdict()
      },
      onSubscribeFailure: () => {
        failed = true
        if (wakeEpoch !== this.commandWakeEpoch || generation !== this.lifecycleGeneration) return
        if (this.commandWake?.deviceId === deviceId) {
          this.unsubscribeCommandWake()
        }
        this.onCommandWakeSubscribeFailed(generation)
      }
    })
    // @@@subscribe-failure-gap - A failure can fire before commandWake is assigned; this branch owns cleanup for that gap.
    if (failed || generation !== this.lifecycleGeneration) {
      unsubscribe()
      return
    }
    this.commandWake = { deviceId, unsubscribe }
  }

  // wake 是新命令的事件源。订不上不致命(入队的行是持久的,订上时的补拉与对账节拍都会把它们取回),但必须响亮,
  // 而且订阅失败本身就是一个事件:❌ 不等下一个对账节拍才重订,退避着当场再来。
  private onCommandWakeSubscribeFailed(generation: number): void {
    this.wakeSubscribeFailures += 1
    if (this.wakeSubscribeFailures === WAKE_SUBSCRIBE_FAILURE_ESCALATE_AT) {
      this.options.warn?.(
        `[device-runtime] command wake failed to subscribe ${this.wakeSubscribeFailures} times in a row — ` +
          'new device commands reach this device only on the reconcile beat ' +
          `(every ${Math.round(this.superviseIntervalMs / 1000)} s) until the realtime subscription succeeds`,
      )
    }
    this.armWorkTickAfter(
      Math.min(this.intervalMs * 2 ** (this.wakeSubscribeFailures - 1), this.superviseIntervalMs),
      generation,
    )
  }

  private tickOnce(trigger: DeviceRuntimeTickTrigger = 'event'): Promise<DeviceRuntimeHostTickResult> {
    // Concurrent callers observe the same flight. Returning a synthetic skipped success loses both
    // the eventual result and any failure that explains why the channel was occupied.
    if (this.ticking) return this.activeTick!
    // 本轮接替旧的跟进请求;本轮期间新挂的 wake 重试必须保留,不能在取空时一起清掉(#5979)。
    this.clearDrainFollowUp()
    this.heartbeatCapabilityTimedOut = false
    this.ticking = true
    const generation = this.lifecycleGeneration
    const abortController = new AbortController()
    this.activeTickAbortController = abortController
    const tick = this.runTickOnce(generation, abortController.signal, trigger).finally(() => {
      if (this.activeTick === tick) {
        this.activeTick = null
        this.activeTickAbortController = null
      }
    })
    this.activeTick = tick
    return tick
  }

  // @@@auth-expired-once - PERMANENT auth loss (RuntimeAuthExpiredError) is terminal: the provider has
  private handleAuthExpired(err: unknown): boolean {
    if (!(err instanceof RuntimeAuthExpiredError)) return false
    if (!this.authExpired) {
      this.authExpired = true
      const message = `[device-runtime] auth permanently lost — device needs re-login: ${err.message}`
      this.options.warn?.(message)
      this.options.onAuthExpired?.(message)
    }
    return true
  }

  // @@@pre-claim-phases — 一轮 tick 从开始到认领命令,每一段各花多久。只在总时长超过 intervalMs 时说一句:
  // intervalMs 是宿主自己对「pending 的行最迟多久再看一眼」的约定(排空跟进的间隔),认领之前就耗掉比它还久,
  // 等着的那条消息就晚过了宿主自己的复查节律。10-22 一次重启后这一段拖到 20–66 s,当时日志里没有一行能还原它。
  private startPreClaimTimer(trigger: DeviceRuntimeTickTrigger): { mark: (phase: string) => void } {
    const startedAt = this.readNowMs()
    const phases: string[] = []
    let last = startedAt
    const mark = (phase: string): void => {
      const at = this.readNowMs()
      phases.push(`${phase} ${at - last} ms`)
      last = at
      if (phase !== 'claim' || at - startedAt <= this.intervalMs) return
      this.options.warn?.(`[device-runtime] ${trigger} tick reached the claim after ${at - startedAt} ms: ${phases.join(', ')}`)
    }
    return { mark }
  }

  private async runTickOnce(
    generation: number,
    signal: AbortSignal,
    trigger: DeviceRuntimeTickTrigger,
  ): Promise<DeviceRuntimeHostTickResult> {
    this.announcedDuringTick.clear()
    this.blanketAnnouncementDuringTick = false
    const preClaim = this.startPreClaimTimer(trigger)
    try {
      const auth = await this.readWorkAuth()
      if (!auth?.accessToken || !auth.userId) {
        this.unsubscribeCommandWake()
        this.unsubscribeDeviceRpc()
        this.unsubscribeOwnedAgentChanges()
        this.lastAuth = null
        this.lastTickAt = this.readNowMs()
        this.queueBelievedEmpty = false
        return { skipped: true }
      }
      await this.establishOwnerBoundary(auth.userId)
      await this.ensureOwnedAgentChanges(auth.userId, generation)
      this.lastAuth = auth
      this.lastError = null
      // @@@activity-edge (#3961/#4008) — 逐 agent 的维护与边沿发布都在 activity 的 flight 上跑(见 maintainLocalAgents),
      // ❌ 不在这条认领命令的 tick 上。这里只保证「刚拿到鉴权就先说一次」。
      this.scheduleActivityPublish()
      preClaim.mark('auth')
      const client = this.options.makeIdentityClient(auth.accessToken)
      const currentTime = this.readNowMs()
      const syncHeartbeat =
        this.lastHeartbeatAt === null || currentTime - this.lastHeartbeatAt >= this.heartbeatIntervalMs
      // @@@5912 租约在**一个跳过窗口**内被任何一条腿续过 ⇒ tick 不必再续一次。
      // ❌ 只记独立那条腿是不够的:那样每个对账 tick 都会自己续,而对账节拍比续租周期密一个数量级。
      // 判据问的是「租约新不新鲜」,不是「谁续的」。
      // ⚠️ 窗口**显式夹在租约 TTL 的一半以内**,不靠「续租周期恰好是 30 s」这个巧合:
      // heartbeatIntervalMs 是公开可注入的选项,谁把它调到 ≥ 90 s,这里就会放一个**已经过期**的租约去认领命令,
      // 而兄弟实例的孤儿恢复会把这台正在跑的命令收走重跑(@@@1676 要防的正是这件事)。
      const leaseSkipWindowMs = Math.min(this.heartbeatIntervalMs, RUNTIME_INSTANCE_STALE_MS / 2)
      const leaseRenewalFresh =
        this.lastLeaseRenewAt !== null && currentTime - this.lastLeaseRenewAt < leaseSkipWindowMs
      // @@@5912 一台机器在**一个 owner** 下只有一个设备 id,它不会在一次身份期内改口。
      // 此前每一轮对账 tick 都整解析一遍,而解析里有一次云端 `GET gugu_devices`(identity lookup):
      // 空闲时每 30 秒一个请求,问的是上一拍刚答过、且不可能改口的问题。
      // 换 owner 时 establishOwnerBoundary 会清掉 lastDeviceId ⇒ 下一轮自然重解析。
      const deviceId = this.lastDeviceId ?? await resolveLocalDeviceId({
        env: this.env,
        userId: auth.userId,
        heartbeatClient: client,
        machineIdentifier: this.options.machineIdentifier,
        deviceIdCacheWriter: this.options.deviceIdCacheWriter,
        operationTimeouts: this.options.operationTimeouts,
      })
      // 解析成功的当下就写进快照(调试快照读它),命令执行发生在本 tick **内部**。
      this.lastDeviceId = deviceId
      // 先订设备 RPC,再写心跳:设备行里出现这台(心跳带 app_version)就等于它已经接得了 RPC。看到机器上线 / 换完版
      // 就去开线的路径(会话页的机器线)发来的请求是 broadcast,频道还没订上就直接丢了,只能等它超时。
      await this.ensureDeviceRpc(deviceId, generation)
      preClaim.mark('device-rpc')
      let heartbeatSynced = false
      if (syncHeartbeat) {
        try {
          await this.writeHeartbeatSingleFlight(
            client,
            {
              userId: auth.userId,
              deviceId,
              nowIso: this.options.nowIso,
              capabilities: this.options.capabilities,
              sessionDigest: this.options.sessionDigest,
              deviceActions: this.options.deviceActions,
              label: this.options.label,
              capabilityTimeoutMs: this.options.capabilityTimeoutMs,
              machineIdentifier: this.options.machineIdentifier,
              deviceIdCacheWriter: this.options.deviceIdCacheWriter,
              operationTimeouts: this.options.operationTimeouts,
            },
            this.env,
          )
          heartbeatSynced = true
        } catch (error) {
          if (error instanceof DeviceOperationTimeoutError) throw error
          if (error instanceof DeviceCapabilityTimeoutError) throw error
          this.options.warn?.(`[device-runtime] ${(error as Error).message}`)
        }
      }
      preClaim.mark('heartbeat')
      // @@@1676 — 周期性 orphan 恢复:首 tick + 每 orphanRecoveryIntervalMs 一次(实例归属保证不误清活兄弟)。
      const shouldRecoverOrphans = this.gateOpen(this.lastOrphanRecoveryAt, this.orphanRecoveryIntervalMs, currentTime)
      const result = await this.drainDeviceCommands({
        auth, client, deviceId, generation, signal, leaseRenewalFresh, shouldRecoverOrphans, onPhase: preClaim.mark,
      })
      await this.ensureCommandWake(result.deviceId, generation)
      this.recordTickResult(result, currentTime, { shouldRecoverOrphans, heartbeatSynced, leaseRenewalFresh })
      // @@@5912 legacy / 陈旧行清理从「每拍一次」降成一个**周期闸**,与孤儿恢复、activity 对账同一种形状。
      // ⚠️ 它**不是**「一次就够」:清理的判据本身带时间(同 hostname 的 legacy 行要租约过期 2 分钟、
      // 陈旧行要 30 天没上线),所以同一个 owner 下答案会随时间改口 —— 一台还活着的兄弟实例在本宿主
      // 第一轮时不够格,两分钟后它退出就够格了。锁死成「每个 owner 一次」会让那一行一直留在设备列表上
      // 直到 app 重启。⇒ 给它自己的节律,而不是取消它。
      // best-effort:它清的是历史垃圾,清不掉不该让这一轮 tick 失败;失败不推进闸,下一轮重试。
      if (this.gateOpen(this.lastLegacyCleanupAt, this.legacyCleanupIntervalMs, currentTime)) {
        try {
          await cleanupLegacyDeviceRows(client, result.deviceId, {
            operationTimeouts: this.options.operationTimeouts,
          })
          this.lastLegacyCleanupAt = currentTime
        } catch (error) {
          this.options.warn?.(`[device-runtime] legacy device cleanup: ${(error as Error).message}`)
        }
      }
      this.workFailureStreak = 0
      // @@@not-mine (#5041) — `held-elsewhere` 的行归活着的兄弟实例,由它自己跟进:本实例不为它续跑、不算进「队列非空」、
      // 不为它告警(这行本来就通知过,只是不归本实例)。
      const mine = result.commands.filter((command) => command.reason !== 'held-elsewhere')
      this.reportUnannouncedCommands(trigger, mine, result.recoveredOrphans, generation)
      this.queueBelievedEmpty = mine.length === 0
      this.armDrainFollowUp(mine, generation)
      return { skipped: false, deviceId: result.deviceId, commands: result.commands }
    } catch (error) {
      return this.handleTickFailure(error, signal, generation)
    } finally {
      this.finishTick()
    }
  }

  private drainDeviceCommands(input: {
    auth: RuntimeAuth
    client: DeviceRuntimeIdentityClient
    deviceId: string
    generation: number
    signal: AbortSignal
    leaseRenewalFresh: boolean
    shouldRecoverOrphans: boolean
    onPhase: (phase: string) => void
  }): Promise<CoreDeviceRuntimeTickResult> {
    const { auth, client, deviceId, generation, signal, leaseRenewalFresh, shouldRecoverOrphans, onPhase } = input
    const reportRuntimeState = this.makeRuntimeStateReporter(client)
    return runDeviceRuntimeTick(
      {
        userId: auth.userId,
        signal,
        accessToken: auth.accessToken,
        refreshToken: auth.refreshToken ?? null,
        commandClient: client,
        // 一轮 deliver 能跑得比 auth.accessToken 剩下的寿命还长(provider 只在离过期不到 60 s 时才换),
        // 所以落终态时重新问 provider 要令牌,❌ 用这一拍开头那个 client。
        resolveSettleClient: async () => {
          const current = await this.options.authProvider.getAuth()
          if (!current?.accessToken) throw new Error('device command settlement has no runtime auth')
          if (current.userId !== auth.userId) {
            throw new RuntimeAuthExpiredError(`device command settlement owner changed: claimed as ${auth.userId}, auth is now ${current.userId}`)
          }
          return this.options.makeIdentityClient(current.accessToken)
        },
        heartbeatClient: client,
        deviceId,
        nowIso: this.options.nowIso,
        capabilities: this.options.capabilities,
        sessionDigest: this.options.sessionDigest,
        deviceActions: this.options.deviceActions,
        label: this.options.label,
        capabilityTimeoutMs: this.options.capabilityTimeoutMs,
        machineIdentifier: this.options.machineIdentifier,
        deviceIdCacheWriter: this.options.deviceIdCacheWriter,
        operationTimeouts: this.options.operationTimeouts,
        instanceId: this.instanceId,
        skipInstanceLeaseRenewal: leaseRenewalFresh,
        syncHeartbeat: false,
        recoverOrphanedCommands: shouldRecoverOrphans,
        onPhase,
        onHeartbeatError: (error) =>
          this.options.warn?.(`[device-runtime] ${(error as Error).message}`),
        runtimeBridge: this.options.runtimeBridge,
        reportRuntimeState: async (state) => {
          if (generation !== this.lifecycleGeneration) {
            throw new Error('device runtime tick was stopped before runtime state report')
          }
          await reportRuntimeState(state)
        },
        onRuntimeStateReportError: (error) =>
          this.options.warn?.(`[device-runtime] ${(error as Error).message}`),
      },
      this.env
    )
  }

  private recordTickResult(
    result: CoreDeviceRuntimeTickResult,
    currentTime: number,
    { shouldRecoverOrphans, heartbeatSynced, leaseRenewalFresh }: {
      shouldRecoverOrphans: boolean
      heartbeatSynced: boolean
      leaseRenewalFresh: boolean
    },
  ): void {
    // @@@scheduled-tasks (#987) — 定时任务由到期定时器驱动,❌ 不在 tick 里跑。tick 只负责本生命周期第一次确立 owner
    // 边界之后排第一次;周期重排挂在对账**定时器**上(见 start())—— 挂在 tick 上就是按事件频率扫表。
    if (!this.scheduledTasksPlanned) this.scheduleScheduledTasksRun()
    this.lastDeviceId = result.deviceId
    this.lastTickAt = currentTime
    if (shouldRecoverOrphans) this.lastOrphanRecoveryAt = currentTime
    if (heartbeatSynced) this.lastHeartbeatAt = currentTime
    // @@@5912 currentTime 是 tick **开始**时captured 的;一条 deliver 能让这一轮跑几分钟,
    // 期间独立续租那条腿已经把 lastLeaseRenewAt 推得更新了 —— 直接赋值会把它倒回去。取大者。
    if (!leaseRenewalFresh) {
      this.lastLeaseRenewAt = Math.max(this.lastLeaseRenewAt ?? 0, currentTime)
      this.options.onRuntimeLeaseRenewed?.()
    }
  }

  private handleTickFailure(err: unknown, signal: AbortSignal, generation: number): DeviceRuntimeHostTickResult {
    this.lastError = (err as Error).message
    this.lastTickAt = this.readNowMs()
    if (signal.aborted && generation !== this.lifecycleGeneration) {
      return { skipped: true }
    }
    this.noteDeviceRegistrationFailure(err)
    // PERMANENT auth loss: drop subscriptions, raise the distinct one-time signal, and end the tick
    // cleanly (skipped) instead of re-throwing a spin-y error every interval.
    if (this.handleAuthExpired(err)) {
      this.unsubscribeCommandWake()
      this.unsubscribeDeviceRpc()
      this.unsubscribeOwnedAgentChanges()
      this.lastAuth = null
      this.queueBelievedEmpty = false
      return { skipped: true }
    }
    this.options.warn?.(`[device-runtime] ${(err as Error).message}`)
    // 一轮 tick 失败 = 队列此刻什么样**不知道**(孤儿恢复可能已经把行放回去了、取命令却没做成)。
    // 这不是「没有事件」,是一次没做完的尝试 ⇒ 退避重试,上限一个对账周期。
    this.queueBelievedEmpty = false
    this.armWorkRetry(generation)
    throw err
  }

  private finishTick(): void {
    const queued = this.queuedCommandWake
    this.queuedCommandWake = null
    this.ticking = false
    if (queued) {
      // 判「还要不要跑」看宿主此刻是不是在跑,❌ 不看这一轮属于哪一代:stop() 超时之后紧接着 start() 时,新生命周期的
      // 首轮就排在这条旧 tick 后面 —— 按代数丢掉它,新宿主要到下一个对账节拍才有第一轮。
      if (this.stopped) {
        queued.resolve()
      } else {
        void this.tickOnce('event').then(queued.resolve, queued.reject)
      }
    }
  }

  private clearDrainFollowUp(): void {
    if (this.drainFollowUpTimer !== null) clearTimeout(this.drainFollowUpTimer)
    this.drainFollowUpTimer = null
  }

  // 「最迟什么时候要再跑一轮」只有一个槽,三种来由共用(排空跟进 / 失败重试 / wake 重订)⇒ 留**更早**的那个期限:
  // 一次 30 s 的重订退避不许把一条 2 s 的排空跟进顶掉。
  private armWorkTickAfter(delayMs: number, generation: number): void {
    // 只有长跑中的宿主才自己续跑;单次 tickOnce() 的调用方(测试、一次性脚本)不该被留下一个定时器。
    if (this.superviseTimer === null || this.stopped || generation !== this.lifecycleGeneration) return
    const dueAt = Date.now() + delayMs
    if (this.drainFollowUpTimer !== null && this.drainFollowUpDueAt <= dueAt) return
    this.clearDrainFollowUp()
    this.drainFollowUpDueAt = dueAt
    this.drainFollowUpTimer = setTimeout(() => {
      this.drainFollowUpTimer = null
      this.scheduleWorkTick()
    }, delayMs)
  }

  // @@@drain-follow-up — 取到的行非空就再跑一轮,直到取空。留在 pending 的行(held / unheld / holding-unknown /
  // 超出公平配额的余量)没有任何事件会替它们叫醒宿主,只能由这条跟进复查;取空 = 静默,不再为命令发请求。
  // 有行落了终态或转入 deferred = 有进展 ⇒ 立刻接着排;一条都没动 ⇒ 隔 intervalMs,免得对着 held 的行空转。
  private armDrainFollowUp(commands: readonly ProcessDeviceCommandResult[], generation: number): void {
    if (commands.length === 0) return
    const progressed = commands.some(
      (command) => command.status === 'done' || command.status === 'error' || command.status === 'deferred',
    )
    this.armWorkTickAfter(progressed ? 0 : this.intervalMs, generation)
  }

  private armWorkRetry(generation: number): void {
    this.workFailureStreak += 1
    this.armWorkTickAfter(Math.min(this.intervalMs * 2 ** (this.workFailureStreak - 1), this.superviseIntervalMs), generation)
  }

  // @@@reconcile-is-an-instrument — 对账取到了行,而上一轮取空、这一轮孤儿恢复也没放回行 ⇒ 这些行没被任何事件通知过
  // (广播丢了,或频道看着订着其实收不到)。这条告警的频率就是事件通道的丢失率,❌ 不许被对账悄悄抹平。
  // 不许误报:wake 没订着不判(那是订阅的事);通知按行 id 对,这一轮期间与之后一个 intervalMs 内到场的都算数
  // —— INSERT 刚提交时,对账的取与广播谁先到不一定。
  private reportUnannouncedCommands(
    trigger: DeviceRuntimeTickTrigger,
    commands: readonly ProcessDeviceCommandResult[],
    recoveredOrphans: number,
    generation: number,
  ): void {
    if (trigger !== 'reconcile' || !this.queueBelievedEmpty || !this.wakeSubscribed || this.blanketAnnouncementDuringTick) return
    if (recoveredOrphans > 0) return
    if (this.superviseTimer === null || this.stopped || generation !== this.lifecycleGeneration) return
    const silent = commands.filter((command) => !this.announcedDuringTick.has(command.commandId))
    if (silent.length === 0) return
    const pending = this.unannouncedVerdict?.pending ?? new Map<string, string>()
    this.clearUnannouncedVerdict()
    for (const command of silent) pending.set(command.commandId, `${command.type}:${command.commandId}`)
    const timer = setTimeout(() => {
      this.unannouncedVerdict = null
      this.options.warn?.(
        `[device-runtime] reconcile found ${pending.size} pending device command(s) that no wake event announced ` +
          `(${[...pending.values()].join(', ')}) — a command_created broadcast was lost or the wake channel is silently dead; ` +
          `wake subscribed since ${this.wakeSubscribedAt === null ? 'unknown' : new Date(this.wakeSubscribedAt).toISOString()}, ` +
          `last wake event ${this.lastWakeEventAt === null ? 'never' : `${Math.round((this.readNowMs() - this.lastWakeEventAt) / 1000)} s ago`}`,
      )
    }, this.intervalMs)
    this.unannouncedVerdict = { pending, timer }
  }

  private clearUnannouncedVerdict(): void {
    if (this.unannouncedVerdict) clearTimeout(this.unannouncedVerdict.timer)
    this.unannouncedVerdict = null
  }

  // 外部的「有行变成 pending 了」:wake 频道的事件(广播点名一行;订上时的补拉是泛指)与本机的 notifyCommandsChanged(泛指)。
  // 宿主自己发起的轮次(排空跟进、重试)不算通知。
  private noteCommandAnnouncement(commandId?: string): void {
    if (commandId === undefined) {
      this.blanketAnnouncementDuringTick = true
      this.clearUnannouncedVerdict()
      return
    }
    this.announcedDuringTick.add(commandId)
    if (this.unannouncedVerdict?.pending.delete(commandId) && this.unannouncedVerdict.pending.size === 0) this.clearUnannouncedVerdict()
  }

  private clearScheduledTasksTimer(): void {
    if (this.scheduledTasksTimer !== null) clearTimeout(this.scheduledTasksTimer)
    this.scheduledTasksTimer = null
  }

  // @@@scheduled-tasks-driver (#987/#5906) — 事实是「最早的到期时刻」,所以驱动它的是挂在那个时刻上的一次性定时器,
  // ❌ 不是任何周期。本轮到期却没推进成排期的任务不参与挂表(见 nextDueAtMs),由对账的重排补触发。
  private scheduleScheduledTasksRun(): void {
    if (!this.options.runScheduledTasks || this.stopped || this.activeScheduledTasksRun) return
    this.scheduledTasksPlanned = true
    const generation = this.lifecycleGeneration
    const run = this.runScheduledTasksOnce(generation).finally(() => {
      if (this.activeScheduledTasksRun === run) this.activeScheduledTasksRun = null
      if (this.scheduledTasksAgain) {
        this.scheduledTasksAgain = false
        this.scheduleScheduledTasksRun()
      }
    })
    this.activeScheduledTasksRun = run
  }

  private async runScheduledTasksOnce(generation: number): Promise<void> {
    try {
      const auth = await this.readWorkAuth()
      if (!auth?.accessToken || !auth.userId) return
      if (generation !== this.lifecycleGeneration || this.stopped) return
      // 身份边界未确立之前不跑:owner 还没被 tick 认定时,扫到的可能是上一个人的任务。
      if (this.activeOwnerUserId !== auth.userId) return
      const { nextDueAtMs } = await this.options.runScheduledTasks!({
        ownerUserId: auth.userId,
        accessToken: auth.accessToken,
        // `next_run_at` is written on the server's clock, by whichever device scheduled it (`@@@server-clock`).
        nowMs: serverNow(),
        deviceId: this.lastDeviceId,
      })
      if (generation !== this.lifecycleGeneration || this.stopped) return
      this.clearScheduledTasksTimer()
      if (nextDueAtMs === null || this.superviseTimer === null) return
      // setTimeout 的上限约 24.8 天;更远的到期时刻由监督 tick 的重排逐步逼近。
      const delayMs = Math.min(Math.max(0, nextDueAtMs - serverNow()), 2 ** 31 - 1)
      this.scheduledTasksTimer = setTimeout(() => {
        this.scheduledTasksTimer = null
        this.scheduleScheduledTasksRun()
      }, delayMs)
    } catch (error) {
      if (this.handleAuthExpired(error)) return
      this.options.warn?.(`[device-runtime] scheduled-tasks: ${(error as Error).message}`)
    }
  }

  // @@@independent-lease — 租约(90 s 过期)❌ 不能做 tick 的人质:一条 deliver 被 tick await 着跑几分钟,期间单飞的 tick
  // 一轮都进不来,租约一过期兄弟实例就会把这台**正在跑**的命令当孤儿收走再跑一遍。也 ❌ 不与设备心跳共用 flight ——
  // 心跳的能力探测超时会落一个只有新 tick 才能清的闩,而此刻恰恰没有新 tick。续租只是一条 RPC,不依赖能力探测。
  private async renewInstanceLeaseOnce(): Promise<void> {
    if (this.stopped || !this.lastDeviceId) return
    const generation = this.lifecycleGeneration
    try {
      const auth = await this.readWorkAuth()
      if (!auth?.accessToken || !auth.userId) return
      if (generation !== this.lifecycleGeneration || this.stopped || this.activeOwnerUserId !== auth.userId || !this.lastDeviceId) return
      const reading = await reportRuntimeInstanceHeartbeat(
        this.options.makeIdentityClient(auth.accessToken),
        this.instanceId,
        this.lastDeviceId,
        this.options.operationTimeouts,
      )
      this.lastLeaseRenewAt = this.readNowMs()
      this.options.onRuntimeLeaseRenewed?.()
      this.reportDeviceLeaseSweepAge(reading)
    } catch (error) {
      if (this.handleAuthExpired(error)) return
      this.options.warn?.(`[device-runtime] instance lease: ${(error as Error).message}`)
    }
  }

  // @@@5912 「设备离线」那个边沿由库里全局唯一的清扫者产生。它停了会**静默**地让所有设备永远显示在线 ——
  // 库里的读时闸(命令插入 RLS、presence payload)仍按租约求值,所以新鲜读不会错,错的是各客户端的缓存;
  // 而缓存错了没有任何人会报错。⇒ 由依赖它的这一侧说出来。阈值取一个完整的租约 TTL。
  // ❌ 不在客户端加「到点自己变暗」的兜底定时器 —— 那会把这个故障盖住。
  private reportDeviceLeaseSweepAge(reading: RuntimeInstanceHeartbeatReading): void {
    const ageSeconds = reading.deviceLeaseSweepAgeSeconds
    if (ageSeconds !== null && ageSeconds * 1000 <= DEVICE_ONLINE_STALE_MS) return
    this.options.warn?.(
      `[device-runtime] device lease sweeper is not running (last run ${
        ageSeconds === null ? 'unknown — the bookkeeping row is gone' : `${ageSeconds}s ago`
      }); offline devices will keep showing as online on every client until it comes back`,
    )
  }

  private scheduleLeaseRenewal(): void {
    if (this.activeLeaseRenewal) return
    const renewal = this.renewInstanceLeaseOnce().finally(() => {
      if (this.activeLeaseRenewal === renewal) this.activeLeaseRenewal = null
    })
    this.activeLeaseRenewal = renewal
  }

  // @@@independent-heartbeat - device liveness must not be hostage to the work tick. A long
  private async heartbeatOnce(): Promise<void> {
    if (this.stopped) return
    const generation = this.lifecycleGeneration
    try {
      const auth = await this.readWorkAuth()
      if (!auth?.accessToken || !auth.userId) return
      if (generation !== this.lifecycleGeneration || this.stopped) return
      if (this.activeOwnerUserId !== auth.userId) return
      const client = this.options.makeIdentityClient(auth.accessToken)
      await this.writeHeartbeatSingleFlight(
        client,
        {
          userId: auth.userId,
          deviceId: this.lastDeviceId ?? undefined,
          nowIso: this.options.nowIso,
          capabilities: this.options.capabilities,
          sessionDigest: this.options.sessionDigest,
          deviceActions: this.options.deviceActions,
          label: this.options.label,
          capabilityTimeoutMs: this.options.capabilityTimeoutMs,
          machineIdentifier: this.options.machineIdentifier,
          deviceIdCacheWriter: this.options.deviceIdCacheWriter,
          operationTimeouts: this.options.operationTimeouts,
        },
        this.env
      )
      this.lastHeartbeatAt = this.readNowMs()
      noteBackendAnswer(true) // the host's reading of backendReachability (no window needed)
    } catch (error) {
      // The independent heartbeat is where stale-online would otherwise hide: surface a permanent
      // auth loss here too (once), so the device can't keep heartbeating-then-failing in silence.
      if (this.handleAuthExpired(error)) return
      if (error instanceof DeviceCapabilityTimeoutError) this.heartbeatCapabilityTimedOut = true
      // A local capability read that timed out says nothing about the backend; any other failure is a failed reading.
      else noteBackendAnswer(false)
      this.options.warn?.(`[device-runtime] heartbeat: ${(error as Error).message}`)
    }
  }

  private readonly onScheduledTickResolved = (result: DeviceRuntimeHostTickResult): void => {
    if (!result.skipped) this.consecutiveTickFailures = 0
  }

  private readonly onScheduledTickRejected = (err: unknown): void => {
    // 逐 tick 明细已由 runTickOnce warn;这里只在连续失败到阈值时升级一次(避免风暴刷日志)。
    this.consecutiveTickFailures += 1
    if (this.consecutiveTickFailures === TICK_FAILURE_ESCALATE_AT) {
      this.options.warn?.(
        `[device-runtime] tick failed ${this.consecutiveTickFailures} times consecutively; cloud agent may be stalled (latest: ${(err as Error)?.message ?? String(err)})`,
      )
    }
  }

  private observeScheduledTick(tick: Promise<DeviceRuntimeHostTickResult>): void {
    if (this.scheduledTickObserver === tick) return
    this.scheduledTickObserver = tick
    void tick
      .then(this.onScheduledTickResolved, this.onScheduledTickRejected)
      .finally(() => {
        if (this.scheduledTickObserver === tick) this.scheduledTickObserver = null
      })
  }

  // 宿主自己发起的一轮(启动 / 排空跟进 / 失败重试 / 登录态变化 / 本机放回了行)。有 tick 在飞就排一个后续的,
  // 与 wake 事件走同一个入口 —— ❌ 不旁观在飞的那一轮:它取命令的时刻早于这次事件。
  private scheduleWorkTick(): void {
    if (this.stopped) return
    if (!this.ticking) {
      this.observeScheduledTick(this.tickOnce('event'))
      return
    }
    void this.requestCommandWake().catch(() => undefined)
  }

  private scheduleReconcileTick(): void {
    // 有 tick 在飞,这一拍就不必再跑:在飞的那一轮做的是同样的事。
    if (this.stopped || this.ticking) return
    this.observeScheduledTick(this.tickOnce('reconcile'))
  }

  private readonly scheduleHeartbeat = (): void => {
    if (this.activeHeartbeat || this.heartbeatCapabilityTimedOut) return
    const heartbeat = this.heartbeatOnce().finally(() => {
      if (this.activeHeartbeat === heartbeat) this.activeHeartbeat = null
    })
    this.activeHeartbeat = heartbeat
  }

  /** Settles when the heartbeat carrying the change has been written (or has failed; heartbeatOnce reports that). */
  private readonly notifyHostInfoChanged = (): Promise<void> => {
    if (this.stopped || this.heartbeatTimer === null) return Promise.resolve()
    // The heartbeat in flight may have read the facts before the change: one more once it is written.
    return (this.activeHeartbeat ?? Promise.resolve()).then(() => {
      this.scheduleHeartbeat()
      return this.activeHeartbeat ?? undefined
    })
  }

  // #4008 —— activity 的发布节律。与 work tick 同频,但**不与它共用 flight**:回合期间 work flight 是
  // pending 的,而正在跑的那个回合恰恰就是此刻唯一值得说出口的事实。单飞只防自己叠自己;鉴权由 provider
  // 自己缓存,这里不额外持有。best-effort:失败只告警,下一轮重来(publishedActivity 未记录 ⇒ 自动重试)。
  private readonly scheduleActivityPublish = (): void => {
    if (this.stopped) return
    // A state-change notification can arrive while the previous publish is awaiting the
    // identity write. Keep one follow-up request so a terminal transition cannot be lost.
    if (this.activeActivityPublish) {
      this.activityPublishQueued = true
      return
    }
    const generation = this.lifecycleGeneration
    const publish = this.publishAgentActivityOnce(generation).finally(() => {
      if (this.activeActivityPublish !== publish) return
      this.activeActivityPublish = null
      if (this.activityPublishQueued) {
        this.activityPublishQueued = false
        this.scheduleActivityPublish()
      }
    })
    this.activeActivityPublish = publish
  }

  // 逐个本机 agent 的维护,从认领命令的那条 tick 上搬到这里(activity 的 flight):三件事都随 agent 数线性增长,
  // 放在 tick 里就排在认领前面。令牌用 tick 最近一次拿到的 lastAuth,❌ 每 2 秒去问一次 provider。
  // 没做成的那一件按对账节拍重试 —— 从前它随 tick 重试,❌ 搬到 2 秒一轮的 flight 上就变成每 2 秒整批重来一遍。
  private async maintainLocalAgents(generation: number): Promise<void> {
    const auth = this.lastAuth
    if (!auth?.accessToken || auth.userId !== this.activeOwnerUserId) return
    if (this.options.ownerWorkAllowed && !await this.options.ownerWorkAllowed(auth.userId)) return
    // @@@push-fresh-session - owner 的 GoTrue 会话每次续期都轮换,本机 agent 的令牌档跟着换;令牌没变就没有要写的。
    // 有一档没写成就不记账,稍后整批重写。新建的 agent 由 provisioning 自己写它那一档。
    if (auth.accessToken !== this.runtimeSessionsAccessToken && this.readNowMs() >= this.runtimeSessionsRetryAt) {
      const synced = await syncAgentRuntimeSessions({
        env: this.env,
        accessToken: auth.accessToken,
        refreshToken: auth.refreshToken ?? null,
        ownerUserId: auth.userId,
      })
      if (synced) this.runtimeSessionsAccessToken = auth.accessToken
      else this.runtimeSessionsRetryAt = this.readNowMs() + this.superviseIntervalMs
    }
    // @@@activity-reconcile — 开机与每 activityReconcileIntervalMs 一次,拿云端的行对一遍账;没对成按对账节拍重试。
    const reconcileEveryMs = this.cloudReconciled ? this.activityReconcileIntervalMs : this.superviseIntervalMs
    if (!this.gateOpen(this.lastActivityReconcileAt, reconcileEveryMs, this.readNowMs())) return
    this.lastActivityReconcileAt = this.readNowMs()
    await pruneStaleGuestRecords({ env: this.env })
    // lastAuth 是上一轮 tick 拿的:队列空着时 tick 几分钟才一轮,它会过期(#1760)。对账很少跑,现取一份。
    const current = await this.readWorkAuth()
    if (!current?.accessToken || current.userId !== this.activeOwnerUserId) return
    this.cloudReconciled = await this.reconcileWithCloud(current, generation)
  }

  private async publishAgentActivityOnce(generation: number): Promise<void> {
    try {
      // 身份边界未确立之前不写:owner 还没被 tick 认定时,写出去的行可能属于上一个人。
      if (!this.activeOwnerUserId) return
      await this.maintainLocalAgents(generation)
      await this.publishLocalAgentActivity(generation)
    } catch (error) {
      if (this.handleAuthExpired(error)) return
      this.options.warn?.(
        `[device-runtime] activity publish failed: ${String((error as Error)?.message ?? error)}`,
      )
    }
  }

  private readonly start = (): void => {
    if (this.superviseTimer !== null) return
    if (!this.options.subscribeCommandWake) {
      // 宿主不轮询命令。没有事件源 = 启动之后再也收不到任何新命令,而且一声不响 —— 当场拒绝比静默变聋好。
      throw new Error(
        'device runtime host cannot start without subscribeCommandWake: commands are event-driven, ' +
          'a host with no wake source would never receive a new command',
      )
    }
    this.stopped = false
    // A failed backend write elsewhere in this process asks for a heartbeat now: if the backend is down, the edge arms.
    this.unbindBackendProbe = bindBackendProbe(this.scheduleHeartbeat)
    // ⚠️ 先装监督节拍再发首轮:首轮 tick 结尾的排空跟进以「监督节拍已装上」判定宿主在长跑。
    this.superviseTimer = setInterval(() => {
      // @@@safety-cadence — wake 订着时这一拍只是兜底,每 safetyIntervalMs 一次;没订着照旧每拍。
      const at = this.readNowMs()
      if (this.wakeSubscribed && !this.gateOpen(this.lastSafetyAt, this.safetyIntervalMs, at)) return
      this.lastSafetyAt = at
      this.scheduleReconcileTick()
      // 定时任务的周期重排:本机改的任务当场通知(notifyScheduledTasksChanged);别的设备改的,最迟一个兜底周期内生效。
      if (this.scheduledTasksPlanned) this.scheduleScheduledTasksRun()
    }, this.superviseIntervalMs)
    this.scheduleWorkTick()
    this.heartbeatTimerDueAt = this.readNowMs() + this.heartbeatIntervalMs
    this.heartbeatTimer = setInterval(() => {
      // 诊断:定时器实际触发比预定晚多少 ≈ 事件循环被堵了多久。
      const at = this.readNowMs()
      const lagMs = this.heartbeatTimerDueAt === null ? 0 : at - this.heartbeatTimerDueAt
      this.heartbeatTimerDueAt = at + this.heartbeatIntervalMs
      if (lagMs > HEARTBEAT_TIMER_LAG_WARN_MS) {
        this.options.warn?.(`[device-runtime] heartbeat timer fired ${lagMs} ms late (event loop lag; interval ${this.heartbeatIntervalMs} ms)`)
      }
      this.scheduleLeaseRenewal()
      this.scheduleHeartbeat()
    }, this.heartbeatIntervalMs)
    this.activityTimer = setInterval(this.scheduleActivityPublish, this.intervalMs)
    // 读数一变就宣告(宿主按 agent 的流)→ 立刻发布一次,不等下一格节律。
    this.unsubscribeAgentTurnState ??= this.options.runtimeBridge?.onAgentStatusChanged?.(() => {
      this.scheduleActivityPublish()
    }) ?? null
  }

  // 云端的行就是「已发布过什么」:一次批量读(每 200 个一发)拿回本机每个 agent 的那一行,填进 publishedActivity /
  // publishedRecentActions,随后的边沿发布只写与云端不一样的行。空闲且一致的 agent 一发写都没有 —— 一轮的代价不随
  // 空闲会话数长。从前这里给每个 agent 都重写一遍 online(10-22 一台 82 个 agent 的机器,每小时 2 508 发里只有 308 发
  // 是真变化):那是在给后端 180 s 的 derived_status 续命,而它的 offline 自 #2774(0.2.30)起总被 desired 盖过 ——
  // 在线只看设备行与 desired。
  // 删了的 agent 由这一读显式认出:remove_owned_agent 留的墓碑让主人照样读得到它,account_status='removed' ⇒
  // 收回名册行并交 cloud-removed 删除证明。'unauthorized' 分不清「别处删了」「不是我的」「还没铸出来」
  // ⇒ 只说一声、❌ 不删(写路径的 not writable 守卫照旧兜底)。
  private async reconcileWithCloud(auth: RuntimeAuth, generation: number): Promise<boolean> {
    try {
      const client = this.options.makeIdentityClient(auth.accessToken)
      const agentUserIds = await this.localPresenceAgentIds(auth.userId)
      for (let i = 0; i < agentUserIds.length; i += 200) {
        const chunk = agentUserIds.slice(i, i + 200)
        const { data, error } = await client.rpc('get_agent_presence_batch', { p_agent_user_ids: chunk })
        if (error) throw new Error(error.message)
        if (generation !== this.lifecycleGeneration || this.stopped) return false
        const results = (data as { results?: Record<string, { status?: string; presence?: unknown }> } | null)?.results ?? {}
        for (const agentUserId of chunk) {
          const row = results[agentUserId]
          // 契约:问了的每个 id 都有一条结果;少了 key 是契约坏了,❌ 猜成任何一种结局。
          if (!row) throw new Error(`presence batch omitted ${agentUserId}`)
          const presence = row.status === 'presence' ? parseAgentPresencePayload({ presence: row.presence }) : null
          if (!presence) {
            this.options.warn?.(`[device-runtime] presence of local agent ${agentUserId} is ${row.status}; left in the roster`)
          } else if (presence.accountStatus === 'removed') {
            if (presence.agentUserId !== agentUserId) throw new Error('Removed presence identity does not match its batch key')
            // The backend removed payload uses users.removed_at as updated_at, never a local clock.
            await this.dropLocalAgentByGuguUserId(agentUserId, 'cloud-removed', { userId: agentUserId, removedAt: presence.updatedAt })
            this.publishedActivity.delete(agentUserId)
          } else {
            this.publishedActivity.set(agentUserId, { activityStatus: presence.activityStatus, reading: presence.status,
              lastInteractedAt: presence.lastInteractedAt, modelName: presence.modelName,
              runtimeKind: presence.runtimeKind, runtimeLabel: presence.runtimeLabel })
            this.publishedRecentActions.set(agentUserId, { key: recentActionsKey({ actions: presence.recentActions, lastActionAt: presence.lastActionAt }), publishedAt: this.readNowMs() })
          }
        }
      }
      return true
    } catch (error) {
      if (error instanceof RuntimeAuthExpiredError) throw error
      this.options.warn?.(`[device-runtime] presence reconcile failed: ${String((error as Error)?.message ?? error)}`)
      return false
    }
  }

  // 本机要发布 presence 的 agent:有 gugu_user_id、非 cloud(cloud agent 跑在云 cage);#4277 别家账号的行留在名册里
  // 但不归本账号;#5331 公网身份还在飞的行云端还没有,❌ 去读也 ❌ 去写。
  private async localPresenceAgentIds(ownerUserId: string | null): Promise<string[]> {
    return agentsForOwner(await listAgents(this.env), ownerUserId)
      .filter((agent) => agent.gugu_user_id && agent.agent_type !== CLOUD_AGENT_TYPE && !agentCloudIdentityPending(agent) && this.publishRuntimeState.canPublish(agent.gugu_user_id))
      .map((agent) => agent.gugu_user_id)
  }

  /**
   * 这个 agent 在本机的读数 —— presence 发布的唯一依据(spec agent-status-writer:会话页状态写入者 → 宿主按
   * agent 的流 → 这里)。❌ 再取投递命令的执行区间或传输自己的回合追踪做「或」:两个事实源迟早给出两个答案。
   */
  private readonly agentStatusOf = (agentUserId: string): AgentStatusReading | null => {
    return this.options.runtimeBridge?.agentStatus?.(agentUserId) ?? null
  }

  /** 这个 agent 绑的会话最后一次有动静的时刻:与读数同一个来源(宿主按 agent 的流)。 */
  private readonly lastInteractedAtOf = (agentUserId: string): string | null => {
    return this.options.runtimeBridge?.lastInteractedAt?.(agentUserId) ?? null
  }

  /** #3938 这个 agent 此刻跑的模型:与读数同一个来源(宿主按 agent 的流)。 */
  private readonly modelNameOf = (agentUserId: string): string | null => {
    return this.options.runtimeBridge?.modelName?.(agentUserId) ?? null
  }

  private presenceFields(published: PublishedAgentStatus): Pick<AgentRuntimeStateWrite, 'activityStatus' | 'agentStatus' | 'agentStatusDetail' | 'lastInteractedAt' | 'modelName'> {
    return {
      activityStatus: published.activityStatus,
      agentStatus: published.reading?.status ?? null,
      agentStatusDetail: published.reading?.detail ?? null,
      lastInteractedAt: published.lastInteractedAt,
      modelName: published.modelName,
    }
  }

  private async recentActionsForAgent(agentUserId: string): Promise<{ actions: string[]; lastActionAt: string | null } | null> {
    return await this.options.runtimeBridge?.recentActionsForAgent?.(agentUserId) ?? null
  }

  private async publishLocalAgentActivity(generation: number): Promise<void> {
    try {
      const agentUserIds = await this.localPresenceAgentIds(this.activeOwnerUserId)
      const recentSnapshots = new Map<string, { actions: string[]; lastActionAt: string | null } | null>(
        await Promise.all(agentUserIds.map(async (id) => [id, await this.recentActionsForAgent(id)] as const)),
      )
      // 本机拿不到这个 agent 的近况(没有活会话)= 没有可说的,❌ 当成「变成空了」去写(那一写 SQL 侧 COALESCE 成原值)。
      const recentActionsChanged = (id: string): boolean => {
        const recent = recentSnapshots.get(id) ?? null
        return recentActionsPublication(this.publishedRecentActions.get(id), recent, this.readNowMs()) !== null
      }
      // 这条路每 2 秒走一轮,而它真正要写的时刻一次回合只有两个。所以**先判有没有变化,
      // 再决定要不要造客户端** —— 无条件 makeIdentityClient 会在空闲期每 2 秒造一个,
      // 纯浪费(而且它正好落在 owner 抱怨资源负载的那条路上)。
      // #4008 鉴权也在这道闸之后才取:没有要写的东西就不该去碰鉴权,否则空闲期每 2 秒问一次令牌。
      const somethingChanged = agentUserIds.some(
        (id) => !samePublishedStatus(this.publishedActivity.get(id), publishedStatusOf(this.agentStatusOf(id), this.lastInteractedAtOf(id), this.modelNameOf(id))),
      ) || agentUserIds.some(recentActionsChanged) || [...this.publishedActivity.keys()].some((id) => !agentUserIds.includes(id))
      if (!somethingChanged) return
      const auth = await this.readWorkAuth()
      if (!auth?.accessToken || !auth.userId) return
      if (generation !== this.lifecycleGeneration || this.stopped) return
      if (this.activeOwnerUserId !== auth.userId) return
      const client = this.options.makeIdentityClient(auth.accessToken)
      const reportRuntimeState = this.makeRuntimeStateReporter(client)
      await publishAgentStatusTransitions({
        agentUserIds,
        published: this.publishedActivity,
        statusOf: this.agentStatusOf,
        lastInteractedAtOf: this.lastInteractedAtOf,
        modelNameOf: this.modelNameOf,
        report: async (agentUserId, published) => {
          return reportRuntimeState({
            agentUserId,
            ...this.presenceFields(published),
            runtimeKind: 'gugu',
            runtimeLabel: hostname(),
          })
        },
        shouldPublish: recentActionsChanged,
        shouldBail: () => generation !== this.lifecycleGeneration || this.stopped,
        warn: this.options.warn
      })
    } catch (error) {
      // @@@4395 auth 永久失效是**终态**,必须逃出这层 catch 交给外层的 @@@auth-expired-once 守卫。
      // 原先这里无差别吞掉:外层 publishAgentActivityOnce 的 handleAuthExpired 因此永远等不到它,
      // 一次性的「请重新登录」被 activityTimer(2s)变成无限刷屏 —— 用户侧表现为提示不断重复。
      if (error instanceof RuntimeAuthExpiredError) throw error
      this.options.warn?.(`[device-runtime] activity edge publish failed: ${String((error as Error)?.message ?? error)}`)
    }
  }

  private readonly quiesceOwnerForClosure = async (ownerId: string): Promise<void> => {
    if (!this.options.ownerWorkAllowed || await this.options.ownerWorkAllowed(ownerId)) throw new Error('Account closure work admission is not paused')
    const detach = () => {
      if (this.activeOwnerUserId !== ownerId) return
      this.unsubscribeCommandWake(); this.unsubscribeDeviceRpc(); this.unsubscribeOwnedAgentChanges()
      this.clearScheduledTasksTimer()
      this.lastLeaseRenewAt = null
      if (this.lastAuth?.userId === ownerId) this.lastAuth = null
    }
    detach()
    // Do not stop the shared publisher, rewrite its owner or abort a possible B
    // generation. New A work is refused by the persisted native admission gate.
    await Promise.allSettled([this.activeTick, this.activeScheduledTasksRun, this.activeLeaseRenewal,
      this.activeActivityPublish, this.activeHeartbeat, ...this.heartbeatFlights.values()].filter((flight): flight is Promise<void> | Promise<DeviceRuntimeHostTickResult> => flight !== null))
    if (await this.options.ownerWorkAllowed(ownerId)) throw new Error('Account closure work admission changed while draining')
    detach()
  }

  private readonly stop = async (): Promise<void> => {
    const runningTick = this.activeTick
    const ownerAtStop = this.activeOwnerUserId
    const deviceAtStop = this.lastDeviceId
    this.stopped = true
    const unbindBackendProbe = this.unbindBackendProbe
    unbindBackendProbe?.()
    this.unbindBackendProbe = null
    this.lifecycleGeneration += 1
    this.activeTickAbortController?.abort(new Error('device runtime host stopped'))
    if (this.superviseTimer !== null) clearInterval(this.superviseTimer)
    this.superviseTimer = null
    this.clearDrainFollowUp()
    this.clearUnannouncedVerdict()
    this.clearScheduledTasksTimer()
    // 下一次 start() 是一个新的生命周期:第一次确立 owner 边界之后要重新排一次定时任务。
    this.scheduledTasksPlanned = false
    this.workFailureStreak = 0
    this.wakeSubscribeFailures = 0
    this.queueBelievedEmpty = false
    if (this.heartbeatTimer !== null) clearInterval(this.heartbeatTimer)
    this.heartbeatTimer = null
    this.heartbeatTimerDueAt = null
    this.lastHeartbeatLandedAt = null
    if (this.activityTimer !== null) clearInterval(this.activityTimer)
    this.activityTimer = null
    const unsubscribeAgentTurnState = this.unsubscribeAgentTurnState
    unsubscribeAgentTurnState?.()
    this.unsubscribeAgentTurnState = null
    this.unsubscribeCommandWake()
    this.unsubscribeDeviceRpc()
    this.unsubscribeOwnedAgentChanges()
    this.lastAuth = null
    if (runningTick) await runningTick.catch(() => undefined)
    // 定时任务那一轮从前是在 tick 里被 await 的;现在它有自己的 flight,停机同样要等它落地 ——
    // 否则它会在宿主已经拆掉之后继续拿着旧令牌写库(推进了排期却还没入队 = 丢一次运行)。
    if (this.activeScheduledTasksRun) await this.activeScheduledTasksRun.catch(() => undefined)
    if (this.activeLeaseRenewal) await this.activeLeaseRenewal
    if (this.activeActivityPublish) await this.activeActivityPublish.catch(() => undefined)
    // 在路上的心跳先落地:它写的是「在线」,落在下面那一句之后就又把这台标回在线了。
    await Promise.all([...this.heartbeatFlights.values()].map((flight) => flight.catch(() => undefined)))
    // 这台机器要走了:设备行当场标离线(#156),名下别的设备马上看见,❌ 等两分钟租约过期、看起来和崩溃一样。
    // 停机**不**逐个把本机 agent 标 offline:读方看的在线 / 离线只来自设备行与 desired(#5912),这一行就够了;
    // 逐个写只换来退出要等 N 个请求(owner 178 个 agent 时撞满 5 秒上限)。
    if (ownerAtStop && deviceAtStop) await this.announceOffline(ownerAtStop, deviceAtStop)
  }

  private async announceOffline(ownerUserId: string, deviceId: string): Promise<void> {
    try {
      const auth = await this.options.authProvider.getAuth()
      if (!auth?.accessToken || auth.userId !== ownerUserId) return
      const client = this.options.makeIdentityClient(auth.accessToken)
      // 先注销自己这个实例,再看兄弟:两个一起停(关机)时,后看的那个一定看得见先走的已经走了,至少有一个说离线。
      await retireRuntimeInstance(client, this.instanceId, this.options.operationTimeouts)
      // 同账号同机的别的实例共用这一行(#5041):它还活着,这台机器就没走 ——
      // ❌ 替它说离线(要等它下一拍心跳才写回在线,中间别的设备都读成离线)。
      // `last_heartbeat_at` is the database's clock (`@@@server-clock`).
      const live = await readLiveDeviceRuntimeInstanceIds(client, deviceId, serverNow(), this.options.operationTimeouts)
      live.delete(this.instanceId)
      if (live.size > 0) return
      await markDeviceOffline(client, deviceId, {
        nowIso: this.options.nowIso,
        operationTimeouts: this.options.operationTimeouts,
      })
    } catch (error) {
      // 说不出去(断网、令牌没了):别处照旧在租约过期后看见它离线。
      this.options.warn?.(`[device-runtime] could not mark this device offline on stop: ${(error as Error).message}`)
    }
  }

  private readonly getDebugSnapshot = (): DeviceRuntimeHostDebugSnapshot => {
    return {
      status: this.stopped ? 'stopped' : this.ticking ? 'ticking' : this.superviseTimer ? 'running' : 'idle',
      started: this.superviseTimer !== null,
      ticking: this.ticking,
      hasAuth: this.lastAuth !== null,
      authExpired: this.authExpired,
      commandWakeSubscribed: this.wakeSubscribed,
      queuedCommandWake: this.queuedCommandWake !== null,
      drainFollowUpArmed: this.drainFollowUpTimer !== null,
      lastDeviceId: this.lastDeviceId,
      lastTickAt: this.lastTickAt,
      lastError: this.lastError
    }
  }

  // 没在长跑(还没 start / 已 stop)就没有可通知的对象:start() 自己会发首轮。
  private readonly notifyWork = (): void => {
    if (this.superviseTimer === null) return
    this.scheduleWorkTick()
  }

  createHost(): DeviceRuntimeHost {
    return {
      getRuntimeLease: () => !this.stopped && this.activeOwnerUserId && this.lastDeviceId && this.lastLeaseRenewAt !== null
        && this.readNowMs() - this.lastLeaseRenewAt < RUNTIME_INSTANCE_STALE_MS
        ? { ownerId: this.activeOwnerUserId, deviceId: this.lastDeviceId, runtimeInstanceId: this.instanceId }
        : null,
      // 停了(或正在停)就不再起新的一轮:那一轮会重新订阅、到点写一拍「在线」,把停机时标的离线又翻回去。
      instanceId: this.instanceId,
      beginAgentRemoval: this.publishRuntimeState.beginRemoval,
      tickOnce: () => (this.stopped ? Promise.resolve({ skipped: true }) : this.tickOnce('event')),
      notifyAuthChanged: this.notifyWork,
      notifyCommandsChanged: () => {
        this.noteCommandAnnouncement()
        this.notifyWork()
      },
      notifyHostInfoChanged: this.notifyHostInfoChanged,
      notifyScheduledTasksChanged: () => {
        if (this.superviseTimer === null || this.stopped) return
        if (this.activeScheduledTasksRun) {
          this.scheduledTasksAgain = true
          return
        }
        this.scheduleScheduledTasksRun()
      },
      start: this.start,
      stop: this.stop,
      quiesceOwnerForClosure: this.quiesceOwnerForClosure,
      getDebugSnapshot: this.getDebugSnapshot,
    }
  }
}

export function createDeviceRuntimeHostLoop(options: DeviceRuntimeHostOptions): DeviceRuntimeHost {
  return new DeviceRuntimeLoop(options).createHost()
}
