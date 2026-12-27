import { customModelEffortCapability } from '@gugu/session-core/models/custom-model'
import { platformTicketEfforts } from './platform-efforts'
import { egress } from '@gugu/core/shared/egress'
import { PlatformClosureReleaseProofs, performPlatformRelease } from './platform-release-proof'
import type { SessionBootTasks } from '@gugu/core/shared/sessionBootTasks'
import { writeSessionSettingsFile, SESSION_SETTINGS_FILE_PREFIX as SETTINGS_FILE_PREFIX } from './session-settings-file'
import { CLAUDE_TUI_BASE_SETTINGS } from './claude-tui-settings'
// @@@sessionpage TASKPAGE-FUSION — platform model quota for session-page sessions.
//
// The session page ships every agent the session backend supports, and each one spawns through the same
// pty hook. So platform access is applied there, once, for whatever provider is starting:
// the session's gugu agent identity decides whether this run uses the user's own setup,
// their BYOK provider, or Gugu's platform quota, and only the last one injects anything.
//
// Nothing here names an agent. An agent becomes eligible by declaring `sessionBundle.platform`
// in its plugin (see platformProtocolForEngine); this module only asks the shared
// resolver what environment that decision produces, so onboarding one more agent never
// means editing this file.

import type { Server } from 'node:http'
import { createHash, randomUUID } from 'node:crypto'
import { readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { AgentModelSelection, RuntimeAuthProvider } from '@gugu/core'
import type { AcpPlatformInjection } from '@gugu/session-core/acp'
import { MODEL_CONFIG_DIALECT, platformArmedEffort, type HarnessSessionSurface, type PlatformCallableRoutes, type PlatformProvider } from '@gugu/session-core/agents/plugins'
import {
  codexPlatformProviderArgs,
  pluginRegistry,
  resolveSessionpageCredentialLifecycle,
  type CodexPlatformAuthRequest,
} from '@gugu/session-plugins/agents'
import {
  buildAcpModelCapability,
  materializeModelCapability,
  positiveWindow,
  providerDeliversModelViaConfigFile,
  sessionContextWindow,
  type SessionModelCapability,
} from '../capability-bundle'
import {
  dialectModelArgsTargetVisibleClient,
  findInjectionContract,
  injectionDialectForEngine,
  hasCredentialSink,
  platformProtocolForEngine,
  needsSettingsDocument,
  settingsDocumentGoesOnVisibleClientArgv,
  terminalSettingsOnly,
  type InjectionSurface,
} from '../engine-injection-contract'
import {
  checkpointPlatformModelAccess,
  claimPlatformAccessForThisProcess,
  issuePlatformModelAccess,
  markPlatformAccessDetached,
  renewPlatformModelAccess,
  modelAccessFailureReason,
  resolveAgentModelLaunch,
  revokePlatformModelAccess,
} from '../model-access'
import { guguCatalogReasonCode, guguReasonInText } from '@gugu/session-core/session-record/contract'
import { createLogger } from '../lib/logger'
import { getSessions } from '../session/main/core/sessions/getSessions'
import { openToSandbox } from '../foundation/session-sandbox'
import { agentEndpointServer, EndpointPorts, listenStable, PersistedRecords, PrivateJsonFile, storedSecret, type EndpointLog } from '../foundation/stable-endpoint'
import { recordModelSource } from '../session/main/core/usage/model-source-recorder'
import { guguAgentUserIdForSession } from './sessionpage-session-agent'
import type { PlatformCredentialRuntimeObservation } from './sessionpage-platform-recovery'
import { activeIssueBackoff, clearPlatformIssueBackoff, PlatformCredentialUnavailableError, recordIssueFailure } from './platform-issue-backoff'
import { hostCopy } from '../host-locale-store'
import { hostText } from '../../shared/host-localization'
import { quoteShellArg } from '../foundation/shell-escape'
import { serverNow } from '@gugu/core/shared/serverClock'

import { presentedRelayCredentials, proxyPlatformCredentialRequest, withinCredentialDeadline } from '../foundation/platform-credential/platform-credential-proxy'
import { forgetReviewRoute, reviewDivert } from '../session/main/core/agents/review-routes'
import { previousModelCompaction, rewriteForSwitchedModel } from '../session/main/core/agents/model-switch-request'
import { sessionPlatformModel } from '../session/main/core/sessions/platform-model-selection'
import { releaseCustomModelForwarders } from '../session/main/core/agents/custom-model-forwarder'
export { keepCustomModelForwarder } from '../session/main/core/agents/custom-model-forwarder'
import { releaseConversionRouters } from '../session/main/core/agents/conversion-routers'
import {
  armReviewer, claudeReviewRunContext, platformReviewCandidates, readUserModelAllowlist, resolveHostClaudeReviewer,
  type ClaudeReviewRunContext,
} from '../session/main/core/agents/claude-reviewer'
import { edition } from '@gugu/edition/main'
import type { TicketPayer } from '@gugu/edition-api/contract/main'
import { requireRuntimeAuth, RUNTIME_AUTH_REFRESH_TIMEOUT_MS } from '@gugu/core'
import { dataPath } from '@gugu/core/local/state/localData'
import type { InboxStartRefusal } from '@gugu/core/local/agent/agentInboxReader'

export { classifyCredentialIssueFailure, clearPlatformIssueBackoff, credentialIssueBackoffMs, resetPlatformIssueBackoffsForTest } from './platform-issue-backoff'

const log = createLogger('sessionpage/platform-model')

/** Sessions holding a platform token, so the token is released when the session ends. */
const activeAccessSessions = new Map<string, {
  payer?: TicketPayer
  accessSessionId: string
  authProvider: RuntimeAuthProvider
  desktopAuthKnown?: Promise<void>
  /** 在途保活定时器(只在中转上有请求没回完时存在,见 holdLeaseWhileInFlight);会话一结束就必须清掉。 */
  keepAliveTimer?: ReturnType<typeof setTimeout>
  /** Relay requests whose response has not ended yet. */
  inFlight?: number
  /** Coalesce concurrent on-use renewals of the same lease. */
  renewalPromise?: Promise<void>
  /** Coalesce duplicate provider stop events for the same turn boundary. */
  checkpointPromise?: Promise<void>
  /** Another boundary arrived while the current checkpoint was in flight; run one trailing pass. */
  checkpointRequested?: boolean
  /** When the current lease (issue or last renew) started, on the server's clock; its half-life is where a use renews it. */
  leaseStartedAt: number
  /** 这次会话的 settings 覆盖文件(含中转令牌),会话结束时删除。 */
  settingsPath?: string
  /** A `credential-helper` session's ticket command (0600 data file) and the 0600 curl config holding the endpoint secret. */
  credentialConfigPath?: string
  helperPath?: string
  credentialRoute: string
  /** Current upstream credential and relay; loopback proxy consumers never receive either directly. */
  token: string
  relayUrl: string
  /** A failed renewal is repaired by the next helper request instead of serving a known-stale token. */
  renewalFailedAt?: number
  /**
   * 这一档走不到的网关别名(签发 / 续期回的 `membership_locked`,#7056 会员中途到期、#7092 免费档指定了会员模型);
   * 没有 = undefined。每次签发、续期重算;变了就告诉界面(刷新目录,通用模式那一行说清、给去路)。
   */
  membershipLocked?: readonly string[]
  /** Claude may ask for a token from several concurrent requests; issue one replacement only. */
  rotationPromise?: Promise<boolean>
  agentUserId?: string
  providerId: string
  modelId?: string
  protocol?: import('@gugu/core').ModelAccessProtocol
  /** 这条会话跑在哪个界面上 —— 按界面回收令牌时要用(ACP 运行时进程没了,只该收 Chat UI 那批)。 */
  surface: InjectionSurface
  /** 签发时返回给宿主的完整 launch,reopen 复用 live 推理进程时原样取回(见 heldPlatformModelForSession)。 */
  launch: SessionpagePlatformModel
  observationSink?: (observation: PlatformCredentialRuntimeObservation) => void
}>()

const platformClosureReleaseProofs = new PlatformClosureReleaseProofs()
/** Unit fixtures reuse synthetic access ids; production tickets are unique. */
export function clearPlatformClosureProofsForTest(): void { platformClosureReleaseProofs.clearForTest() }

/**
 * #6264 由宿主供给凭据的终端会话(claude 的取票脚本、回环代理)活过宿主进程重启。
 *
 * 这类会话里 agent 手里握着的不是网关令牌,而是「去哪个本机地址、带哪个口令、走哪条路由」来要票 ——
 * 取票脚本、装口令的 curl 配置、settings 文档都是启动时写好的文件。以前宿主一退就把它们连同票一起收掉
 * (「宿主一走就断粮」),tmux 里还活着的 agent 下一轮必然失败。现在照 stable-endpoints 的做法:
 *  · 回环端点绑回同一个端口,口令落盘(0600)不再每个进程随机;
 *  · 每条这样的会话记一行(0600):路由、文件路径、票的 id 与签发身份 —— ❌ 令牌本身不落盘;
 *  · 宿主退出时,tmux 里还活着的会话的票不撤,账本行标 detached(与写进进程环境的那类同一个机制);
 *  · 新宿主在绑回端口**之前**把路由认回来,并把账本行改记本进程(结清巡检不再碰它);第一次有人来要票时
 *    以同一条会话的身份重签一张(keepFromSessionId,旧票随即撤销结清)—— 计费仍归这条会话,不重不漏。
 * 没配置(测试、没有数据目录)时一切照旧。
 */
type PersistedRelaySession = {
  payer?: TicketPayer
  /** conversation id */
  key: string
  accessSessionId: string
  credentialRoute: string
  settingsPath?: string
  credentialConfigPath?: string
  helperPath?: string
  expiresAt: string | null
  agentUserId?: string
  providerId: string
  modelId?: string
  protocol?: import('@gugu/core').ModelAccessProtocol
  surface: InjectionSurface
}

type RelayPersistence = {
  dataDir: string
  ports: EndpointPorts
  secret: PrivateJsonFile<{ secret?: string }>
  sessions: PersistedRecords<PersistedRelaySession>
  log: EndpointLog
}

let relayPersistence: RelayPersistence | null = null

/**
 * 宿主启动时调一次(在任何会话要票之前)。认回从这一刻起就是「挂着」的:等它的人(终端腿判沿用、启动结清)
 * 一直等到 restorePlatformRelaySessions 跑完 —— ❌ 靠「唤醒总在认回开跑之后」这种隐含的先后。
 */
export function configurePlatformRelayPersistence(input: { dataDir: string; log: EndpointLog }): void {
  relayPersistence = {
    dataDir: input.dataDir,
    ports: new EndpointPorts(input.dataDir),
    secret: new PrivateJsonFile(dataPath(input.dataDir, 'platform-relay-secret.json')),
    sessions: new PersistedRecords<PersistedRelaySession>(dataPath(input.dataDir, RELAY_SESSIONS_FILE)),
    log: input.log,
  }
  relayRestore = new Promise<RelayRestoreInput>((resolve) => { beginRelayRestore = resolve }).then(restoreRelaySessions)
}

/** Test seam. */
export function resetPlatformRelayPersistenceForTest(): void {
  platformClosureReleaseProofs.clearForTest()
  relayPersistence = null
  relayRestore = null
  beginRelayRestore = null
  credentialEndpoint?.server.close()
  // A real host exit also tears down active responses, not only the listener.
  credentialEndpoint?.server.closeAllConnections()
  credentialEndpoint = undefined
  credentialRoutes.clear()
  for (const held of activeAccessSessions.values()) if (held.keepAliveTimer) clearTimeout(held.keepAliveTimer)
  activeAccessSessions.clear()
}

function persistRelaySession(sessionId: string): void {
  const held = activeAccessSessions.get(sessionId)
  if (!relayPersistence || !held?.credentialRoute || held.surface !== 'tui') return
  relayPersistence.sessions.put({
    key: sessionId,
    accessSessionId: held.accessSessionId,
    ...(held.payer ? { payer: held.payer } : {}),
    credentialRoute: held.credentialRoute,
    ...(held.settingsPath ? { settingsPath: held.settingsPath } : {}),
    ...(held.credentialConfigPath ? { credentialConfigPath: held.credentialConfigPath } : {}),
    ...(held.helperPath ? { helperPath: held.helperPath } : {}),
    expiresAt: held.launch.expiresAt,
    ...(held.agentUserId ? { agentUserId: held.agentUserId } : {}),
    providerId: held.providerId,
    ...(held.modelId ? { modelId: held.modelId } : {}),
    ...(held.protocol ? { protocol: held.protocol } : {}),
    surface: held.surface,
  })
}

const RELAY_SESSIONS_FILE = 'platform-relay-sessions.json'

/**
 * @@@shared-tmpdir - 一个临时目录是这个用户所有咕咕进程共用的:窗口进程、每个账号进程(数据目录
 * `<档案>/accounts/<id>`)、以及另一套安装(正式版旁边的 Beta)。台账却是各记各的 ⇒ 只照自己那一份收尸,
 * 就会删掉别的进程留给 tmux 里终端会话的文件,那个 agent 下一次请求模型就失败。
 * 所以:收尸看本安装名下全部台账;文件名带安装标记,别的安装的文件不归这里收。
 */
function installationRoot(dataDir: string): string {
  const parent = dirname(dataDir)
  return basename(parent) === 'accounts' ? dirname(parent) : dataDir
}

const installationTag = (dataDir: string) =>
  `i${createHash('sha256').update(installationRoot(dataDir)).digest('hex').slice(0, 8)}`

/** 临时文件名里「谁写的」那一段:`<pid>[-<安装标记>]-<一次性随机段>`。 */
function platformFileStem(): string {
  const tag = relayPersistence ? `-${installationTag(relayPersistence.dataDir)}` : ''
  return `${process.pid}${tag}-${randomUUID().slice(0, 8)}`
}

const ofAnotherInstallation = (tag: string | undefined, own: string | undefined) =>
  /^i[0-9a-f]{8}$/.test(tag ?? '') && tag !== own

/** 这一轮收尸认哪些文件是有主的。没有数据目录(终端宿主,不落台账)= 一份台账都没有、也不认领带标记的文件。 */
async function sweepOwnership(dataDir: string | undefined): Promise<{ keep: Set<string>; installation?: string }> {
  return dataDir ? { keep: await persistedRelayFiles(dataDir), installation: installationTag(dataDir) } : { keep: new Set() }
}

/** 本安装任何一份台账记着的文件:那些 agent 还在 tmux 里用,开机收尸不能收。读不出账号目录就抛(整轮不收)。 */
async function persistedRelayFiles(dataDir: string): Promise<Set<string>> {
  const root = installationRoot(dataDir)
  const accounts = await readdir(dataPath(root, 'accounts')).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const files = new Set<string>()
  for (const dir of [root, ...accounts.map((id) => dataPath(root, 'accounts', id))]) {
    for (const record of new PersistedRecords<PersistedRelaySession>(dataPath(dir, RELAY_SESSIONS_FILE)).list()) {
      for (const file of [record.settingsPath, record.credentialConfigPath, record.helperPath]) if (file) files.add(file)
    }
  }
  return files
}

type RelayRestoreResult = { restored: string[]; dropped: string[] }

type RelayRestoreInput = {
  bootTasks?: SessionBootTasks
  authProvider: RuntimeAuthProvider
  liveSessions: () => Promise<ReadonlySet<string>>
  desktopAuthKnown?: Promise<void>
}

let relayRestore: Promise<RelayRestoreResult> | null = null
let beginRelayRestore: ((input: RelayRestoreInput) => void) | null = null

/**
 * 新宿主启动:把上一个宿主留下的、会话仍在 tmux 里跑的那几条认回来 —— **在绑回回环端口之前**,
 * 端口一通,旧 agent 的取票请求就有人答。会话已经不在的,收掉它的文件与记录(它的票由账本结清)。
 *
 * 只读本机(盘、tmux、本机账本文件),❌ 不碰网络、不等登录 —— 所以它一定落定;但 tmux 名与账本键是 boot 里段 2 迁移改的,
 * 调用方等 boot 跑完再起它(#7120:先读会把旧名下活着的会话判死)。终端腿判「沿用手里那份」之前
 * 先等它(`platformRelaySessionsRestored`):tmux 里的 agent 一敲早绑的 MCP 端口就会唤醒会话,
 * 认回还没落定时内存里没有那份票,唤醒就会另签一张(PR-7 开机读数:三张同秒签、网关池拒掉其中一张,
 * 被盖掉的 detached 票漏到下次启动才结清)。认回时把账本行改记本进程(也只是本机文件),所以它必须早于
 * settleResidualPlatformModelAccess,结清就不会撤它。
 */
export function restorePlatformRelaySessions(input: RelayRestoreInput): Promise<RelayRestoreResult> {
  // 没配落盘:没有要认回的(restoreRelaySessions 当场返回空)。配了:接上 configure 时挂着的那一个,只跑一次。
  if (!relayRestore || !beginRelayRestore) return restoreRelaySessions(input)
  beginRelayRestore(input)
  return relayRestore
}

/**
 * 认回落定。每个终端会话起步都等它;落定之后立即返回。没配落盘 = 当场落定。
 * 认回失败由发起它的那一处记下,这里只管先后。
 */
export async function platformRelaySessionsRestored(): Promise<void> {
  await relayRestore?.catch(() => undefined)
}

async function restoreRelaySessions(input: RelayRestoreInput): Promise<RelayRestoreResult> {
  const result: RelayRestoreResult = { restored: [], dropped: [] }
  const persistence = relayPersistence
  if (!persistence) return result
  const records = persistence.sessions.list()
  if (records.length === 0) return result
  let live: ReadonlySet<string>
  try {
    live = await input.liveSessions()
  } catch (error) {
    // 读不出 tmux:这一轮谁都不动(不认回、也不丢),下次启动再判 —— ❌ 当成「都不在」。
    persistence.log.warn('读不出 tmux 会话,平台转发口这一轮不认回', { error: String(error) })
    return result
  }
  for (const record of records) {
    const restore = async () => {
    if (activeAccessSessions.has(record.key)) return
    if (!live.has(record.key)) {
      persistence.sessions.remove(record.key)
      await Promise.all([record.settingsPath, record.credentialConfigPath, record.helperPath]
        .filter((file): file is string => Boolean(file))
        .map((file) => rm(file, { force: true }).catch((error: unknown) => {
          // A credential config among them stays on disk: said, never silently.
          persistence.log.warn('平台转发口:丢弃的会话有文件删不掉,留在了磁盘上', { sessionId: record.key, file, error: String(error) })
        })))
      result.dropped.push(record.key)
      return
    }
    try {
      await claimPlatformAccessForThisProcess(record.accessSessionId)
    } catch (error) {
      // 账本里没有这张票了(已被结清):认回也拿不到钱包,让第一次要票时重签(rotate 会带同一条会话的身份)。
      persistence.log.warn('认回的平台票不在账本里,第一次要票时重签', { sessionId: record.key, error: String(error) })
    }
    platformClosureReleaseProofs.open(record.key, record.accessSessionId)
    credentialRoutes.set(record.credentialRoute, record.key)
    activeAccessSessions.set(record.key, {
      ...(edition.funding.stored(record) ? { payer: edition.funding.stored(record) } : {}),
      accessSessionId: record.accessSessionId,
      authProvider: input.authProvider,
      desktopAuthKnown: input.desktopAuthKnown,
      // 令牌没落盘:置空并标「续期失败」,第一次有人来要票时 credentialForRuntimeRequest 以同一条会话重签。
      token: '',
      relayUrl: '',
      renewalFailedAt: Date.now(),
      leaseStartedAt: 0,
      settingsPath: record.settingsPath,
      credentialConfigPath: record.credentialConfigPath,
      helperPath: record.helperPath,
      credentialRoute: record.credentialRoute,
      agentUserId: record.agentUserId,
      providerId: record.providerId,
      modelId: record.modelId,
      protocol: record.protocol,
      surface: record.surface,
      launch: {
        ...NOT_ON_PLATFORM,
        accessSessionId: record.accessSessionId,
        expiresAt: record.expiresAt,
        settingsDocumentPath: record.settingsPath ?? null,
      },
    })
    result.restored.push(record.key)
    }
    if (input.bootTasks) await input.bootTasks.run('relay-restore', record.key, restore)
    else await restore()
  }
  if (result.restored.length > 0) await ensureCredentialEndpoint()
  persistence.log.info('平台转发口:认回重启前的终端会话', { restored: result.restored.length, dropped: result.dropped.length })
  return result
}

/** Current lease generation for host recovery's late-result guard. */
export function platformCredentialGenerationForSession(sessionId: string): string | null {
  return activeAccessSessions.get(sessionId)?.accessSessionId ?? null
}

/**
 * 把这次会话的 settings 覆盖写成一个**只有本人可读**的临时文件,返回它的路径。
 *
 * 为什么是文件不是内联 JSON:文档里有这次会话的中转令牌。`--settings` 两种形式官方都支持(CLI
 * reference:「a path to a settings JSON file or an inline JSON string」),但内联那种会把令牌写进
 * 命令行 —— 进程表里人人可读,而本仓给凭据定的规矩恰恰是「只走环境,绝不进 argv」。文件形式顺带
 * 也躲开了 Windows 上 cmd.exe 的引号转义(quoteForCmdExe 把 `"` 转成 `^"`,在双引号内是字面量,
 * claude 会起不来或干脆忽略这个参数 —— 那就退回原来的 bug)。
 *
 * 0600 + 一次性文件名;会话结束时由 releasePlatformModelForSession 删掉,进程没能走到那一步
 * (被强杀、断电)时由下次启动的 sweepStalePlatformSettingsFiles 收尸。
 *
 * 文件名带 pid 和一次性随机段,而不是会话 id 的哈希:哈希名是可预测的,同机上别的进程能算出来;
 * 带 pid 才让「这份是谁的、那个谁还活着吗」可判,收尸时不会误删另一个正在跑的实例的文件。
 */
const CREDENTIAL_FILE_PREFIX = 'gugu-platform-credential-'

type CredentialEndpoint = {
  server: Server
  started: Promise<{ baseUrl: string; secret: string }>
  secret: string
}

const credentialRoutes = new Map<string, string>()
let credentialEndpoint: CredentialEndpoint | undefined

function credentialRequestAuthorized(request: import('node:http').IncomingMessage, secret: string): boolean {
  return presentedRelayCredentials(request.headers).includes(secret)
}

/** 宿主听「这条会话的哪些模型被会员档收掉了」(#7056):界面据此刷新目录、在下一轮之前停下说清。 */
let membershipListener: ((change: { sessionId: string; locked: readonly string[] }) => void) | null = null

export function configurePlatformMembershipListener(
  listener: ((change: { sessionId: string; locked: readonly string[] }) => void) | null,
): void {
  membershipListener = listener
}

function noteMembershipLocked(
  sessionId: string,
  held: { membershipLocked?: readonly string[] },
  locked: readonly string[],
): void {
  const before = held.membershipLocked ?? []
  held.membershipLocked = locked.length ? locked : undefined
  if (before.length === locked.length && before.every((alias) => locked.includes(alias))) return
  log.warn({ sessionId, locked }, locked.length ? '会员档收掉了这条会话的部分模型' : '这条会话的模型已不再受会员档限制')
  membershipListener?.({ sessionId, locked })
}

async function proxyPlatformRequest(
  request: import('node:http').IncomingMessage,
  response: import('node:http').ServerResponse,
  sessionId: string,
  suffix: string,
  search: string,
): Promise<void> {
  const held = activeAccessSessions.get(sessionId)
  if (!held?.credentialRoute) throw new Error('platform credential proxy session is not active')
  const credential = async () => {
    try {
      // Restoring an old route is local and may precede the renderer's first real auth result.
      // Wait here, not in boot or rotation, so a timed-out/disconnected caller cannot mint later.
      if (held.desktopAuthKnown) {
        await withinCredentialDeadline(held.desktopAuthKnown, RUNTIME_AUTH_REFRESH_TIMEOUT_MS)
        held.desktopAuthKnown = undefined
        if (response.destroyed || activeAccessSessions.get(sessionId) !== held) throw new Error('Platform relay request ended while waiting for login')
      }
      return await withinCredentialDeadline(credentialForRuntimeRequest(sessionId))
    } catch (error) {
      if (error instanceof PlatformCredentialUnavailableError) throw error
      throw new PlatformCredentialUnavailableError('service-unavailable', error)
    }
  }
  const refusal = (error: unknown) => edition.funding.refusal(error)
  // The response, not this call, marks the end of the request: SSE bodies keep streaming after it returns.
  const release = holdLeaseWhileInFlight(sessionId)
  response.once('close', release)
  const responses = request.method === 'POST' && /\/responses(\/compact)?$/.test(suffix)
  // The session's recorded choice: a switch without a restart leaves the ticket's model behind.
  const currentModel = responses && previousModelCompaction(request.headers)
    ? (await sessionPlatformModel(sessionId))?.modelId ?? held.modelId : undefined
  await proxyPlatformCredentialRequest(request, response, {
    upstream: () => new URL(`${held.relayUrl.replace(/\/$/, '')}${suffix}${search}`),
    ...(responses ? { body: (raw: Buffer<ArrayBuffer>) => rewriteForSwitchedModel(raw, { responses: true, currentModel,
      serves: (model) => held.launch.switchableModels.some(({ id }) => id === model) && !held.membershipLocked?.includes(model),
      onModelReplaced: (from, to) => log.info({ sessionId, from, to }, '压缩请求改用会话现在的型号') }) } : {}),
    // The Auto mode reviewer the user picked on one of their own connections leaves here, under its alias.
    ...reviewDivert(sessionId, suffix, search, async (connectionId) =>
      (await import('../session/main/core/agents/custom-models')).customReviewTarget(connectionId)),
    credential: async () => {
      const token = await credential()
      await tellCredentialRefusal(sessionId, null)
      return token
    },
    refresh: async (rejected) => {
      const current = activeAccessSessions.get(sessionId)
      if (!current || current !== held) throw new Error('Platform credential session ended')
      // A concurrent refresh may already have replaced the rejected generation.
      if (current.token === rejected) current.renewalFailedAt = Date.now()
      const next = await credential()
      if (next === rejected) {
        throw new PlatformCredentialUnavailableError('service-unavailable', new Error('Rejected platform credential was not replaced'))
      }
      return next
    },
    ...(held.payer ? {
      refreshForbidden: true,
      refusal: async (_status: number, retried: boolean) => {
        try {
          const auth = await requireRuntimeAuth(held.authProvider, 'funded task refusal')
          await edition.funding.verify(auth, held.payer!, egress.fetch, withinCredentialDeadline)
          return retried ? refusal(null) : null
        } catch (error) {
          // Mid-turn (the cloud revoked the ticket): the running turn gets the reason before the harness gets its answer.
          if (edition.funding.stop(error)) await tellCredentialRefusal(sessionId, new PlatformCredentialUnavailableError(modelAccessFailureReason(error), error))
          return refusal(error)
        }
      },
      refusalError: refusal,
    } : {}),
    warn: event => log.warn({ sessionId, path: suffix, ...event, error: event.code }, event.kind === 'stream'
      ? '平台中转:网关中途掐断了回答,给 harness 的那条也当场断开'
      : '平台中转:连不上网关'),
    streamTiming: timing => log.info({ sessionId, ...timing }, 'platform model stream timing'),
    httpError: diagnostic => log.warn({ sessionId, ...diagnostic }, 'platform model HTTP rejection'),
  })
}

async function ensureCredentialEndpoint(): Promise<{ baseUrl: string; secret: string }> {
  if (credentialEndpoint) return credentialEndpoint.started
  const secret = storedSecret(relayPersistence?.secret)
  const server = agentEndpointServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    const route = url.pathname.match(/^\/gugu-platform-credentials\/([a-f0-9-]+)$/)?.[1]
    const relay = url.pathname.match(/^\/gugu-platform-relay\/([a-f0-9-]+)(\/.*)$/)
    if (!route && !relay) {
      response.writeHead(404).end()
      return
    }
    if (!credentialRequestAuthorized(request, secret)) {
      response.writeHead(401).end()
      return
    }
    if (route && request.method !== 'GET') {
      response.writeHead(405).end()
      return
    }
    const credentialRoute = route ?? relay?.[1]
    const sessionId = credentialRoute ? credentialRoutes.get(credentialRoute) : undefined
    if (!sessionId) {
      response.writeHead(404).end()
      return
    }
    if (relay) {
      void proxyPlatformRequest(request, response, sessionId, relay[2], url.search).catch(async (error) => {
        if (response.destroyed) return
        log.error({ sessionId, err: error }, '平台 credential relay 转发失败')
        const unavailable = credentialUnavailableMessage(error)
        // 签不出票 = 402,claude 拿到就停、当场显示原因。❌ 401 / 403:密钥出自 apiKeyHelper 时它当成密钥过期,
        // 重试十次、约四分钟(`x-should-retry: false` 也拦不住);❌ 409 与 5xx 会被各家 SDK 自己重试。
        // 错误体同时满足 Anthropic(`type:error` + `error.type`)与 OpenAI(`error.message`)两种形状。
        if (unavailable && !response.headersSent) {
          await tellCredentialRefusal(sessionId, error)
          response.writeHead(402, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          const reason = edition.funding.stop(error)?.reasonCode
          response.end(JSON.stringify({ type: 'error', error: { type: 'permission_error', code: reason ? 'credits_exhausted' : 'gugu_credential_unavailable',
            ...(reason ? { reason_code: reason } : {}), message: unavailable } }))
          return
        }
        if (!response.headersSent) response.writeHead(502).end()
        else response.destroy(error instanceof Error ? error : undefined)
      })
      return
    }
    void (async () => {
      try {
        const ticket = await credentialForHelperRequest(sessionId)
        await tellCredentialRefusal(sessionId, null)
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        response.end(`${JSON.stringify(ticket)}\n`)
      } catch (error) {
        log.error({ sessionId, err: error }, '平台 credential helper 取票失败')
        const unavailable = credentialUnavailableMessage(error)
        if (unavailable) {
          await tellCredentialRefusal(sessionId, error)
          // 403 = 取票脚本里的 curl 不重试(只重试连不上与 408/429/5xx),脚本把正文写到 stderr、以非零退出,
          // hermes 的 `key_cmd` 只报「exited 1」、不显示 stderr(command_token_source `_mint`),所以原因经
          // tellCredentialRefusal 送到界面上,❌ 指望 harness 把这一句转述出来。
          response.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
          response.end(`${unavailable}\n`)
          return
        }
        response.writeHead(500).end()
      }
    })()
  })
  server.unref()
  const persistence = relayPersistence
  const started = persistence
    ? listenStable(server, { name: 'platform-credential', ports: persistence.ports, log: persistence.log }).then(({ port }) => {
        server.on('error', (error) => log.error({ err: error }, '平台 credential helper endpoint 失败'))
        return { baseUrl: `http://127.0.0.1:${port}`, secret }
      })
    : new Promise<{ baseUrl: string; secret: string }>((resolve, reject) => {
    server.once('error', reject)
    server.on('error', (error) => log.error({ err: error }, '平台 credential helper endpoint 失败'))
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      const address = server.address()
      if (!address || typeof address === 'string') {
        reject(new Error('platform credential helper endpoint did not bind loopback'))
        return
      }
      resolve({ baseUrl: `http://127.0.0.1:${address.port}`, secret })
    })
  })
  credentialEndpoint = { server, started, secret }
  void started.then(({ baseUrl }) => openToSandbox(baseUrl), () => {})
  return started
}

/**
 * @@@windows-credential-helper — 取票命令(`credential-helper`:今天是 hermes 的 `key_cmd`)在 Windows 上必须是
 * `.cmd`,不能是 `.sh`。这条证据是当年 Claude 的 `apiKeyHelper` 量出来的,同一个「shell 跑一条命令、取它的 stdout」:
 *
 * 2026-09-19 在 chole(Windows 11 / Claude Code 2.1.278)上拿真 `claude.exe` 实测三种形状,
 * 每种都让 helper 先写一个标记文件,再 echo 一个值:
 *
 * | helper 形状 | 跑没跑(标记文件) | claude 拿到值了吗 |
 * |---|---|---|
 * | `.sh`(本函数改之前写出来的那种) | **跑了** | **没有** —— `apiKeyHelper failed: did not return a value` |
 * | `.cmd` | 跑了 | 拿到了 |
 * | `cmd /c …` 命令行 | 跑了 | 拿到了 |
 *
 * ⇒ 坏法**不是「执行不了」而是「执行得了、stdout 取不回来」**:Windows 经文件关联把 `.sh`
 * 交给了另一个进程,claude 等不到输出。这一点很要命 —— 它长得像「helper 没配对」,
 * 于是没人去怀疑文件后缀。
 *
 * helper 取不到值 = 平台模型**一个凭据来源都不剩**(静态 key 是空的),每一轮都 401,
 * 网关侧记成 `user 0 | Invalid token`。
 *
 * `%SystemRoot%` 由 `getWindowsEssentialEnv()` 保证在 agent env 里(缺省 `C:\Windows`),
 * 所以不依赖 PATH 里有没有 System32。
 */
/**
 * #6264 宿主重启(升级、崩溃、看门人拉起)那几秒里本机回环端点连不上:取票脚本自己重试,❌ 让 harness
 * 拿到一次「取票命令失败」。连不上(connrefused)与 5xx 都重试,每次隔 1 秒,总共最多 30 秒。
 */
const HELPER_RETRY_ARGS = '--retry 15 --retry-connrefused --retry-delay 1 --retry-max-time 30'

export function credentialHelperFile(
  platform: NodeJS.Platform,
  input: { basePath: string; secret: string; url: string },
): { path: string; contents: string; command: string; config: { path: string; contents: string } } {
  // @@@secret-off-argv —— 端点 secret 只写进一份 0600 的 curl 配置文件,由 `curl --config` 读;
  // ❌ 不放进 helper 的 `-H` 参数:那样每次取票它都出现在 curl 的 argv 里,同机任何用户 `ps` 都看得到。
  // secret 是我们自己生成的(两个 uuid 拼接),配置文件里按 curl 的引号语法写,只允许 [0-9a-f-],
  // 真混进别的字符说明上游生成方式变了:宁可炸,也不写一份解析不对的配置。
  if (!/^[0-9a-f-]+$/i.test(input.secret)) {
    throw new Error('credential helper secret is not a hex/uuid string; refusing to write the curl config')
  }
  const config = {
    path: `${input.basePath}.curlrc`,
    contents: `header = "Authorization: Bearer ${input.secret}"\n`,
  }
  if (platform === 'win32') {
    // url = 本机回环地址,config 路径在 tmpdir 下;真出现 cmd 元字符说明上游变了:宁可炸,也不写一份可被注入的 helper。
    for (const [name, value] of [['url', input.url], ['config path', config.path]] as const) {
      if (/["%^&<>|\r\n]/.test(value)) {
        throw new Error(
          `credential helper ${name} contains cmd metacharacters; refusing to write an injectable helper`,
        )
      }
    }
    const path = `${input.basePath}.cmd`
    return {
      path,
      command: path,
      config,
      // `-q` 必须是 curl 的第一个参数(只在那个位置才会跳过用户的 .curlrc)。
      contents: '@echo off\r\n'
        + `"%SystemRoot%\\System32\\curl.exe" -q --config "${config.path}" --noproxy "*" --fail --silent --show-error --max-time 10 ${HELPER_RETRY_ARGS} `
        + `"${input.url}"\r\n`,
    }
  }
  // @@@helper-is-data (#5233 / #6207) —— POSIX 上 helper 是**数据文件**(0600),由系统自带的
  // `/bin/sh` 读它;取票命令写成命令行(harness 用 shell 跑它:hermes `subprocess.run(shell=True)`)。
  // 下面的 macOS 与 curl 实测是当年给 Claude `apiKeyHelper` 量的,同一条「shell 跑命令取 stdout」的路。
  // ❌ 别改回「每条会话新写一份 0700 可执行文件、直接 exec」:macOS 对**新可执行文件**的首次执行
  //    要过执行准入,整机积压时排几秒到几分钟(mac1 三臂同时刻实测:新可执行 2.6–20.6 s,
  //    现成二进制 11–19 ms,`/bin/sh <数据文件>` 12–129 ms)。claude 拿不到 key 就发不出任何请求,
  //    界面停在 `Working…` 且无报错;新可执行文件每条会话一份,所以每条会话都付一次。
  // `-q` 必须是 curl 的**第一个**参数:curl 只在那个位置才跳过用户的 ~/.curlrc;放后面静默无效,
  // 用户 .curlrc 里的 `-i` / `-o` / `-w` 就会混进 helper 的输出,claude 拿到的不是票、每轮 401。
  //
  // @@@helper-says-why —— 不用 `--fail`:宿主签不出票时回 403 + 一句给人看的原因,脚本把它写到 stderr 并以
  // 非零退出,claude 原样显示 `apiKeyHelper failed: exited 1: <原因>`。`--write-out` 把状态码接在正文后面
  // (恰好 3 位),`${body%???}` 剥掉它,再剥掉正文自己的末尾换行。
  // curl 自己失败(连不上、超时,重试已用完)→ 非零退出,stderr 是 curl 的那句。
  const path = `${input.basePath}.sh`
  return {
    path,
    command: `/bin/sh ${quoteShellArg(path)}`,
    config,
    contents: '#!/bin/sh\nset -u\n'
      + `body=$(curl -q --config ${quoteShellArg(config.path)} --noproxy '*' --silent --show-error --max-time 10 ${HELPER_RETRY_ARGS} `
      + `--write-out '%{http_code}' ${quoteShellArg(input.url)}) || exit $?\n`
      + 'status=${body#"${body%???}"}\n'
      + 'body=${body%???}\n'
      // 正文自己的那个换行(宿主写的是 `<票>\\n`)夹在状态码前面,`$(…)` 吃不到,这里剥掉。
      + "nl='\n'\n"
      + 'body=${body%"$nl"}\n'
      + 'if [ "$status" = 200 ]; then printf \'%s\\n\' "$body"; exit 0; fi\n'
      + 'if [ -n "$body" ]; then printf \'%s\\n\' "$body" >&2; else echo "credential endpoint returned HTTP $status" >&2; fi\n'
      + 'exit 1\n',
  }
}

/**
 * @@@relay-key-off-argv — the key command of a relayed session whose credentials travel in a settings document
 * (Claude). The document is written 0600 and passed by path, but in Chat UI the ACP adapter reads it and hands the
 * merged object to the Agent SDK, which puts it on claude's argv as inline JSON: a literal key in the document is a
 * key in the process table. So the document names this command (`apiKeyHelper`) and the stable relay key stays in
 * this 0600 data file. Same shape as the ticket helper above (@@@helper-is-data): POSIX `/bin/sh <file>`, Windows a
 * `.cmd` read by cmd.exe.
 */
export function relayKeyHelperFile(
  platform: NodeJS.Platform,
  input: { basePath: string; secret: string },
): { path: string; contents: string; command: string } {
  if (!/^[0-9a-f-]+$/i.test(input.secret)) {
    throw new Error('relay key is not a hex/uuid string; refusing to write the key helper')
  }
  if (platform === 'win32') {
    if (/["%^&<>|\r\n]/.test(input.basePath)) {
      throw new Error('relay key helper path contains cmd metacharacters; refusing to write an injectable helper')
    }
    const path = `${input.basePath}.cmd`
    return { path, command: path, contents: `@echo off\r\necho ${input.secret}\r\n` }
  }
  const path = `${input.basePath}.sh`
  return { path, command: `/bin/sh ${quoteShellArg(path)}`, contents: `#!/bin/sh\nprintf '%s\\n' '${input.secret}'\n` }
}

async function writeRelayKeyHelper(secret: string): Promise<{ helperPath: string; helperCommand: string }> {
  // Same prefix as the ticket helper files: release and the startup sweep collect them.
  const helper = relayKeyHelperFile(process.platform, {
    basePath: join(tmpdir(), `${CREDENTIAL_FILE_PREFIX}${platformFileStem()}`),
    secret,
  })
  await writeFile(helper.path, helper.contents, { mode: 0o600 }).catch(async error => {
    await rm(helper.path, { force: true }).catch(() => undefined)
    throw error
  })
  return { helperPath: helper.path, helperCommand: helper.command }
}

async function writeSessionCredentialFiles(): Promise<{ credentialConfigPath: string; helperPath: string; helperCommand: string; credentialRoute: string }> {
  // 只写取票要用的两份:helper 与装 secret 的 curl 配置,都是 0600 数据文件(没有执行位)。
  // ❌ 不再把网关令牌落盘:helper 经回环端点向宿主要票,令牌只在宿主内存里(见 credentialForRuntimeRequest)。
  // 文件名都带 CREDENTIAL_FILE_PREFIX + pid,release 与启动时的残留清扫按这个前缀收。
  const basePath = join(tmpdir(), `${CREDENTIAL_FILE_PREFIX}${platformFileStem()}`)
  const credentialRoute = randomUUID()
  const endpoint = await ensureCredentialEndpoint()
  const helperUrl = `${endpoint.baseUrl}/gugu-platform-credentials/${credentialRoute}`
  const helper = credentialHelperFile(process.platform, {
    basePath,
    secret: endpoint.secret,
    url: helperUrl,
  })
  const helperPath = helper.path
  const credentialConfigPath = helper.config.path
  try {
    await writeFile(credentialConfigPath, helper.config.contents, { mode: 0o600 })
    // 数据文件,不给执行位:POSIX 由 `/bin/sh` 读它,Windows 的 `.cmd` 由 cmd.exe 读它(见 credentialHelperFile)。
    await writeFile(helperPath, helper.contents, { mode: 0o600 })
  } catch (error) {
    await Promise.all([
      rm(credentialConfigPath, { force: true }),
      rm(helperPath, { force: true }),
    ]).catch(() => undefined)
    throw error
  }
  return { credentialConfigPath, helperPath, helperCommand: helper.command, credentialRoute }
}

function credentialProxyEnv(
  env: Record<string, string>,
  access: { relayUrl: string; token: string },
  proxy: { baseUrl: string; apiKey: string },
): Record<string, string> {
  const upstreamRoot = access.relayUrl.replace(/\/$/, '')
  const proxyRoot = proxy.baseUrl.replace(/\/v1$/, '')
  const next = Object.fromEntries(Object.entries(env).map(([key, value]) => {
    if (value === access.token) return [key, proxy.apiKey]
    const normalized = value.replace(/\/$/, '')
    if (normalized === upstreamRoot) return [key, proxyRoot]
    if (normalized === `${upstreamRoot}/v1`) return [key, proxy.baseUrl]
    return [key, value]
  }))
  return next
}

/**
 * Leeway the helper's consumer subtracts from `expires_in` before it mints again (hermes `command_token_source`
 * `_TOKEN_REFRESH_LEEWAY_SECONDS`). Added back so the consumer asks again right at the lease's half-life — the point
 * from which this host renews on use — instead of re-minting every few seconds before it.
 */
const HELPER_CONSUMER_LEEWAY_SECONDS = 60

/**
 * One ticket for a `credential-helper` session, in the OAuth token shape a key command prints
 * (`{"access_token","expires_in"}`). `expires_in` ends at the lease's half-life (plus the consumer's leeway), never
 * past the lease itself: the next request after that mints again, and that mint renews the lease.
 */
async function credentialForHelperRequest(sessionId: string): Promise<{ access_token: string; expires_in: number }> {
  const held = activeAccessSessions.get(sessionId)
  if (!held?.credentialConfigPath) throw new Error('platform credential helper session is not active')
  const token = await credentialForRuntimeRequest(sessionId)
  const current = activeAccessSessions.get(sessionId)
  const now = serverNow()
  const expiresAt = current?.launch.expiresAt ? Date.parse(current.launch.expiresAt) : Number.NaN
  const halfLife = current ? leaseHalfLifeAt(current) : Number.NaN
  const untilDue = Number.isFinite(halfLife) ? (halfLife - now) / 1000 + HELPER_CONSUMER_LEEWAY_SECONDS : Number.NaN
  const untilExpiry = Number.isFinite(expiresAt) ? (expiresAt - now) / 1000 : Number.NaN
  // Past half-life here means the on-use renewal just failed: hand out a short window so the next request retries it.
  const due = Number.isFinite(untilDue) && untilDue > 0 ? untilDue : KEEP_ALIVE_FLOOR_MS / 1000
  const expiresIn = Math.floor(Number.isFinite(untilExpiry) ? Math.min(due, untilExpiry) : due)
  // No known expiry at all would leave the consumer guessing its own window; a ticket always carries one.
  if (!Number.isFinite(expiresIn) || expiresIn <= 0) throw new Error('platform credential helper ticket has no usable lifetime')
  return { access_token: token, expires_in: expiresIn }
}

/** 给 agent 界面看的那一句;认不出的失败(会话已结束之类)返回 null,由调用方按内部错误处理。 */
function credentialUnavailableMessage(error: unknown): string | null {
  const stop = edition.funding.stop(error)
  if (stop) return stop.message()
  return error instanceof PlatformCredentialUnavailableError ? hostCopy().sessionPlatform.credentialUnavailable[error.kind] : null
}

/**
 * #7103 通用形态的转录是咕咕自己的界面:取票被咕咕拒时,先把原因递进这条会话进行中的那一轮(announceSession),
 * **送到了才回拒绝**(取票脚本 403,转发 402) —— 这一家知道拿不到票之前,原因已经在那一轮手上,结算时按原因表说;不靠时间窗对。
 * 同一轮里后来又签出来了,先撤掉再交票。终端会话不在 ACP 运行时里(delivered:false),照旧只靠回绝正文那一句。
 */
type CredentialRefusalSink = (sessionId: string, refusal: { code: string; said: string } | null) => Promise<unknown>
let credentialRefusalSink: CredentialRefusalSink | null = null
const refusalTold = new Set<string>()

export function configurePlatformCredentialRefusalSink(sink: CredentialRefusalSink | null): void {
  credentialRefusalSink = sink
}

/** 递原因最多等这么久:ACP 运行时卡住时取票请求不能跟着挂住(helper 的 curl `--max-time 10`),超时照旧回绝。 */
const REFUSAL_DELIVERY_TIMEOUT_MS = 2_000

async function tellCredentialRefusal(sessionId: string, error: unknown): Promise<void> {
  const refusal = error instanceof PlatformCredentialUnavailableError
    ? { code: guguCatalogReasonCode(error.reason), said: credentialUnavailableMessage(error)! } : null
  if (!credentialRefusalSink || (refusal === null && !refusalTold.delete(sessionId))) return
  if (refusal) refusalTold.add(sessionId)
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), REFUSAL_DELIVERY_TIMEOUT_MS) })
  const outcome = await Promise.race([credentialRefusalSink(sessionId, refusal), timedOut]).catch((err: unknown) => err)
  clearTimeout(timer)
  if (outcome === 'timeout' || outcome instanceof Error) {
    log.error({ sessionId, code: refusal?.code, err: outcome }, '取票被拒的原因没递进会话;照旧回绝')
  }
}

/**
 * A ticket with less than this left is replaced before a request leaves the relay. The gateway checks expiry only when
 * a request is admitted, so the margin needs to cover the hop to the gateway plus what is left of the clock skew after
 * `serverNow`, both well under a second; 60s also absorbs a slow replacement issue (one edge call, 0.3–1.2s measured)
 * without the old ticket running out meanwhile. Against the default 900s lease it rotates nothing the half-life renewal
 * would have kept.
 */
const CREDENTIAL_EXPIRY_MARGIN_MS = 60_000

export async function credentialForRuntimeRequest(sessionId: string): Promise<string> {
  const held = activeAccessSessions.get(sessionId)
  if (!held?.credentialRoute) throw new Error('platform runtime credential session is not active')

  if (held.rotationPromise) await held.rotationPromise
  // A still-valid gateway ticket cannot outlive the login session that authorized its funded task.
  if (held.payer) {
    try { edition.funding.assertSession(await requireRuntimeAuth(held.authProvider, 'funded task request'), held.payer) }
    catch (cause) { throw new PlatformCredentialUnavailableError(modelAccessFailureReason(cause), cause) }
  }

  // The helper/relay is the last wall-clock check before a harness sends a request: a lease about to
  // expire and an observed renewal failure both rotate it before the token is returned to the harness; the 401 replay is left for a lease the
  // gateway voided early.
  if (requestCredentialNeedsRotation(held)) {
    const backoff = activeIssueBackoff(sessionId, held.agentUserId, held.modelId ?? null)
    if (backoff) {
      // 退避窗口内:还有没过期的令牌就先用着,没有就当场给出同一个原因 —— ❌ 不打控制面。
      if (!hasUsableRuntimeCredential(held) || held.payer) throw backoff.error
    } else {
      try {
        if (!await rotatePlatformLease(sessionId)) {
          throw new Error('platform runtime credential session cannot rotate in place')
        }
      } catch (error) {
        handleRequestCredentialRotationFailure(sessionId, held, error)
      }
    }
  }
  // A lease past half-life is renewed alongside this request: the ticket in hand still has at least half its life,
  // so the request does not wait for the round trip (no-op right after a rotation or for a young lease).
  void renewLeaseOnUse(sessionId)
  const current = activeAccessSessions.get(sessionId)
  const token = current?.token
  if (!token) throw new Error('platform runtime credential is unavailable')
  if (current.payer) {
    try { edition.funding.assertSession(await requireRuntimeAuth(current.authProvider, 'funded task credential'), current.payer) }
    catch (cause) { throw new PlatformCredentialUnavailableError(modelAccessFailureReason(cause), cause) }
  }
  return token
}

type ActiveRuntimeAccess = NonNullable<ReturnType<typeof activeAccessSessions.get>>

type LeaseObservation = Omit<PlatformCredentialRuntimeObservation, 'generation' | 'source' | 'observedAt'>

function observeLease(held: ActiveRuntimeAccess, generation: string, details: () => LeaseObservation): void {
  held.observationSink?.({ generation, source: 'lease', observedAt: new Date().toISOString(), ...details() })
}

function requestCredentialNeedsRotation(held: ActiveRuntimeAccess): boolean {
  return !held.token || platformModelIsExpired(held.launch, serverNow() + CREDENTIAL_EXPIRY_MARGIN_MS)
    || held.renewalFailedAt !== undefined
}

function hasUsableRuntimeCredential(held: ActiveRuntimeAccess): boolean {
  return Boolean(held.token) && !platformModelIsExpired(held.launch)
}

function handleRequestCredentialRotationFailure(sessionId: string, held: ActiveRuntimeAccess, error: unknown): void {
  if (activeAccessSessions.get(sessionId) !== held) throw error
  const { error: unavailable, attempts, retryAt } = recordIssueFailure(sessionId, held.agentUserId, held.modelId ?? null, error)
  observeLease(held, held.accessSessionId, () => ({
    leaseExpiresAt: held.launch.expiresAt, operation: 'issue', outcome: 'failure', classification: unavailable.kind,
  }))
  // A failed renewal does not necessarily mean the current token has expired. Keep that
  // still-valid token usable while surfacing the replacement failure. Once wall-clock
  // expiry is reached, fail loud — fast, with a reason the harness shows the user.
  log.error(
    { sessionId, kind: unavailable.kind, attempts, retryAt: new Date(retryAt).toISOString(), err: error },
    hasUsableRuntimeCredential(held) ? '平台运行时令牌重新签发失败，暂继续使用当前未过期令牌' : '平台运行时令牌重新签发失败，退避后再试',
  )
  if (!hasUsableRuntimeCredential(held) || held.payer) throw unavailable
}

/** Check a plugin-declared user model allowlist before minting platform quota. */
export async function assertUserModelAllowed(
  env: NodeJS.ProcessEnv,
  providerId: string,
  modelId: string,
): Promise<void> {
  const model = modelId.trim()
  if (!model) return
  const allowlist = await readUserModelAllowlist(env, providerId)
  if (!allowlist || allowlist.models.includes(model)) return
  throw new Error(
    `你的 ~/${allowlist.file} ${allowlist.pointer} 排除了该模型 '${model}'。`
    + '请移除该限制或在引擎设置中加入该模型。',
  )
}

/**
 * 开机收尸:删掉上一次没能走到 release 就死掉的进程留下的覆盖文件。
 *
 * 文件里有那次会话的中转令牌。令牌本身在网关侧带硬过期(续期靠活着的进程驱动,进程死了就不再续),
 * 所以残留窗口最多一个 TTL —— 但 0600 只挡得住别的用户,挡不住同一账号下的其它程序,没有理由把它
 * 留到自然过期。❌ 不按时间粗暴清扫:同机可能有另一个咕咕实例正在用它自己的文件。判据是写文件的
 * 那个 pid 还在不在。
 */
export async function sweepStalePlatformSettingsFiles(scope?: 'terminal', dataDir = relayPersistence?.dataDir): Promise<void> {
  const { keep, installation } = await sweepOwnership(dataDir)
  let entries: string[]
  try {
    entries = await readdir(tmpdir())
  } catch (error) {
    log.error({ err: error }, '扫描残留 platform settings 文件失败')
    return
  }
  for (const name of entries) {
    const isSettings = name.startsWith(SETTINGS_FILE_PREFIX) && name.endsWith('.json')
    // `.token` 是更早的构建落盘的网关令牌(这一版不再写),照样按 pid 收掉。
    const isCredential = name.startsWith(CREDENTIAL_FILE_PREFIX)
      && ['.curlrc', '.sh', '.cmd', '.token'].some((suffix) => name.endsWith(suffix))
    if (!isSettings && !isCredential) continue
    // The headless host has no desktop tmux ledger; it may only reap file-only terminals.
    if (scope && !(isSettings && name.endsWith(`-${scope}.json`))) continue
    // #6264 写它的宿主已经不在,但那条会话还在 tmux 里用它、下一个宿主要认回来:不收。
    if (keep.has(join(tmpdir(), name))) continue
    const prefix = isSettings ? SETTINGS_FILE_PREFIX : CREDENTIAL_FILE_PREFIX
    const [pid, tag] = name.slice(prefix.length).split('-')
    // 另一套安装写的:它的台账这里看不见,留给它自己收。
    if (ofAnotherInstallation(tag, installation)) continue
    const owner = Number(pid)
    // 认不出 pid 的 = 旧命名(会话 id 哈希)留下的残留,那种名字这一版再也不会写出来,直接收掉。
    if (Number.isInteger(owner) && owner > 0 && isProcessAlive(owner)) continue
    await rm(join(tmpdir(), name), { force: true }).catch((error: unknown) => {
      log.error({ file: name, err: error }, '删除残留 platform settings 文件失败')
    })
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM = 进程在,只是不归我们管 —— 也算活着,别删它的文件。
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * 续期由**使用**驱动,不由定时器驱动。
 *
 * 每一家都经宿主拿票(回环中转 / 取票命令),所以宿主看得见每一次使用:一次请求开头,租约剩余寿命不足一半
 * 就先续(`renewLeaseOnUse`);已过期或上一次续期失败就整张重签(`rotatePlatformLease`)。没人用的会话不续,
 * 一个 TTL 后自然过期,由结算巡检收尾 —— 泄漏的界是「最后一次使用 + 一个 TTL」,不需要盲续上限。
 *
 * 唯一的定时器是**在途保活**:中转上还有请求没回完时,到半衰点续一次,免得一条超过半个 TTL 的流式回答
 * 跨过租约到期(网关在流中途撤 key 会怎样没量过,保活就是不量它的代价)。在途数归零即停。
 */
const KEEP_ALIVE_FLOOR_MS = 30_000

/** The lease's half-life point (server clock): from here on a use renews it first. */
function leaseHalfLifeAt(held: { leaseStartedAt: number; launch: { expiresAt: string | null } }): number {
  const expiresAt = held.launch.expiresAt ? Date.parse(held.launch.expiresAt) : Number.NaN
  if (!Number.isFinite(expiresAt)) return Number.POSITIVE_INFINITY
  return held.leaseStartedAt + (expiresAt - held.leaseStartedAt) / 2
}

/** Renew a still-valid lease that is past half-life. Single-flight; a failure marks the lease for rotation on the next use. */
async function renewLeaseOnUse(sessionId: string): Promise<void> {
  const held = activeAccessSessions.get(sessionId)
  if (!held || !held.token || platformModelIsExpired(held.launch) || serverNow() < leaseHalfLifeAt(held)) return
  if (held.renewalPromise) return held.renewalPromise
  const accessSessionId = held.accessSessionId
  const previousExpiresAt = held.launch.expiresAt
  const pending = (async () => {
    try {
      const renewedAt = serverNow()
      const renewed = await renewPlatformModelAccess(held.authProvider, accessSessionId)
      if (activeAccessSessions.get(sessionId) !== held || held.accessSessionId !== accessSessionId) return
      held.launch = { ...held.launch, expiresAt: renewed.expiresAt }
      held.leaseStartedAt = renewedAt
      held.renewalFailedAt = undefined
      noteMembershipLocked(sessionId, held, renewed.membershipLocked)
      persistRelaySession(sessionId)
      observeLease(held, accessSessionId, () => ({
        leaseExpiresAt: renewed.expiresAt,
        operation: 'renew',
        outcome: 'success',
        classification: 'lease-renewed',
      }))
      log.info({ sessionId, accessSessionId, expiresAt: renewed.expiresAt }, '平台模型令牌续期成功')
    } catch (error) {
      if (activeAccessSessions.get(sessionId) !== held || held.accessSessionId !== accessSessionId) return
      // The current ticket is still valid: keep serving it, and rotate before the next request instead of retrying blind.
      held.renewalFailedAt = Date.now()
      log.error({ sessionId, accessSessionId, expiresAt: previousExpiresAt, err: error }, '平台模型令牌续期失败,下一次请求时重新签发')
      observeLease(held, accessSessionId, () => ({
        leaseExpiresAt: previousExpiresAt,
        operation: 'renew',
        outcome: 'failure',
        classification: error instanceof Error ? error.message : String(error),
      }))
    }
  })()
  held.renewalPromise = pending
  try {
    await pending
  } finally {
    if (held.renewalPromise === pending) held.renewalPromise = undefined
  }
}

/** Count one relay request in flight; the returned release must be called exactly once when its response ends. */
function holdLeaseWhileInFlight(sessionId: string): () => void {
  const held = activeAccessSessions.get(sessionId)
  if (!held) return () => {}
  held.inFlight = (held.inFlight ?? 0) + 1
  if (!held.keepAliveTimer) armKeepAlive(sessionId, held)
  let released = false
  return () => {
    if (released) return
    released = true
    held.inFlight = Math.max(0, (held.inFlight ?? 1) - 1)
    if (held.inFlight === 0 && held.keepAliveTimer) {
      clearTimeout(held.keepAliveTimer)
      held.keepAliveTimer = undefined
    }
  }
}

function armKeepAlive(sessionId: string, held: NonNullable<ReturnType<typeof activeAccessSessions.get>>): void {
  const now = serverNow()
  const expiresAt = held.launch.expiresAt ? Date.parse(held.launch.expiresAt) : Number.NaN
  if (!Number.isFinite(expiresAt) || expiresAt <= now) return
  const halfLife = leaseHalfLifeAt(held)
  // Past half-life (a renewal just failed): retry at half the remaining life, never tighter than the floor.
  const delay = halfLife > now ? halfLife - now : Math.max((expiresAt - now) / 2, KEEP_ALIVE_FLOOR_MS)
  const timer = setTimeout(() => {
    held.keepAliveTimer = undefined
    if (activeAccessSessions.get(sessionId) !== held || !held.inFlight) return
    void renewLeaseOnUse(sessionId).finally(() => {
      if (activeAccessSessions.get(sessionId) === held && held.inFlight && !held.keepAliveTimer) armKeepAlive(sessionId, held)
    })
  }, Math.floor(delay))
  timer.unref?.()
  held.keepAliveTimer = timer
}

/** Rotate the lease behind a live process; its helper/loopback relay consumes the replacement. */
async function rotatePlatformLease(sessionId: string): Promise<boolean> {
  const held = activeAccessSessions.get(sessionId)
  if (
    !held
    || !held.credentialRoute
    || !held.agentUserId
    || !held.modelId
    || !held.protocol
  ) return false
  if (held.rotationPromise) return held.rotationPromise
  const agentUserId = held.agentUserId
  const modelId = held.modelId
  const protocol = held.protocol

  const pending = platformClosureReleaseProofs.rotation(sessionId, held.accessSessionId, async rotation => {
    // rotate 只由真实使用触发(取票命令 / 回环中转的请求、恢复闸的 ensureReady),走的是完整签发路径,
    // 服务端照常查登录、额度与模型上架。
    const issuedAt = serverNow()
    const replacement = await issuePlatformModelAccess({
      authProvider: held.authProvider,
      agentUserId,
      engineId: held.providerId,
      modelId,
      protocol,
      providerSessionId: null,
      sessionId,
      // harness 进程还是原来那个,它的可切清单是启动时那份 —— 新票继承旧票记下的那一份。
      keepFromAccessSessionId: held.accessSessionId,
    })
    rotation.issued(replacement.accessSessionId)
    // The session may have been released while issue() was in flight. Do not commit a replacement
    // for a generation that teardown already removed; otherwise the new server lease would outlive
    // the conversation that owned it. (The replacement token lives only in memory — nothing to delete.)
    if (activeAccessSessions.get(sessionId) !== held) {
      await rotation.revoke(replacement.accessSessionId, () => revokePlatformModelAccess(held.authProvider, replacement.accessSessionId)).catch((error: unknown) => {
        log.error(
          { sessionId, accessSessionId: replacement.accessSessionId, err: error },
          '已结束会话的 replacement session 撤销失败',
        )
      })
      return false
    }

    const previousAccessSessionId = held.accessSessionId
    // The harness holds a route (relay URL + host secret, or the helper command), never the ticket: its provider is unchanged.
    const platformProvider = held.launch.platformProvider
    held.accessSessionId = replacement.accessSessionId
    held.payer = replacement.payer
    held.token = replacement.token
    held.relayUrl = replacement.relayUrl
    noteMembershipLocked(sessionId, held, replacement.membershipLocked)
    held.launch = {
      ...held.launch,
      accessSessionId: replacement.accessSessionId,
      expiresAt: replacement.expiresAt,
      model: replacement.model,
      platformProvider,
      modelCapability: held.launch.modelCapability
        ? {
          ...held.launch.modelCapability,
          ...(platformProvider ? { platformProvider } : {}),
        }
        : null,
    }
    if (replacement.modelId) held.modelId = replacement.modelId
    held.renewalFailedAt = undefined
    clearPlatformIssueBackoff(sessionId)
    held.leaseStartedAt = issuedAt
    // The request was counted before admission, possibly against an already expired deadline.
    if (held.inFlight) {
      clearTimeout(held.keepAliveTimer)
      held.keepAliveTimer = undefined
      armKeepAlive(sessionId, held)
    }
    persistRelaySession(sessionId)
    observeLease(held, replacement.accessSessionId, () => ({
      leaseExpiresAt: replacement.expiresAt, operation: 'issue', outcome: 'success', classification: 'lease-reissued',
    }))
    await rotation.revoke(previousAccessSessionId, () => revokePlatformModelAccess(held.authProvider, previousAccessSessionId)).catch((error: unknown) => {
      log.error({ sessionId, accessSessionId: previousAccessSessionId, err: error }, '平台模型旧会话撤销失败')
    })
    log.info(
      { sessionId, previousAccessSessionId, accessSessionId: replacement.accessSessionId, expiresAt: replacement.expiresAt },
      '平台模型凭据已重新签发，运行中的 harness 将继续使用原进程',
    )
    return true
  })
  held.rotationPromise = pending
  try {
    return await pending
  } finally {
    const current = activeAccessSessions.get(sessionId)
    if (current?.rotationPromise === pending) current.rotationPromise = undefined
  }
}

/** Reissue an expired lease after host resume while keeping the live inference owner. */
async function reissueExpiredRuntimeLease(sessionId: string): Promise<boolean> {
  const held = activeAccessSessions.get(sessionId)
  if (!held || !platformModelIsExpired(held.launch)) return false
  return rotatePlatformLease(sessionId)
}

/**
 * What a session-page session needs in order to run on platform quota: where to send the
 * requests, and which model the quota designates.
 *
 * `model` is not decoration. The token minted for this session is restricted at the
 * gateway to exactly one New API model, so a session that is pointed at the relay but
 * left on the harness's own default model does not quietly run on the wrong model —
 * it is rejected outright and the agent never starts. Handing the relay over without
 * the model is therefore not a partial success, it is a broken session.
 */
export interface SessionpagePlatformModel {
  /** Non-secret model-access generation used to make teardown compare-and-release. */
  accessSessionId: string | null
  /** Server wall-clock expiry for this generation; null when the session is not on platform quota. */
  expiresAt: string | null
  /** Relay environment; empty for non-platform sessions and file-only injection. */
  env: Record<string, string>
  /**
   * The model this session's quota designates, or null when not on platform quota.
   *
   * Providers that start their own inference process must be BUILT with this — handing it
   * to the pty afterwards pins the terminal the user watches and nothing else.
   */
  model: string | null
  /**
   * Environment that pins the model for providers configured that way.
   *
   * ❌ Still no general `extraArgs` counterpart: codex's argv belongs to its app-server and is
   * rebuilt there from `model` + `platformProvider` + `contextWindow`, so publishing it here
   * would invite appending it to the TUI client, which pins nothing. `clientArgs` below is the
   * visible-client exception (filtered by dialect); `adapterArgs` is the ACP-adapter exception
   * (ACP surface only, read only by the adapter-env envelope). Neither is that general channel.
   *
   * ⚠️ That rebuild is why every part of the model declaration must be published here
   * individually. `contextWindow` was computed into `materializeModelCapability`'s `extraArgs`
   * and then dropped on the floor with them — the app-server rebuilt its argv from the two
   * fields this interface did publish and emitted no `model_context_window` at all, so every
   * codex platform session ran on the harness's own default window. Adding a field to the model
   * declaration means adding it here too.
   */
  spawnEnv: Record<string, string>
  /**
   * argv that must go on the **visible pty's own** command line, because for this harness that
   * process is the one talking to the model.
   *
   * This carries claude's `--settings`, which is the only layer that outranks a user's
   * `~/.claude/settings.json` `env` block — and that block wins over the process environment, so
   * `env` above is not enough on its own (real-machine finding: a user's own ANTHROPIC_BASE_URL
   * took a platform-billed session to their gateway while the UI said Gugu). Codex remote TUI is
   * the narrow second case: it receives only the secret-free custom-provider declaration needed
   * to pass its startup auth gate; its model still belongs exclusively to the app-server argv.
   */
  clientArgs: string[]
  /**
   * argv the dialect materializer produced for an **ACP adapter process that is the harness itself**
   * (the `adapter-env` envelope: copilot's startup `--effort`, #6218). Empty on the TUI surface —
   * that leg's own command builder already puts the same flag on the pty. Only the adapter-env
   * envelope reads it; codex's `-c` flags can land here on the ACP surface, but its envelope
   * (`adapter-spawn`) rebuilds its argv from the published fields above and never reads this.
   */
  adapterArgs: string[]
  /**
   * 这次会话那份 0600 settings 文档的**路径**,不走平台额度(或这个 harness 不需要文档)时为 null。
   *
   * 与 `clientArgs` 是同一份文件的两种去处,分开发布是因为去处由界面决定:终端会话把它挂进
   * `clientArgs`(`--settings <路径>`),Chat UI 把它放进 ACP 的 `_meta` 交给适配器 —— 那条路上
   * `--settings` 是个适配器不认识的参数,而真正读设置的是它背后自己 spawn 的那个 claude 进程。
   *
   * 发布**路径**而不是文档内容:文档里有这次会话的中转令牌,内联进任何一条命令行都等于写进进程表。
   */
  settingsDocumentPath: string | null
  /** Everything Gugu wrote for this launch: that document and what its key command reads. */
  files?: readonly string[]
  /**
   * Relay endpoint and session key, for harnesses that must be told where to send requests
   * as part of their model declaration.
   *
   * Codex needs this: it ignores OPENAI_BASE_URL (verified against codex-cli 0.144.6, which
   * went to api.openai.com and returned 401), so pointing it at the relay requires a declared
   * provider rather than provider environment variables.
   */
  platformProvider: PlatformProvider | null
  /**
   * This platform model's real context window in tokens, or null when it is unknown or the
   * session is not on platform quota.
   *
   * Published alongside `platformProvider` because it belongs to the same declaration: a harness
   * that rebuilds its own model argv needs the window as much as it needs the endpoint. Only the
   * dialects that take the window as argv/config read it — the anthropic surface already carries
   * it inside `env` (`CLAUDE_CODE_MAX_CONTEXT_TOKENS`), which is why that path was never broken.
   *
   * Null = unknown → the consumer emits nothing and the harness keeps its own default. ❌ Never
   * substitute a guess: too large turns "compacts early" into "overflows the gateway".
   */
  contextWindow: number | null
  /**
   * This platform model's accepted reasoning levels (`billing.platform_models.reasoning_efforts`, #6447),
   * or null when the directory has none / the session is not on platform quota. Same declaration as
   * `contextWindow`, published for the same reason: codex's catalog declares it per model.
   */
  reasoningEfforts: readonly string[] | null
  /**
   * 这次会话的**模型声明本体**(端点、令牌、模型 id、窗口、会话配置中的推理档),不上平台时为 null。
   *
   * 给「模型这一维由这一家自己的物化器投递」的那些腿用:宿主不再把它拍扁成环境变量,而是把
   * 整份声明交给 session bundle,由物化器写进这一家的配置文件 —— 那是唯一能同时带上模型
   * **能力声明**(kimi 的 `support_efforts`)的载体。
   *
   * ⚠️ 上面那几个字段是这份声明拍扁后的**投影**,留着是因为各家消费的形状不同;
   *    ❌ 别把它们当成两份真值 —— 都从这一份来。
   */
  modelCapability: SessionModelCapability | null
  /**
   * 这条会话中途可以**热切**到的模型(这条协议下上架的全部平台模型,服务端随令牌算出、原样带下来),
   * 不上平台时为空。永远包含当前这个模型。
   *
   * 与 `modelCapability.platformModels` 是同一份 —— 单独发布是因为 ACP 那条信封
   * (`AcpPlatformInjection`)是手工组装的扁平载荷,拿不到整份声明(见 codexPlatformInjection 抬头:
   * 「字段加在这里还不够,schema 必须同时声明它」)。
   */
  switchableModels: readonly PlatformSwitchableModel[]
  /**
   * Claude's Auto mode verdict as this launch armed it from the ticket's switchable models; absent for other
   * harnesses. The Chat UI menu takes it over the account catalog's verdict (`withLaunchedReview`).
   */
  autoReview?: ClaudeReviewRunContext
}

/** One entry of the switchable set: each model carries its OWN window and reasoning levels. */
type PlatformSwitchableModel = {
  id: string
  displayName: string
  contextWindow: number | null
  reasoningEfforts: readonly string[] | null
  inputImage: boolean
}

/**
 * Graft this session's platform declaration onto the model capability a harness will be BUILT from
 * — the **pty / app-server** surface.
 *
 * Exported, and a function rather than an object spread written at the call site, because the
 * defect it exists to prevent is exactly a call site that grafts some of the declaration and
 * forgets the rest. It lived inline in `main.ts`, which no test can reach: it carried
 * `platformProvider` and dropped `contextWindow`, so every codex platform session was built against
 * the harness's own default window while the catalog held the real one, with nothing failing and
 * nothing logged.
 *
 * The ACP surface takes the same declaration in a different envelope; it has its own function
 * ({@link codexPlatformInjection}) for the same reason. Two surfaces, two functions, two tests —
 * ❌ no inline graft left on either.
 *
 * Not on platform quota (no provider) → the capability is returned untouched: a BYOK session points
 * the harness at the vendor under the model's own name, which it already knows the window for.
 */
export function withPlatformDeclaration<T extends SessionModelCapability>(
  model: T,
  platform: Pick<SessionpagePlatformModel, 'platformProvider' | 'contextWindow'>
    & Partial<Pick<SessionpagePlatformModel, 'modelCapability' | 'switchableModels' | 'reasoningEfforts'>>,
): T & Pick<SessionModelCapability, 'platformProvider' | 'contextWindow' | 'platformSettingsEnv' | 'platformModels' | 'reasoningEfforts' | 'platformCallableRoutes'> {
  if (!platform.platformProvider) return model
  const platformSettingsEnv = platform.modelCapability?.platformSettingsEnv
  const platformCallableRoutes = platform.modelCapability?.platformCallableRoutes
  return {
    ...model,
    platformProvider: platform.platformProvider,
    // 这条会话能热切到的整组平台模型 —— codex 的 model catalog 按它逐条声明(#5635)。
    // 空集合(旧版 edge function)⇒ 不加键,物化器只声明当前这一个。
    ...(platform.switchableModels?.length ? { platformModels: platform.switchableModels } : {}),
    // 协议表原话是同一份声明的第三格(gemini 的中转两键只从它拿,#4700)—— 嫁接时一并带上,
    // 否则就是本函数抬头说的那种「嫁接了一半」。没有(OpenAI 面方言)就不加键。
    ...(platformSettingsEnv ? { platformSettingsEnv } : {}),
    // ❌ 不用裸真值判断。窗口的「值得一说」谓词只有一个定义 —— capability-bundle 的 positiveWindow
    // (safe integer 且 > 0)。裸真值会把 -1 / 1000.5 / Infinity 判成「有值」发出去,而下游
    // acpPlatformInjectionSchema 要求 int().positive() 会当场抛 —— 于是「一个该被忽略的坏数」
    // 变成「这条会话开不起来」,恰好违背本字段自己写的契约(未知 → 不发,harness 保留默认)。
    ...(positiveWindow(platform.contextWindow) ? { contextWindow: platform.contextWindow } : {}),
    // 推理档与窗口同一份声明(#6447):codex 的 catalog 按它给这个模型声明档位。目录没有 ⇒ 不加键。
    ...(platform.reasoningEfforts ? { reasoningEfforts: platform.reasoningEfforts } : {}),
    // 令牌能调的路由(#6921)同一份声明:codex 的物化器据此开不开联网搜索。服务端没报 ⇒ 不加键。
    ...(platformCallableRoutes ? { platformCallableRoutes } : {}),
  }
}

/**
 * 这条会话的 bundle 该不该带模型声明 —— 只有「模型走自己配置文件」的那些腿才带。
 *
 * 单独成函数、而不是在两个 spawn 钩子里各写一遍三元表达式,理由与
 * {@link withPlatformDeclaration} 一模一样:那两处是 main.ts 里的**内联字面量**,
 * 没有任何测试够得到 —— 而这正是本次缺陷的形状(descriptor 说模型走配置文件,
 * 两条腿的 bootstrap 却都不传 `bundle.model`,那张表从没被写过,两边都不报错)。
 *
 * ❌ 别改成无条件返回 `platform.modelCapability`:`process-config` 的家宿主仍在按方言
 *    发模型键,再给一份 bundle.model 就是同一维两条路,而两条路都「成功」、都不报错。
 */
export function sessionBundleModelFor(
  providerId: string,
  surface: HarnessSessionSurface,
  platform: Pick<SessionpagePlatformModel, 'modelCapability'> | null,
  fastMode?: boolean,
): SessionModelCapability | null {
  // Claude receives a single native flag-settings object, even without a pinned model.
  // Its existing platform document remains the authority for credentials and model/env keys.
  if (providerId === 'claude' && fastMode !== undefined) {
    return { ...(platform?.modelCapability ?? { dialect: 'provider-env' as const }), fastMode };
  }
  if (!providerDeliversModelViaConfigFile(providerId, surface)) return null
  return platform?.modelCapability ?? null
}

/**
 * 同一份平台声明，ACP 那个信封 —— 适配器从这个载荷重建 codex 的 config。
 *
 * 单独成函数、且与 {@link withPlatformDeclaration} 并排放，理由一模一样：这段原本是 main.ts 里的
 * 内联对象字面量，没有任何测试够得到它，而「嫁接了一半」正是本次缺陷的形状。两个界面各自一个函数、
 * 各自一条测试，才不会下次又只补一边。
 *
 * ⚠️ 字段加在这里还不够：`acpPlatformInjectionSchema` 必须同时声明它。zod 默认丢弃未声明的键，
 * 不报错也不记日志 —— 声明漏了，下游读到的就是 undefined，且没有任何东西会提醒你。
 */
export function codexPlatformInjection(input: {
  model: string
  providerId: string
  providerLabel: string
  baseUrl: string
  apiKey: string
  // 用它真正的类型,❌ 不退化成 Record<string, unknown>:那样既丢掉字段校验,又要在调用点补一次
  // 展开去迎合索引签名 —— 而「为了过类型而展开」正是让上一处漏字段没被编译器发现的原因。
  authRequest: CodexPlatformAuthRequest
  spawnEnv: Record<string, string>
  contextWindow: number | null
  /** 这个模型认的推理档(目录逐模型下发,#6447);null = 目录没有。 */
  reasoningEfforts: readonly string[] | null
  /** 这条会话可热切到的整组模型(与令牌白名单同一份);空 = 只有 `model` 一个。 */
  switchableModels: readonly PlatformSwitchableModel[]
  /**
   * 签发响应的 `callable_routes`(#6921);undefined / 空 = 老服务端 = 没有。
   * 键必填(值可 undefined):调用点漏传它时让编译器报,❌ 静默变成「聊天腿永远不能联网搜索」。
   */
  callableRoutes: PlatformCallableRoutes | undefined
}): AcpPlatformInjection {
  return {
    model: input.model,
    providerId: input.providerId,
    providerLabel: input.providerLabel,
    baseUrl: input.baseUrl,
    apiKey: input.apiKey,
    authRequest: { ...input.authRequest },
    spawnEnv: input.spawnEnv,
    // 与 pty 那侧同一个谓词。❌ 别在这里另写一遍判断：窗口「值不值得一说」只该有一个定义。
    ...(positiveWindow(input.contextWindow) ? { contextWindow: input.contextWindow } : {}),
    ...(input.reasoningEfforts ? { reasoningEfforts: [...input.reasoningEfforts] } : {}),
    // ❌ 别在这里省掉它:适配器的模型清单就是从这一项来的,漏了这一格 codex 的会话里
    // 就只剩 codex 自家那 7 个内建模型,而当前这个咕咕模型连回都回不去(实测的那道单向门)。
    ...(input.switchableModels.length > 0
      ? {
        switchableModels: input.switchableModels.map((entry) => ({
          id: entry.id,
          displayName: entry.displayName,
          ...(positiveWindow(entry.contextWindow) ? { contextWindow: entry.contextWindow } : {}),
          ...(entry.reasoningEfforts ? { reasoningEfforts: [...entry.reasoningEfforts] } : {}),
        })),
      }
      : {}),
    // ❌ 别在这里省掉它:ACP 腿的联网搜索开关只从这一项来(#6921),漏了就是「终端腿能搜、聊天腿不能」。
    ...(input.callableRoutes && Object.keys(input.callableRoutes).length > 0
      ? {
        callableRoutes: Object.fromEntries(
          Object.entries(input.callableRoutes).map(([route, models]) => [route, [...models]]),
        ),
      }
      : {}),
  }
}

const NOT_ON_PLATFORM: SessionpagePlatformModel = {
  accessSessionId: null,
  expiresAt: null,
  env: {}, model: null, spawnEnv: {}, clientArgs: [], adapterArgs: [], settingsDocumentPath: null, platformProvider: null,
  contextWindow: null, reasoningEfforts: null, modelCapability: null, switchableModels: [],
}

/**
 * 这条会话上不了咕咕额度时,抛给启动路径的那一句。它会一路落到会话失败那一行 / 私聊横幅 / 另一台机器的新建框里,
 * 所以**只报原因码**(各端按界面语言说,#7103「谁拒绝谁说话」);服务端原文与这里写给开发者的话只进日志。
 * 认不出的一律 `service-unavailable`(「咕咕这边出错了」)。已经带码的(本机认得出的原因)原样往上递。
 * ❌ 这里不吞:失败仍是失败(见下面 platformModelForSession 的抬头)。
 */
export function platformAccessStartError(error: unknown, context: { sessionId: string; providerId: string }): Error {
  const thrown = error instanceof Error && guguReasonInText(error.message)
    ? error
    : new Error(guguCatalogReasonCode(modelAccessFailureReason(error)), { cause: error })
  // 日志器只记 Error 自己的 message/stack,❌ 带 cause:写给开发者的那句在 cause 里,单独记。
  log.warn(
    { ...context, reason: thrown.message, err: error, cause: error instanceof Error ? error.cause : undefined },
    'platform access could not be issued for this session',
  )
  const refusal = refusalForPerson(error)
  return refusal ? Object.assign(thrown, { data: refusal }) : thrown
}

/**
 * A refusal only the agent's owner can clear (membership, the model, a team's allowance) also carries what to say to the
 * chats whose messages wait on this start (life-source-host). A passing one says nothing there: the start is retried.
 */
function refusalForPerson(error: unknown): InboxStartRefusal | null {
  const held = hostCopy().sessionPlatform.startHeld
  const stop = edition.funding.stop(error)
  if (stop) return { said: hostText(held.allowance, { said: stop.message() }), reason: 'creditsQuota' }
  const { kind } = new PlatformCredentialUnavailableError(modelAccessFailureReason(error), error)
  return kind === 'membership' || kind === 'membershipUnbuyable' || kind === 'modelUnavailable'
    ? { said: held[kind], reason: 'modelUnavailable' } : null
}

/** 本机认得出、有话可说的拒绝:界面只拿到原因码,写给开发者的那句挂在 cause 上进日志。 */
function platformRefusal(reason: Parameters<typeof guguCatalogReasonCode>[0], detail: string): Error {
  return new Error(guguCatalogReasonCode(reason), { cause: new Error(detail) })
}

type PlatformModelForSessionInput = {
  /** Runtime owner for token lifetime. Runtime-only views use their view id here. */
  sessionId: string
  /** Persisted conversation used only to resolve the Gugu identity. */
  identitySessionId?: string
  providerId: string
  authProvider: RuntimeAuthProvider | null
  env?: NodeJS.ProcessEnv
  /**
   * @@@2503 What the composer decided for THIS session — the session's only decision point.
   *
   * `{ modelId }` 选了平台模型 → 这次会话上平台 relay,用的就是这个模型。
   * `null`       选了 harness 自家模型 → 纯 BYOK,**一个平台环境变量都不注入**,即使这个会话的 agent
   *              级 `model_access` 配着平台模型也一样(agent 级配置已退位为下拉的预选默认值)。
   * `undefined`  这个决定出现之前建的存量会话,没有 per-session 记录 → 回退按 agent 级 `model_access`
   *              解析,也就是这些会话一直以来的行为。兼容期一过、存量会话消化完,这条回退就没有输入了。
   */
  platformModel?: { modelId: string } | null
  /**
   * Provision-or-resolve this conversation's gugu agent identity, for the case where it does not
   * have one yet.
   *
   * A brand-new session is provisioned INSIDE the provider hook, which runs after this function —
   * so on a first spawn the roster lookup below finds nothing. That was harmless while the platform
   * decision came from the agent (a brand-new agent has no `model_access` anyway), but the composer's
   * pick has to hold on the very first turn: without an identity the platform token cannot be minted
   * at all, and the session would silently run BYOK while the composer says otherwise. Idempotent —
   * the hook's own provisioning call afterwards resolves the same identity.
   */
  ensureAgentUserId?: () => Promise<string | null>
  /**
   * #5331 身份可能只是本机那层(公网那一发还在后台跑)。签平台令牌要的是云端那一行(服务端按 agent_user_id 校验归属),
   * 所以签之前等它落地。缺席 ⇒ 不等(老的同步链上身份一定已经在云端)。
   */
  awaitCloudIdentity?: (agentUserId: string) => Promise<void>
  /**
   * 这条会话跑在哪个界面上 —— 终端会话(pty)还是 Chat UI(ACP)。
   *
   * 必填,没有默认值:同一个引擎在两个界面上的注入拓扑不是一回事(凭据落到哪个进程、令牌绑谁的
   * 存活、settings 文档挂 argv 还是进 `_meta`)。给个默认值等于替调用方猜拓扑,而猜错的后果正是
   * 这套契约要防的那件事:注入看起来做了,实际一个字节都没到达真正跟模型说话的那个进程。
   */
  surface: InjectionSurface
  /** Host observation sink; runtime facts stay out of static descriptors. */
  onCredentialObservation?: (observation: PlatformCredentialRuntimeObservation) => void
}

/**
 * Platform relay + designated model for this session-page session, or "not on platform
 * quota" when the session was never eligible.
 *
 * Returns the not-on-platform value — "leave the session's existing setup alone" — only when
 * the session was never eligible for platform quota in the first place: nobody is signed in,
 * the composer picked one of the harness's own models, the conversation is not a gugu agent,
 * or that agent has no platform access.
 *
 * @@@throws-on-gateway-failure — a REACHABILITY failure is NOT one of those cases. If the control
 * plane is unreachable or rejects us, this throws and the session does not start. That is the
 * contract in product spec: 网关不可用时 fail loud，不得回退到用户 Key，也不得改用另一个
 * 平台模型。❌ Do not wrap `resolveAgentModelLaunch` in a try/catch to "keep the session running" —
 * returning the not-on-platform value there would silently hand the turn to whatever key happens
 * to be in the environment, which is exactly the fallback the spec forbids.
 */
export async function platformModelForSession(input: PlatformModelForSessionInput): Promise<SessionpagePlatformModel> {
  // @@@one-issue-per-session - every caller that mints a session's ticket comes through here, and several do so
  // concurrently on one start (the early issue at identity binding and the capability injector's own resolve).
  // Each sees no held lease and mints one; the later commit wins the held record while the process may carry the
  // other, which nobody renews: it expires one TTL later and the gateway answers `Invalid token`. A concurrent
  // caller with the same decision therefore joins the issue in flight; a different decision waits for it to settle
  // and then runs its own (which releases the first, as a sequential restart would).
  const decision = JSON.stringify([input.surface, input.providerId,
    input.platformModel === undefined ? 'agent-default' : input.platformModel?.modelId ?? null])
  for (let inFlight = issuesInFlight.get(input.sessionId); inFlight; inFlight = issuesInFlight.get(input.sessionId)) {
    if (inFlight.decision === decision) return inFlight.pending
    await inFlight.pending.catch(() => undefined)
  }
  const pending = issuePlatformModelForSession(input)
  issuesInFlight.set(input.sessionId, { decision, pending })
  try {
    return await pending
  } finally {
    if (issuesInFlight.get(input.sessionId)?.pending === pending) issuesInFlight.delete(input.sessionId)
  }
}

const issuesInFlight = new Map<string, { decision: string; pending: Promise<SessionpagePlatformModel> }>()

async function issuePlatformModelForSession(input: PlatformModelForSessionInput): Promise<SessionpagePlatformModel> {
  // 这条会话上不了咕咕额度的一切原因都在这一处变成原因码(#7103):往上递的只有码,原文进日志。
  const platform = await resolvePlatformModelForSession(input).catch((error: unknown) => {
    throw platformAccessStartError(error, { sessionId: input.sessionId, providerId: input.providerId })
  })
  // #6334 用量页按这一笔把 Token 分成「咕咕模型 / 自己账号」:计费路就在这里定下来。
  // 抛了(网关不可达等)= 会话没起来,不记。
  recordModelSource(input.sessionId, platform.model ? 'gugu' : 'byok')
  return platform
}

/**
 * The Auto mode reviewer of a Claude session on this ticket, and the verdict the menu shows for it.
 * Picks and the review rule read the stable model id (what Settings store); the CLI is told the gateway alias,
 * so the user's allowlist is matched on the alias. A null model = none: the session's settings remove Auto mode
 * rather than name a reviewer the CLI would swap, and the verdict says so.
 */
async function platformLaunchReviewer(
  sessionId: string,
  mainModelId: string,
  ticket: readonly { id?: string; alias: string; displayName: string }[],
  membershipLocked: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<{ model: string | null; review: ClaudeReviewRunContext }> {
  const models = ticket.map((entry) => ({ ...entry, id: entry.id || entry.alias }))
  const aliasOf = (modelId: string) => models.find((entry) => entry.id === modelId)?.alias ?? modelId
  const resolution = await resolveHostClaudeReviewer({
    route: 'platform',
    mainModel: mainModelId,
    platformModels: platformReviewCandidates(models.map((entry) => ({
      id: entry.id, displayName: entry.displayName, requiresMembership: membershipLocked.includes(entry.alias),
    }))),
    env,
    cliModelName: (reviewer) => reviewer.kind === 'platform' ? aliasOf(reviewer.modelId) : reviewer.modelId,
  })
  const review = claudeReviewRunContext(resolution)
  const reviewer = armReviewer(sessionId, resolution)
  if (!reviewer) return { model: null, review }
  return { model: resolution.ok && resolution.reviewer.kind === 'platform' ? aliasOf(reviewer) : reviewer, review }
}

async function platformAgentIdentity(
  input: PlatformModelForSessionInput & { authProvider: RuntimeAuthProvider }, selection?: AgentModelSelection,
) {
  // 按当下账号找这条会话的 agent:活动行归别家 ⇒ 视为还没有身份,交给 ensureAgentUserId
  // (provisioning 在那里拒绝别的账号的会话),❌ 拿别家的 agent 去签额度(RLS 必拒)。
  const currentOwnerUserId = (await input.authProvider.getAuth())?.userId ?? null
  const agentUserId = await guguAgentUserIdForSession(
    input.identitySessionId ?? input.sessionId,
    input.env ?? process.env,
    currentOwnerUserId,
  )
    ?? (selection ? await input.ensureAgentUserId?.() ?? null : null)
  if (!agentUserId) {
    // 同上:身份签不出来(这个 provider 不注册咕咕身份、或 provisioning 失败)时,选了平台模型的会话
    // 必须停下。悄悄跑 BYOK 是「界面说 A、实际跑 B」,而且用户的 Key 在他不知情时被花掉了。
    if (selection) {
      throw platformRefusal(
        input.surface === 'cui' ? 'no-identity-chat' : 'no-identity-terminal',
        `session has no gugu identity (${input.providerId} registers none); cannot issue platform quota`,
      )
    }
    return null
  }

  // @@@5331 平台令牌要拿公网身份行才签得出来 —— 会话启动本身不等它,但走到签令牌
  // 这一步必须等它落地(内网身份即刻、公网身份后台落地,见 #5323)。
  await input.awaitCloudIdentity?.(agentUserId)
  return agentUserId
}

async function resolvePlatformModelForSession(input: PlatformModelForSessionInput): Promise<SessionpagePlatformModel> {
  const env = input.env ?? process.env
  // 选了 harness 自家模型 = 这次会话不上平台。在问 agent 之前就返回:agent 级配置在这条路上已经
  // 没有发言权,读了它反而给了「即使选了 harness 也可能被盖成平台」的可乘之机。
  if (input.platformModel === null) return NOT_ON_PLATFORM
  // 选了平台模型却没有运行时连接 = 拿不到平台额度。这时候**不能**返回「不上平台」——那等于把这一轮
  // 交给环境里恰好存在的用户 Key 去跑,而 composer 上写着咕咕的模型。product spec 要的是响亮失败。
  if (!input.authProvider) {
    if (input.platformModel) {
      throw platformRefusal('runtime-not-connected', 'agent runtime auth provider is not connected; cannot issue platform quota for this session')
    }
    return NOT_ON_PLATFORM
  }
  const selection = input.platformModel
    ? perSessionSelection(input.platformModel.modelId, input.providerId)
    : undefined
  if (input.platformModel?.modelId) {
    await assertUserModelAllowed(env, input.providerId, input.platformModel.modelId)
  }

  const connected = { ...input, authProvider: input.authProvider }
  const agentUserId = await platformAgentIdentity(connected, selection)
  if (!agentUserId) return NOT_ON_PLATFORM

  // The creation composer persists its selected effort in the conversation config. Read that
  // record here, at the shared platform injection boundary, so every surface uses the same value.
  // Runtime-only views have no conversation row of their own and must resolve from their source.
  const identitySessionId = input.identitySessionId ?? input.sessionId
  // 武装哪一档要等签发之后才定:要看**这个模型**在目录里认哪些档(#6447),见下面 platformArmedEffort。
  const recordedEffort = (await getSessions())
    .find((session) => session.id === identitySessionId)
    ?.effort?.trim() || null

  // @@@2503 先释放旧的,再签新的。反过来会自锁:同一条会话重启时,签发那一刻旧会话仍然 live 并
  // 持有它那份预留,而额度窗口是把在途预留扣掉之后算的 —— 一条会话因此会被自己上一轮挡在门外。
  // 释放是幂等的(没有记录就直接返回),所以首次启动走这里也没有额外代价。
  await releasePlatformModelForSession(input.sessionId)

  // 与取票同一个退避判断:这条会话刚签失败过、还在窗口里 ⇒ 重建当场给同一个原因,❌ 再打控制面 ——
  // 收件箱 / agent.deliver / 直投会在会话没在跑时自动唤醒它,签发一直失败时每次触发都会走到这里。
  // 人点的出口(起任务页与私聊横幅的重试、恢复重试、「我开好了」)先 clearPlatformIssueBackoff 再来,真去问一次(#7103)。
  const backoff = activeIssueBackoff(input.sessionId, agentUserId, input.platformModel?.modelId ?? null)
  if (backoff) throw backoff.error.cause
  const issuedAt = serverNow()
  const launch = await resolveAgentModelLaunch({
    authProvider: input.authProvider,
    env,
    agentUserId,
    engineId: input.providerId,
    providerSessionId: null,
    sessionId: input.sessionId,
    // undefined = 存量会话,读 agent 级 model_access(见上面 platformModel 的兼容说明)。
    selection,
  }).catch((error: unknown) => {
    recordIssueFailure(input.sessionId, agentUserId, input.platformModel?.modelId ?? null, error)
    throw error
  })
  clearPlatformIssueBackoff(input.sessionId)
  if (!launch.access) return NOT_ON_PLATFORM

  const staged: string[] = []
  const id = launch.access.accessSessionId
  try {
    return await activatePlatformLaunch(connected, { ...launch, access: await platformTicketEfforts(input.providerId, launch.access) },
      { agentUserId, issuedAt, recordedEffort, selection, staged })
  } catch (error) {
    // Until publication, release by session would find nothing. Only roll back this issue's own files and lease.
    if (platformCredentialGenerationForSession(input.sessionId) === id) {
      await releasePlatformModelForSession(input.sessionId, id)
    } else {
      forgetReviewRoute(input.sessionId)
      await Promise.allSettled(staged.map(path => rm(path, { force: true })))
      await revokePlatformModelAccess(input.authProvider, id).catch(() => {
        log.warn({ sessionId: input.sessionId }, 'Launch rollback could not settle the lease; retained in the ledger')
      })
    }
    throw error
  }
}

type Launch = Awaited<ReturnType<typeof resolveAgentModelLaunch>>
async function activatePlatformLaunch(
  input: PlatformModelForSessionInput & { authProvider: RuntimeAuthProvider },
  launch: Launch & { access: NonNullable<Launch['access']> },
  { agentUserId, issuedAt, recordedEffort, selection, staged }: {
    agentUserId: string; issuedAt: number; recordedEffort: string | null; selection?: AgentModelSelection; staged: string[]
  },
): Promise<SessionpagePlatformModel> {
  const env = input.env ?? process.env

  // 起始推理档 = 记录里那一档 ∩ 该模型在目录里认的档 ∩ 这家引擎的词表(与 composer 能选的档同一个交集)。
  // 不在交集里的(旧存档、换模型留下的旧档)不武装、harness 用默认 —— 原样交给 OpenCode 家族的物化器会抛错,
  // 会话就开不起来。
  const effortCapability = customModelEffortCapability(pluginRegistry.get(input.providerId)?.capabilities.effort, launch.access.reasoningEfforts)
  const configuredEffort = platformArmedEffort(
    recordedEffort,
    launch.access.reasoningEfforts,
    effortCapability?.kind === 'selectable' ? Object.keys(effortCapability.effortOptions) : null,
  )
  if (recordedEffort && configuredEffort === null) {
    log.info({
      sessionId: input.sessionId,
      providerId: input.providerId,
      model: launch.access.model,
      recordedEffort,
      modelEfforts: launch.access.reasoningEfforts,
    }, 'platform launch: recorded reasoning level is not one this model and harness both accept; not arming it')
  }

  const dialect = injectionDialectForEngine(input.providerId)

  if (dialect && MODEL_CONFIG_DIALECT.requiresContextWindow.has(dialect)
    && !positiveWindow(launch.access.contextWindow)) {
    throw new Error(
      `${input.providerId} platform model '${launch.access.model}' requires a positive contextWindow for limit.context`,
    )
  }

  // 这家**怎么接收模型指定** = 它声明的方言。在记录令牌之前解析,钉不住模型的引擎就死在这里,
  // 而不是等到已经开始花额度之后。
  //
  // 方言真值原由已退役的引擎表提供；现随插件代码编译。
  // A file-only terminal has no separate credential channel. Materialize once here, where
  // the lease owns its lifetime, not later inside the desktop-only bundle.
  const contract = findInjectionContract(input.providerId, input.surface)
  const documentOnly = terminalSettingsOnly(contract)
  const modelGoesToConfigFile = !documentOnly && providerDeliversModelViaConfigFile(
    input.providerId,
    input.surface === 'tui' ? 'tui' : 'acp',
  )
  const credentialLifecycle = resolveSessionpageCredentialLifecycle(
    input.providerId,
    input.surface === 'tui' ? 'tui' : 'acp',
  )
  // 每一家的凭据都由宿主按请求供给,harness 手里从不握网关令牌:要么把请求发到本机回环中转(`credential-proxy`),
  // 要么直连网关、每次请求前跑取票命令向宿主要票(`credential-helper`,hermes:它见到回环地址就当成本地推理服务)。
  // 两种都挂一条 route,续期 / 换票都在宿主内存里,进程不用重开。
  const delivery = credentialLifecycle?.delivery
  if (delivery !== 'credential-proxy' && delivery !== 'credential-helper') {
    throw platformRefusal('not-routable', `${input.providerId}/${input.surface}: platform credential delivery is undeclared`)
  }
  // 表上没有这个引擎(插件引擎)→ 沿用改动前那条按方言判的老规矩,行为不变。
  const legacyVisibleClientArgv = input.surface === 'tui'
    && dialectModelArgsTargetVisibleClient(dialect)
  const wantsSettingsDocument = contract ? needsSettingsDocument(contract) : legacyVisibleClientArgv
  const credentialEndpoint = await ensureCredentialEndpoint()
  const credentialHelper = delivery === 'credential-helper' ? await writeSessionCredentialFiles() : null
  if (credentialHelper) staged.push(credentialHelper.credentialConfigPath, credentialHelper.helperPath)
  // A relayed session whose credentials travel in a settings document names a key command there, never the key
  // itself (@@@relay-key-off-argv).
  const relayKeyHelper = input.providerId === 'claude' && delivery === 'credential-proxy' && wantsSettingsDocument
    ? await writeRelayKeyHelper(credentialEndpoint.secret)
    : null
  if (relayKeyHelper) staged.push(relayKeyHelper.helperPath)
  const credentialRoute = credentialHelper?.credentialRoute ?? randomUUID()
  const platformProvider: PlatformProvider = credentialHelper
    ? {
      baseUrl: `${launch.access.relayUrl.replace(/\/$/, '')}/v1`,
      apiKey: '',
      apiKeyCommand: credentialHelper.helperCommand,
    }
    : {
      baseUrl: `${credentialEndpoint.baseUrl}/gugu-platform-relay/${credentialRoute}/v1`,
      apiKey: credentialEndpoint.secret,
      ...(relayKeyHelper ? { apiKeyCommand: relayKeyHelper.helperCommand } : {}),
    }
  // 这条会话**中途还能换到**哪些模型 —— 服务端随令牌一起算出来的那一组(这条协议下的全部平台模型)。
  // 三家 harness 都只在启动那一刻收得到模型清单(spawn 之后学不到新端点/凭据),所以这一组必须
  // 在这里就交给物化器,和令牌是同一份真值。❌ 不在客户端另算一份:分组只有网关知道,自己推的
  // 那份会比令牌宽,于是界面上选得中的模型每次调用都被网关拒。
  const switchableModels = launch.access.switchableModels.map((entry) => ({
    id: entry.alias,
    displayName: entry.displayName,
    contextWindow: entry.contextWindow,
    reasoningEfforts: entry.reasoningEfforts,
    inputImage: entry.inputImage,
  }))
  // 空集合 = 服务端没报可切集合(旧版 edge function),于是这条会话退回「只有当前这一个模型」。
  // 那是**兼容行为、不是故障**,所以❌ 不抛;但它与「功能坏了」在产品面上长得一模一样
  // (下拉里只有一条、换过去被适配器拒),所以必须留一行 —— 否则排查要从界面一路挖到网关。
  // 实账:2026-09-07 我自己在 mac1 上就把这个状态误判成了「id 空间不一致」,编了一套不存在的机制。
  if (switchableModels.length === 0) {
    // pino 风格:**先字段后消息**(同文件其余 log 调用逐字如此)。写反了 typecheck 放过、
    // build:renderer 才红 —— 两个门吃的是不同的 tsconfig project。
    log.info({
      sessionId: input.sessionId,
      providerId: input.providerId,
      designated: launch.access.model,
    }, 'platform switchable set is empty — server returned no switchable_models; '
      + 'this session can only use its designated model')
  }
  // Claude's Auto mode reviewer, armed in the settings document with the allowlist entry the CLI needs to honour it.
  const launchReview = input.providerId === 'claude'
    ? await platformLaunchReviewer(input.sessionId, selection?.source === 'platform' ? selection.modelId : launch.access.modelId ?? launch.access.model,
      launch.access.switchableModels, launch.access.membershipLocked, env)
    : undefined
  const autoReviewModel = launchReview?.model
  const modelCapability = buildAcpModelCapability({
    dialect,
    engineId: input.providerId,
    model: launch.access.model,
    env,
    ...(switchableModels.length > 0 ? { platformModels: switchableModels } : {}),
    ...(autoReviewModel !== undefined ? { autoReviewModel } : {}),
    platformAccess: {
      relayUrl: platformProvider.baseUrl.replace(/\/v1$/, ''),
      token: platformProvider.apiKey,
      ...(platformProvider.apiKeyCommand ? { tokenCommand: platformProvider.apiKeyCommand } : {}),
      // The context tier chosen in the composer is the window the harness runs with (Codex `model_context_window`,
      // Claude `CLAUDE_CODE_MAX_CONTEXT_TOKENS`, OpenCode `limit.context`, Pi `contextWindow`).
      contextWindow: await sessionContextWindow(input.sessionId, launch.access.contextWindow),
      reasoningEfforts: launch.access.reasoningEfforts,
      // #6921 令牌在哪些路由上能调哪些模型 —— 服务端随令牌算出,原样交给声明(codex 据此开联网搜索)。
      callableRoutes: launch.access.callableRoutes,
    },
    ...(configuredEffort ? { reasoningEffort: configuredEffort } : {}),
  })
  /**
   * 这条腿上的模型是不是由这一家自己的物化器写进配置文件。
   *
   * 是的话,宿主这边就**一个模型键都不发**:两条路带的信息不一样(配置文件那条能带上
   * `[models.*]` 里的能力声明,环境变量那条在引擎内部合成一个临时别名、拿不到那些声明),
   * 两条都在时赢的是环境变量那条 —— 界面上那排推理档位于是成了画上去的。
   * ⇒ 模型这一维只能有一条投递路,判据在 `configFileModelSingleChannel.test.ts`。
   */
  if (modelGoesToConfigFile && !modelCapability) {
    // 声明了「走配置文件」却连模型声明都建不出来 = 这条路一个字也送不出去,而宿主这边又
    // 已经不发键了。响亮失败,❌ 别让会话带着「引擎自己的默认模型」冒充平台会话跑起来。
    throw new Error(
      `${input.providerId} 声明了模型走配置文件,却建不出模型声明(方言缺失)。`
      + '请在 engine-injection-contract 里声明它的注入方式。',
    )
  }
  const materialized = modelGoesToConfigFile
    ? { extraArgs: [] as string[], spawnEnv: {}, settingsOverride: undefined }
    : materializeModelCapability(modelCapability)
  // An engine with no dialect cannot be told which model to use, and the gateway will
  // reject every request the session makes. Refusing here is the fail-loud the spec asks
  // for; starting it anyway would burn the user's turn on a session that cannot work.
  //
  // ⚠️ 「这一维交给这一家自己的物化器」是第三种成立形态,不是空注入:它不发键是**因为**
  //    模型走的是 `modelCapability` → bundle → 配置文件那条路。这时还照旧抛,等于禁掉那条路。
  if (
    !modelGoesToConfigFile
    && ((!materialized.extraArgs?.length && !Object.keys(materialized.spawnEnv ?? {}).length)
      || (documentOnly && !materialized.settingsOverride))
  ) {
    throw platformRefusal(
      'not-routable',
      `${input.providerId} declares no model injection dialect (engine-injection-contract); cannot pin a platform model`,
    )
  }

  // 只有「argv 归 pty 本体」的方言才把模型参数交给可见客户端。codex 的模型 `-c` 属于 app-server,
  // 挂到 TUI 上什么都钉不住；下面单独追加的无密钥 provider 声明只负责通过 remote TUI 的登录闸门。
  // 这两道 gate 一起防止 clientArgs 退化成一个通用的 argv 通道。
  // 传的是**文件路径**不是内联 JSON。Claude 文档里只有取 key 的命令,没有 key 本身:Chat UI 的适配器会把文档
  // 内联进 claude 的 argv(@@@relay-key-off-argv)。
  // 写不写这份 0600 settings 文档、写了之后挂哪儿,都由这一格的注入契约说了算。两个界面都要这份
  // 文档(理由同一个:用户 settings 的 env 块压得住进程环境),但**去处不同** —— 终端会话挂上可见
  // 进程自己的 argv,Chat UI 把路径放进 `_meta` 交给适配器(`--settings` 对 ACP 适配器是个不认识的参数)。
  const settingsOnVisibleClientArgv = contract
    ? settingsDocumentGoesOnVisibleClientArgv(contract)
    : legacyVisibleClientArgv

  // Claude 的 --settings 与用户 settings.json 有覆盖顺序要求，临时 override 必须保持单一文档。
  const settingsDocument = wantsSettingsDocument && materialized.settingsOverride
    ? input.surface === 'tui' && !documentOnly
      ? { ...CLAUDE_TUI_BASE_SETTINGS, ...materialized.settingsOverride }
      : materialized.settingsOverride
    : undefined
  const settingsPath = settingsDocument ? await writeSessionSettingsFile(settingsDocument, documentOnly ? 'terminal' : undefined, platformFileStem()) : undefined
  if (settingsPath) staged.push(settingsPath)
  // Codex remote TUI owns no inference, but it still runs Codex's startup auth gate. Current Codex skips
  // that gate only when the client itself sees a custom provider declaration; OPENAI_API_KEY alone is the
  // default-provider login input and still renders the menu. Reuse the exact secret-free provider block
  // given to the app-server. The designated model is not carried here: the session-page Codex session
  // pins it on the visible TUI from the same app-server argv (codexTuiModelSelectionArgs, #6264).
  const visibleProviderArgs = contract
    && hasCredentialSink(contract, 'visibleClient', 'providerConfigArgs')
    ? codexPlatformProviderArgs(platformProvider, modelCapability?.platformCallableRoutes, modelCapability?.model)
    : []

  const result: SessionpagePlatformModel = {
    accessSessionId: launch.access.accessSessionId,
    expiresAt: launch.access.expiresAt,
    env: documentOnly ? {} : credentialProxyEnv(launch.env as Record<string, string>, launch.access, platformProvider),
    model: launch.access.model,
    spawnEnv: {
      ...(materialized.spawnEnv ?? {}),
    } as Record<string, string>,
    clientArgs: [
      ...(settingsPath && settingsOnVisibleClientArgv ? ['--settings', settingsPath] : []),
      ...visibleProviderArgs,
    ],
    adapterArgs: input.surface === 'tui' ? [] : [...(materialized.extraArgs ?? [])],
    settingsDocumentPath: settingsPath ?? null,
    files: staged,
    platformProvider,
    contextWindow: launch.access.contextWindow ?? null,
    reasoningEfforts: launch.access.reasoningEfforts,
    modelCapability,
    switchableModels,
    ...(launchReview ? { autoReview: launchReview.review } : {}),
  }
  platformClosureReleaseProofs.open(input.sessionId, launch.access.accessSessionId)
  credentialRoutes.set(credentialRoute, input.sessionId)
  activeAccessSessions.set(input.sessionId, {
    ...(launch.access.payer ? { payer: launch.access.payer } : {}),
    accessSessionId: launch.access.accessSessionId,
    authProvider: input.authProvider,
    token: launch.access.token,
    relayUrl: launch.access.relayUrl,
    leaseStartedAt: issuedAt,
    settingsPath,
    credentialConfigPath: credentialHelper?.credentialConfigPath,
    helperPath: credentialHelper?.helperPath ?? relayKeyHelper?.helperPath,
    credentialRoute,
    agentUserId,
    providerId: input.providerId,
    modelId: selection?.source === 'platform' ? selection.modelId : launch.access.modelId,
    protocol: selection?.source === 'platform' ? selection.protocol : launch.access.protocol,
    surface: input.surface,
    launch: result,
    observationSink: input.onCredentialObservation,
  })
  // 指定的是这一档走不到的会员模型(#7092):会话照常起,调它那一轮由中转说清原因;界面据此刷新目录、挂上去路。
  const heldNow = activeAccessSessions.get(input.sessionId)
  if (heldNow && launch.access.membershipLocked.length) {
    noteMembershipLocked(input.sessionId, heldNow, launch.access.membershipLocked)
  }
  persistRelaySession(input.sessionId)
  input.onCredentialObservation?.({
    generation: launch.access.accessSessionId,
    source: 'lease',
    observedAt: new Date().toISOString(),
    leaseExpiresAt: launch.access.expiresAt,
    operation: 'issue',
    outcome: 'success',
    classification: 'lease-issued',
  })
  return result
}

/**
 * The launch this conversation's LIVE platform token was issued with, or null when none is held.
 *
 * Long-lived inference owners receive a stable loopback provider route instead of the gateway
 * token. The held launch therefore remains reusable while the route resolves each real request
 * against the current lease generation.
 */
export function heldPlatformModelForSession(sessionId: string): SessionpagePlatformModel | null {
  return activeAccessSessions.get(sessionId)?.launch ?? null
}

/** Host-only metadata for the Claude search tool; credentials stay in the runtime lease. */
export function claudePlatformSearchSession(sessionId: string): {
  model: string | null
  relayUrl: string
  callableRoutes: PlatformCallableRoutes | undefined
} | null {
  const held = activeAccessSessions.get(sessionId)
  if (held?.providerId !== 'claude') return null
  return {
    model: held.launch.model,
    relayUrl: held.relayUrl,
    callableRoutes: held.launch.modelCapability?.platformCallableRoutes,
  }
}

/** The host admits this session's credential at request time (relay or ticket command): an expired lease is rotated there, in place. */
export function platformRequestsUseCredentialProxy(sessionId: string): boolean {
  return activeAccessSessions.has(sessionId)
}

/** A held platform generation is usable only while its server expiry is still in the future (on the server's clock). */
export function platformModelIsExpired(
  platform: Pick<SessionpagePlatformModel, 'expiresAt'>,
  now = serverNow(),
): boolean {
  if (!platform.expiresAt) return false
  const expiresAt = Date.parse(platform.expiresAt)
  if (!Number.isFinite(expiresAt)) {
    throw new Error(`platform model access session has invalid expires_at: ${platform.expiresAt}`)
  }
  return now >= expiresAt
}

/** Reconcile an expired lease after host resume while keeping a helper/relay-backed process live. */
export async function reissueExpiredPlatformModelForSession(sessionId: string): Promise<boolean> {
  const held = activeAccessSessions.get(sessionId)
  if (!held || !platformModelIsExpired(held.launch)) return false
  return reissueExpiredRuntimeLease(sessionId)
}

/** Active generations whose credentials cannot be handed to a harness anymore. */
export function expiredPlatformModelSessions(): string[] {
  return [...activeAccessSessions.entries()]
    .filter(([, held]) => platformModelIsExpired(held.launch))
    .map(([sessionId]) => sessionId)
}

/**
 * Flush usage visible at a provider turn boundary while keeping the long-lived session token active.
 * Gateway request events are the primary path; this is an idempotent client-side delivery checkpoint.
 */
export async function checkpointPlatformModelForSession(sessionId: string): Promise<void> {
  const held = activeAccessSessions.get(sessionId)
  if (!held) return
  held.checkpointRequested = true
  if (held.checkpointPromise) return await held.checkpointPromise
  const pending = (async () => {
    let lastError: unknown
    let shouldCheckpoint = true
    while (shouldCheckpoint) {
      const current = activeAccessSessions.get(sessionId)
      if (!current) return
      current.checkpointRequested = false
      try {
        await checkpointPlatformModelAccess(current.authProvider, current.accessSessionId)
        lastError = undefined
      } catch (error) {
        lastError = error
      }
      // 一个在途 RPC 期间可能收到多个 provider stop/error；布尔脏位把它们合成恰好一次尾随扫描。
      // model_access_settle 自身幂等,所以重扫不会重复扣费,但能覆盖第一轮查询之后才落库的请求。
      shouldCheckpoint = activeAccessSessions.get(sessionId)?.checkpointRequested === true
    }
    if (lastError !== undefined) throw lastError
  })()
  held.checkpointPromise = pending
  try {
    await pending
  } finally {
    const current = activeAccessSessions.get(sessionId)
    if (current?.checkpointPromise === pending) current.checkpointPromise = undefined
  }
}

/**
 * composer 选的平台模型,配上这个 provider 的协议。
 *
 * 协议不是用户选的,是插件声明的(platformProtocolForEngine)。选不出协议说明这个引擎
 * 根本没法被指向平台 relay —— 目录本来就不会给它列出平台模型,能走到这里说明选择与引擎对不上,
 * 响亮失败比拿着一个用不了的 token 起会话强。
 */
function perSessionSelection(modelId: string, providerId: string): AgentModelSelection {
  const protocol = platformProtocolForEngine(providerId)
  if (!protocol) {
    throw platformRefusal(
      'not-routable',
      `${providerId} consumes no credential that can be redirected to the platform relay`,
    )
  }
  return { source: 'platform', modelId, protocol }
}


/** Settle and revoke the token a session-page session was issued, if any. */
export async function releasePlatformModelForSession(
  sessionId: string,
  expectedAccessSessionId?: string,
): Promise<void> {
  const held = activeAccessSessions.get(sessionId)
  if (!held) return
  // Adapter close notifications cross a worker boundary and may arrive after an explicit reconnect
  // has already rotated this conversation onto a new platform access session. A stale generation
  // owns neither the replacement token nor its settings document.
  if (expectedAccessSessionId !== undefined && held.accessSessionId !== expectedAccessSessionId) {
    log.info(
      { sessionId, heldAccessSessionId: held.accessSessionId, expectedAccessSessionId },
      '平台令牌结清被跳过:报告的那一份已经不是这条会话手里的那一份',
    )
    return
  }
  forgetReviewRoute(sessionId)
  await performPlatformRelease(platformClosureReleaseProofs, sessionId, held, {
    log,
    detachLive: () => { activeAccessSessions.delete(sessionId); relayPersistence?.sessions.remove(sessionId) },
    detachRoute: () => { if (held.credentialRoute) credentialRoutes.delete(held.credentialRoute) },
    revoke: () => revokePlatformModelAccess(held.authProvider, held.accessSessionId),
  }, expectedAccessSessionId !== undefined)
}

/** Strict closure acknowledgement comes from the actual native attempt. An
 * absent live record alone is never evidence that a previous release worked. */
export async function releasePlatformModelForClosure(sessionId: string, generation: string) {
  platformClosureReleaseProofs.sealAdmission(sessionId, generation)
  const current = activeAccessSessions.get(sessionId)?.accessSessionId
  if (current && platformClosureReleaseProofs.sameLifetime(sessionId, generation, current))
    await releasePlatformModelForSession(sessionId, current).catch(() => undefined)
  return platformClosureReleaseProofs.require(sessionId, generation)
}

/**
 * 把某一个界面上所有还握着令牌的会话一起结清。
 *
 * 用在「承载这些会话的那个运行时整个没了」的时候(ACP 运行时进程被 dispose)。按界面筛而不是
 * 全清:同一张表里还躺着终端会话的令牌,而那些会话的进程活得好好的 —— 一起撤掉就是把用户正在
 * 用的终端会话打成每轮 401(台账 3 号的形状)。
 */
export async function releasePlatformModelsForSurface(surface: InjectionSurface): Promise<void> {
  await releasePlatformModels((held) => held.surface === surface)
}

/**
 * 宿主退出:结清本进程手里的令牌,只留下「会话还在 tmux 里跑、且下一个宿主认得回来」的那几张。
 *
 * 每一家的凭据都由宿主按请求供给(回环中转 / 取票命令):宿主一走,tmux 里的 agent 就要不到票,直到下一个宿主
 * 绑回同一个端口、认回它的 route(#6264,restorePlatformRelaySessions),第一次请求时以同一条会话重签。
 * 所以只有那一行确实写进了盘的才保留(账本行标 detached,不撤);没写进盘的,下一个宿主认不回来,照撤。
 * 退出窗口里没撤完的,账本行仍在,下次启动结清。
 */
function canOutliveHost(sessionId: string): boolean {
  return relayPersistence?.sessions.list().some((record) => record.key === sessionId) ?? false
}

/**
 * Sessions whose ticket this host holds and which keep running past it in tmux (their route persists, #6264): the
 * ones an account identity migration cannot settle by pausing session life, because the terminal process is not
 * stopped and still sends requests on the old identity's ticket.
 */
export function heldPlatformSessionsThatOutliveHost(): string[] {
  return [...activeAccessSessions.entries()]
    .filter(([sessionId, held]) => held.surface === 'tui' && canOutliveHost(sessionId))
    .map(([sessionId]) => sessionId)
}

export async function releasePlatformModelsAtExit(liveDetachedSessions: ReadonlySet<string> | null): Promise<void> {
  // The local custom-model forwarders and conversion routers go with the host (a second call finds nothing to stop).
  releaseCustomModelForwarders()
  releaseConversionRouters()
  // 只有终端会话能活在 tmux 里。
  // `liveDetachedSessions` 为 null = 读不出 tmux:候选全部保留、标 detached,交给下次启动判定 ——
  // 错留一张至多占一个续期周期,错撤一张会让那一轮当场失败。
  const kept = [...activeAccessSessions.entries()].filter(([sessionId, held]) =>
    held.surface === 'tui'
    && canOutliveHost(sessionId)
    && (liveDetachedSessions === null || liveDetachedSessions.has(sessionId)))
  for (const [sessionId, held] of kept) {
    if (held.keepAliveTimer) clearTimeout(held.keepAliveTimer)
    activeAccessSessions.delete(sessionId)
    // #6264 文件、路由、盘上那一行都留着,下一个宿主绑回端口前认回(restorePlatformRelaySessions)。
    credentialRoutes.delete(held.credentialRoute)
  }
  await Promise.all(kept.map(([sessionId, held]) => markPlatformAccessDetached(held.accessSessionId).then(
    () => log.info({ sessionId, accessSessionId: held.accessSessionId }, '平台令牌随 tmux 会话保留,账本行标 detached'),
    (error: unknown) => {
      // 标不上 = 下次启动会把它当普通残留撤掉:让那一轮失败,但不会留下没人知道的票。响亮记一笔。
      log.error({ sessionId, accessSessionId: held.accessSessionId, err: error }, '平台令牌标 detached 失败,下次启动会被结清')
    },
  )))
  await releasePlatformModels(() => true)
}

/**
 * 同时在飞的撤销上限。每次撤销在服务端都要结算用量,而 edge worker 的 CPU 预算按 worker 算(软 1s / 硬 2s):
 * 一次把 N 张全压过去会撞上限,worker 被退役或取消,连同同一 worker 上别人的请求一起失败
 * (#6185:29 张同落一个 worker,全部取消;mac1 实测 13 张并发也撞到软上限、丢了 1 张)。
 * 串行又撑不满退出窗口。几条并行是两者的折中;撤不完的账本还在,下次启动结清。
 */
const RELEASE_CONCURRENCY = 4

// 一条失败不连累其它条(失败已在 release 里响亮记账、账本保留)。
async function releasePlatformModels(select: (held: { surface: InjectionSurface }) => boolean): Promise<void> {
  const doomed = [...activeAccessSessions.entries()]
    .filter(([, held]) => select(held))
    .map(([sessionId]) => sessionId)
  let next = 0
  const lane = async (): Promise<void> => {
    while (next < doomed.length) {
      const sessionId = doomed[next++]
      await releasePlatformModelForSession(sessionId).catch(() => undefined)
    }
  }
  await Promise.all(Array.from({ length: Math.min(RELEASE_CONCURRENCY, doomed.length) }, lane))
}
