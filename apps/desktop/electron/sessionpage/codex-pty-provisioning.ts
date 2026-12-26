// Provision the delivery identity and app-server before starting the native Codex TUI.
// TUI and delivery share an app-server and thread. Only the TUI loads the thread (#6112):
// it creates fresh threads, resumes stored threads, and loads forks saved by a scratch server.
// Attaching during a turn leaves the TUI marked busy and breaks rewind, including after PTY respawn.
// Idle delivery queues a turn, running delivery steers it. The app-server owns process-level settings.
// Startup failures surface to the caller. Other providers keep their own PTY commands.
import { observeSessionRecordLocation } from '@main/core/sessions/session-record-location'
import type { Materialization, SessionAutonomyCapability, SessionModelCapability } from '../capability-bundle'
import { resolveSessionPermissionMode, type GuguPermissionMode } from '@gugu/session-core/acp'
import { createLogger } from '../lib/logger'
import {
  emitSessionpageAgentProvisioned,
  readSessionpageAgentBinding,
  type ProvisionedSessionpageAgent,
  type SessionpageProvisionDeps,
} from './emdash-agent-provisioning'
import {
  demoteSessionpageDeliveryOwner,
  promoteSessionpageDeliveryOwner,
  restoreSessionpageOfflineDeliveryOwner,
} from './sessionpage-delivery-owner-registry'
import { composeAgentSpawnEnv, runContextLaunchArgs } from '@gugu/session-core/agents/agent-run-context'
import { CODEX_PLATFORM_PROVIDER_ID } from '@gugu/session-plugins/agents'
import { resolveLocalAgentRunContext } from '@main/core/agents/agent-run-context'
import { sessionBrowserEnv } from '@main/core/pty/server-browser-env'
import { closeRuntimeForkOwnership } from '@main/core/sessions/runtime-fork-ownership'
import { codexForkHandoffItems } from '../runtime/codex-fork-handoff.mjs'
import {
  CodexAppServerSession,
  CodexSessionClosedError,
  codexAppServerRegistry,
  type CodexTurnLifecycle,
} from './codex-app-server-delivery'
import { registerSessionpageSessionRuntime } from './sessionpage-session-runtime-registry'
import { backendSessionNameFor, findTmuxBackend, type TmuxBackend, type TmuxBackendDeps } from './tmux-backend'
import { parseCodexAppServerEndpoint, probeCodexAppServerEndpoint } from './codex-app-server-transport'

/** 测试缝:tmux 调用与进程探测。生产用默认那一份。 */
let tmuxBackendDepsForTest: TmuxBackendDeps | undefined

/**
 * #6264 上一个宿主留在 tmux 里的那台 app-server,还在原地址上应答 ⇒ 交给调用方接回;
 * 在、却不应答(卡死、半死)⇒ 收掉它,调用方照常新起一台。
 */
async function survivingCodexBackend(name: string): Promise<TmuxBackend | null> {
  const found = await findTmuxBackend(name, 'codex-app-server', tmuxBackendDepsForTest)
  if (!found) return null
  const endpoint = parseCodexAppServerEndpoint(found.endpoint)
  if (endpoint && await probeCodexAppServerEndpoint(endpoint)) return found
  createLogger('sessionpage/pty-start').warn({ name, pid: found.pid }, 'tmux 里的 codex app-server 不应答,收掉另起')
  await found.terminate()
  return null
}

/** `ProcessEnv` 允许 undefined 值,子进程 env 不允许 —— 丢掉没有值的那些。 */
function definedEnv(env: NodeJS.ProcessEnv | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(env ?? {})) {
    if (value !== undefined) out[key] = value
  }
  return out
}

/** 会话页后端交来的 pty 会话启动信息(取 gugu 需要的字段)。 */
interface CodexPtyStartInfo {
  sessionId: string
  providerId: string
  cwd: string
  /** The session page project the session runs in (the roster records it as the session's address). */
  projectId?: string | null
  /** Plugin-owned startup prompt for fresh delivery-bridge paths; injected through app-server before TUI attach. */
  initialPrompt?: string
  /** Provider-native Codex thread to fork. The sessionpage divert replaces `codex fork <id>`, so it must
   *  carry the source explicitly and perform the equivalent app-server RPC. */
  forkFromProviderSessionId?: string
  /** Existing Codex thread to resume after the app/session is reopened. */
  resumeProviderSessionId?: string
  /** A billing-route switch: fork `resumeProviderSessionId` onto this route as the same agent instead of resuming it. */
  forkKeepsAgent?: boolean
  /** Persist the actual app-server thread id before the create call returns to the renderer. */
  onProviderSessionId?: (providerSessionId: string) => Promise<void>
  /** codex 给 thread 起的名 → 会话标题(优先级由会话页后端那侧判)。 */
  onHarnessTitle?: (title: string) => void
  /** Return the native model observation to the session backend that owns the record. */
  onProviderModel?: (modelId: string, source: 'harness' | 'gugu') => void
  /** Use the backend's resolved binary for both processes, including GUI launches with a minimal PATH. */
  baseCommand?: string
  /** The divert replaces argv. Reapply the composer's model and effort through the materialized bundle. */
  model?: string | null
  effort?: string | null
  /** Validated native Fast tier for this initial thread; absent means the person's own Codex config. */
  serviceTier?: 'priority' | 'default'
  /** Composer permission tier, carried separately because the divert replaces provider argv. */
  permissionMode?: GuguPermissionMode
  /** In tmux the app-server survives host restart and is found again by this name (#6264). */
  tmuxSessionName?: string
}

/** 交回会话页后端的 pty 命令覆盖(divert 成 `codex --remote <endpoint> resume <tid>`)。 */
export interface CodexPtyOverride {
  command: string
  args: string[]
  env?: NodeJS.ProcessEnv
}

/** 身份供给那一半就是宿主那份 SessionpageProvisionDeps,原样递给供给链(与其余各条腿同一份)。 */
interface CodexPtyProvisionDeps extends SessionpageProvisionDeps {
  /** Materialize the session bundle for this app-server. */
  loadCapabilities: (
    agentUserId: string,
    chatId: string | null,
    model: SessionModelCapability,
    autonomy: SessionAutonomyCapability | null,
    includePromptBlocks: boolean,
    chatContext?: ProvisionedSessionpageAgent['chatContext'],
    /** Facts already known during provisioning avoid another identity query (#5331). */
    // #5331 Pass facts known during creation. In a test with the database 3 s away, the redundant identity read held up the Codex terminal surface.
    identityFacts?: ProvisionedSessionpageAgent['agentIdentityFacts'],
  ) => Promise<Materialization>
  onTurnLifecycle?: (info: CodexPtyStartInfo, lifecycle: CodexTurnLifecycle) => void
}

type CodexPtyDeliveryBlocker = { guguAgentUserId: string; sessionId: string }

/** conversationId → 该会话的 app-server 投递会话(reopen/respawn 复用,保 thread 历史;stop 时 teardown)。 */
const sessions = new Map<string, {
  session: CodexAppServerSession
  deliveryBlocker: CodexPtyDeliveryBlocker
  env?: NodeJS.ProcessEnv
  rolloutReady: Promise<void>
}>()
type StartingSession = {
  controller: AbortController
  promise: Promise<CodexPtyOverride | null>
}
const startingSessions = new Map<string, StartingSession>()

async function awaitStartupPhase<T>(phase: Promise<T>, signal: AbortSignal, mark?: (ms: number) => void): Promise<T> {
  const at = Date.now()
  try {
    const result = await phase
    signal.throwIfAborted()
    return result
  } catch (error) {
    signal.throwIfAborted()
    throw error
  } finally {
    mark?.(Date.now() - at)
  }
}

/**
 * codex pty 会话启动的 hook:返回 pty 命令覆盖(divert),或 null(非 codex → 会话页后端原样起 pty)。
 * fail-loud:provision / app-server 起不来 / gugu MCP 构造失败都 THROW,由会话页后端冒成会话启动失败。
 */
export function provisionAndOverride(
  info: CodexPtyStartInfo,
  deps: CodexPtyProvisionDeps,
): Promise<CodexPtyOverride | null> {
  if (info.providerId !== 'codex') return Promise.resolve(null)
  const starting = startingSessions.get(info.sessionId)
  if (starting) return starting.promise
  const controller = new AbortController()
  const forget = () => {
    if (startingSessions.get(info.sessionId) === entry) startingSessions.delete(info.sessionId)
  }
  const entry: StartingSession = {
    controller,
    promise: provisionAndOverrideOnce(info, deps, controller.signal).then(
      result => {
        forget()
        return result
      },
      error => {
        forget()
        throw error
      },
    ),
  }
  startingSessions.set(info.sessionId, entry)
  return entry.promise
}

function codexPtyThreads(info: CodexPtyStartInfo) {
  const forkThreadId = info.forkFromProviderSessionId?.trim() || undefined
  const resumeThreadId = info.resumeProviderSessionId?.trim() || undefined
  if (forkThreadId && resumeThreadId) {
    throw new Error(
      '[sessionpage] codex pty divert received both fork and resume thread ids (choose one)',
    )
  }
  // A billing-route switch: codex refuses to resume this thread under the new route's provider (0.166+, the TUI's
  // `thread/resume` included), so it is forked onto this route and the TUI resumes the fork. Same agent: no handoff.
  if (info.forkKeepsAgent && !resumeThreadId) {
    throw new Error('[sessionpage] codex pty route-switch fork has no thread to fork')
  }
  const routeSwitchThreadId = info.forkKeepsAgent ? resumeThreadId : undefined
  const isFresh = !forkThreadId && !resumeThreadId
  return { forkThreadId, resumeThreadId, routeSwitchThreadId, isFresh }
}

async function loadPtyEngineOptions(
  info: CodexPtyStartInfo,
  deps: CodexPtyProvisionDeps,
  provisioned: ProvisionedSessionpageAgent,
  resumeThreadId: string | undefined,
  signal: AbortSignal,
  codexSteps: Record<string, number>,
) {
  const capabilities = await awaitStartupPhase(deps.loadCapabilities(
    provisioned.guguAgentUserId,
    provisioned.chatId,
    {
      dialect: 'codex-config-flags',
      model: info.model ?? undefined,
      reasoningEffort: info.effort ?? undefined,
      serviceTier: info.serviceTier,
    },
    { permissionMode: resolveSessionPermissionMode(info) },
    !resumeThreadId,
    provisioned.chatContext,
    provisioned.agentIdentityFacts,
  ), signal, (ms) => { codexSteps['capabilities-loaded'] = ms })
  // The bundle owns MCP, identity, model, permission and notify in threadConfig (#5380).
  // The sidecar shares the TUI environment and thread store.
  const runContext = await resolveLocalAgentRunContext(info.providerId, {
    role: 'tui',
    sessionId: info.sessionId,
  })
  // A later provider flag would override the platform route and misroute its token (#2507).
  const extraArgs = capabilities.extraArgs ?? []
  const platformQuota = extraArgs.includes(`model_provider=${CODEX_PLATFORM_PROVIDER_ID}`)
  const engineOptions = {
    extraArgs: [...extraArgs, ...runContextLaunchArgs(runContext, { platformQuota })],
    threadConfig: capabilities.threadConfig,
    threadStart: capabilities.threadStart,
    skillRoots: capabilities.skillRoots,
    // #6264 引擎跑这条会话的工具:咕咕 server 上它打开的网页推给正看着这条会话的桌面(server-browser-env.ts)。
    env: composeAgentSpawnEnv(runContext, { providerEnv: definedEnv(capabilities.spawnEnv), hostInjections: [sessionBrowserEnv(info.sessionId)] }),
    developerInstructions: capabilities.developerInstructions,
  }
  return { capabilities, engineOptions }
}

type PtyEngineOptions = Awaited<ReturnType<typeof loadPtyEngineOptions>>['engineOptions']

// A scratch server persists the fork before the TUI loads it. Ordinary forks get the new identity;
// billing-route switches keep the same identity and rebuild history without sealed content.
// @@@6112 Only start/fork applies new developer instructions. Use the scratch server so the main sidecar cannot begin queued turns before the TUI attaches.
async function forkOnScratchAppServer(
  info: CodexPtyStartInfo,
  agentUserId: string,
  codexBin: string,
  engineOptions: PtyEngineOptions,
  source: string,
  routeSwitch: boolean,
): Promise<string> {
  const scratch = new CodexAppServerSession(`${agentUserId}:fork-scratch`, codexBin)
  try {
    // ❌ A billing switch cannot copy thread/fork's sealed reasoning to a different account. Rebuild the new thread with readable history, then let the TUI resume it.
    const forked = await scratch.start(info.cwd, routeSwitch ? { ...engineOptions } : { ...engineOptions, forkFromThreadId: source })
    if (!forked) throw new Error('codex scratch app-server fork returned no thread id')
    if (routeSwitch) {
      const { sealedSummaryDropped } = await scratch.inheritRouteSwitchHistory(source)
      // A terminal has no inline hint row. The agent received the history notice already, so record only a host log here.
      if (sealedSummaryDropped) {
        createLogger('sessionpage/pty-start').warn(
          { sessionId: info.sessionId, sourceThreadId: source },
          'codex route switch: the compacted summary is sealed to the previous route and was not carried over',
        )
      }
    } else {
      // @@@fork-identity Codex ignores the new identity instructions (openai/codex#19045).
      // Persist a developer message with the identity delta and handoff before the TUI loads the fork.
      await scratch.injectItems(codexForkHandoffItems(engineOptions.developerInstructions))
    }
    return forked
  } finally {
    await scratch.dispose()
  }
}

async function deliverFirstCodexPtyTurn(info: CodexPtyStartInfo, session: CodexAppServerSession) {
  const tuiThreadId = await session.waitForTuiThread()
  await info.onProviderSessionId?.(tuiThreadId)
  if (!info.initialPrompt?.trim()) return
  // Fresh session-page Codex turns are declared delivery-bridge inputs: the composer bytes go
  // to the registered app-server, never into the pty.
  const receipt = await codexAppServerRegistry.tryInjectMessage(tuiThreadId, info.initialPrompt)
  if (!receipt) {
    throw new Error(`codex app-server session ${tuiThreadId} rejected its startup delivery`)
  }
  // 投进去了就算首轮投递成功;这一轮自己失败(如要会员被拒,#7092)由 TUI 当场显示,会话照常在。
  // 结局只记一笔 —— 没人接它就成了主进程的「未处理的 Promise 拒绝」。
  receipt.completion.catch((error: unknown) => {
    createLogger('sessionpage/pty-start').info(
      { sessionId: info.sessionId, err: String(error) },
      'codex 首轮没跑成(结局已显示在终端里)',
    )
  })
}

function releaseCodexDelivery(blocker: CodexPtyDeliveryBlocker) {
  return demoteSessionpageDeliveryOwner(blocker, 'codex', replace =>
    codexAppServerRegistry.unregister(blocker.guguAgentUserId, replace),
  )
}

function remoteTuiOverride(command: string, session: CodexAppServerSession, env?: NodeJS.ProcessEnv): CodexPtyOverride {
  return { command, args: session.remoteTuiArgs(), env }
}

async function recoverCodexPtyFirstTurn(
  info: CodexPtyStartInfo,
  session: CodexAppServerSession,
  deliveryBlocker: CodexPtyDeliveryBlocker,
  error: unknown,
) {
  // 会话是被关掉的(停止 / 归档 / 退出):善后由关它的那一方(teardown)负责,❌ 这里不再注销一遍、
  // 也不记成「首轮投递失败」。
  if (error instanceof CodexSessionClosedError) return
  createLogger('sessionpage/pty-start').error(
    { sessionId: info.sessionId, err: String(error) },
    'codex 首轮投递失败(TUI 建出 thread 之后)—— 拆掉这条 app-server 会话',
  )
  if (sessions.get(info.sessionId)?.session === session) {
    sessions.delete(info.sessionId)
  }
  try {
    await releaseCodexDelivery(deliveryBlocker)
  } catch (demoteError) {
    createLogger('sessionpage/pty-start').error(
      { sessionId: info.sessionId, err: String(demoteError) },
      'codex 首轮失败后的 delivery owner 善后也失败了',
    )
  }
}

async function provisionAndOverrideOnce(
  info: CodexPtyStartInfo,
  deps: CodexPtyProvisionDeps,
  signal: AbortSignal,
): Promise<CodexPtyOverride | null> {
  signal.throwIfAborted()
  // 用会话页后端解析好的那个可执行文件(见 CodexPtyStartInfo.baseCommand)。契约不匹配要说人话:dev 下 vite 会
  // 重建 main.js,但 sessionpage bridge 是整包产物 —— 只重启 dev 不重建 bridge,这里就拿不到 baseCommand。
  const codexBin = info.baseCommand?.trim()
  if (!codexBin) {
    throw new Error(
      '[sessionpage] codex pty divert:会话页 bridge 没传 baseCommand(产物太旧)—— 重建 sessionpage bridge:pnpm exec vite build',
    )
  }

  // Reuse the existing process, thread and model across reopen or PTY respawn.
  // A PTY crash leaves the separate app-server alive. Its model/effort were set as process-level -c overrides
  // when the thread was created; Session Page has no in-place model change for an existing PTY.
  let existing = sessions.get(info.sessionId)
  // ❌ A dead socket cannot be used with --remote. Reopen the terminal and resume the same thread instead.
  if (existing && !existing.session.isLive() && !existing.session.isAwaitingTuiThread()) {
    await teardown(info.sessionId)
    existing = undefined
  }
  // A pending fresh thread needs the spawned TUI before rolloutReady can resolve.
  // @@@6112 Reuse the pending app-server on a TUI restart. Waiting for rolloutReady here would wait on the replacement TUI before it can start.
  if (existing?.session.isAwaitingTuiThread()) {
    return remoteTuiOverride(codexBin, existing.session, existing.env)
  }
  if (existing?.session.threadId) {
    await awaitStartupPhase(existing.rolloutReady, signal)
    await awaitStartupPhase(info.onProviderSessionId?.(existing.session.threadId) ?? Promise.resolve(), signal)
    return remoteTuiOverride(codexBin, existing.session, existing.env)
  }

  const threads = codexPtyThreads(info)
  // #5331 台账:codex 这条腿 spawn 前的三大发 —— 身份供给 / 能力包物化 / app-server 起 thread。
  const codexSteps: Record<string, number> = {}

  const provisioned = await awaitStartupPhase(readSessionpageAgentBinding(
    { sessionId: info.sessionId, providerId: info.providerId, surface: 'tui' },
    deps,
    'codex terminal host',
  ), signal, (ms) => { codexSteps.provisioned = ms })
  if (!provisioned) return null

  const tmuxBackendName = backendSessionNameFor(info.tmuxSessionName) ?? undefined
  // #6264 上一个宿主进程留下的那台(TUI 一直连着它)。fork 永远是新会话,不接。
  const survivor = tmuxBackendName && !threads.forkThreadId && !threads.routeSwitchThreadId
    ? await awaitStartupPhase(survivingCodexBackend(tmuxBackendName), signal, (ms) => { codexSteps['tmux-survivor'] = ms })
    : null
  return launchCodexPty(info, deps, provisioned, codexBin, tmuxBackendName, survivor, threads, signal, codexSteps)
}

async function launchCodexPty(
  info: CodexPtyStartInfo,
  deps: CodexPtyProvisionDeps,
  provisioned: ProvisionedSessionpageAgent,
  codexBin: string,
  tmuxBackendName: string | undefined,
  survivor: TmuxBackend | null,
  threads: ReturnType<typeof codexPtyThreads>,
  signal: AbortSignal,
  codexSteps: Record<string, number>,
): Promise<CodexPtyOverride> {
  const { forkThreadId, resumeThreadId, routeSwitchThreadId, isFresh } = threads
  const makeSession = () => new CodexAppServerSession(
    provisioned.guguAgentUserId,
    codexBin,
    (lifecycle) => deps.onTurnLifecycle?.(info, lifecycle),
    {
      sessionId: info.sessionId,
      onThreadIdChanged: info.onProviderSessionId,
      onThreadRecord: ({ providerSessionId, path }) => observeSessionRecordLocation(info.sessionId, 'codex', providerSessionId, path),
      ...(tmuxBackendName ? { tmuxBackendName } : {}),
      ...(tmuxBackendDepsForTest ? { tmuxBackendDeps: tmuxBackendDepsForTest } : {}),
      onThreadName: info.onHarnessTitle,
      // The same question card as on the chat leg; the TUI keeps its own panel, and whichever is answered closes the other.
      onAsked: (ask) => {
        void import('@main/core/sessions/agent-question').then(({ postHarnessQuestion }) => postHarnessQuestion(info.sessionId, ask))
          .catch((error: unknown) => createLogger('sessionpage/pty-start').error({ sessionId: info.sessionId, err: String(error) }, 'A question the agent asked could not be shown'))
      },
      onTerminalInput: () => {
        void import('@main/core/asks').then(({ withdrawHarnessQuestions }) => withdrawHarnessQuestions(info.sessionId, Date.now()))
          .catch((error: unknown) => createLogger('sessionpage/pty-start').error({ sessionId: info.sessionId, err: String(error) }, 'A question answered in the terminal could not be withdrawn'))
      },
      onThreadModel: ({ model, modelProvider }) => {
        info.onProviderModel?.(model, modelProvider === CODEX_PLATFORM_PROVIDER_ID ? 'gugu' : 'harness')
      },
    },
  )
  let session = makeSession()
  const deliveryBlocker = {
    guguAgentUserId: provisioned.guguAgentUserId,
    sessionId: provisioned.event.sessionId,
  }
  let registered = false
  try {
    const { capabilities, engineOptions } = await loadPtyEngineOptions(info, deps, provisioned, resumeThreadId, signal, codexSteps)
    const forkSource = forkThreadId ?? routeSwitchThreadId
    const tuiResumeThreadId = forkSource
      ? await awaitStartupPhase(
        forkOnScratchAppServer(
          info, provisioned.guguAgentUserId, codexBin, engineOptions,
          forkSource, Boolean(routeSwitchThreadId),
        ),
        signal,
        (ms) => { codexSteps['scratch-fork'] = ms },
      )
      : resumeThreadId
    // #6264 接回:不起进程、不重下发配置(它仍是上一个宿主起它时那一份,MCP 授权、平台中转口都稳定不变)。
    // 接不上 → 收掉那台,换一个干净的会话对象照常新起(同一 thread resume),❌ 让这次打开失败。
    let adoptedThreadId: string | null | undefined
    if (survivor) {
      try {
        adoptedThreadId = await awaitStartupPhase(session.adopt(info.cwd, survivor, {
          env: engineOptions.env,
          threadId: resumeThreadId ?? null,
          extraArgs: engineOptions.extraArgs,
          threadStart: engineOptions.threadStart,
          threadConfig: engineOptions.threadConfig,
        }), signal, (ms) => { codexSteps['app-server-adopted'] = ms })
      } catch (error) {
        signal.throwIfAborted()
        createLogger('sessionpage/pty-start').warn(
          { sessionId: info.sessionId, err: String(error) },
          '接回 tmux 里的 codex app-server 失败 —— 收掉它,新起一台',
        )
        await survivor.terminate().catch(() => undefined)
        session = makeSession()
      }
    }
    const threadId = adoptedThreadId !== undefined
      ? adoptedThreadId
      : await awaitStartupPhase(session.start(info.cwd, {
        ...engineOptions,
        // @@@6112 thread 一律由 **TUI** 载入(新建 / resume),咕咕从不先载入 —— 理由见 tuiLoads。
        ...(tuiResumeThreadId
          ? {
            tuiLoads: 'resume' as const,
            resumeThreadId: tuiResumeThreadId,
            // 会话记录里指定的模型(换模型重开 / 咕咕模型)优先于 thread 里存的旧模型。
            resumeModel: { model: info.model, reasoningEffort: info.effort },
          }
          : { tuiLoads: 'create' as const }),
      }), signal, (ms) => { codexSteps['app-server-thread'] = ms })
    createLogger('sessionpage/pty-start').info(
      { sessionId: info.sessionId, providerId: info.providerId, steps: codexSteps },
      'codex pty startup steps',
    )
    // tuiLoads='create' 下 threadId 还不存在(TUI 还没被 spawn)—— 它在下面那条后台续跑里落库。
    if (threadId) {
      await awaitStartupPhase(info.onProviderSessionId?.(threadId) ?? Promise.resolve(), signal)
    }
    promoteSessionpageDeliveryOwner(
      provisioned.guguAgentUserId,
      () => codexAppServerRegistry.register(provisioned.guguAgentUserId, session, info.providerId),
    )
    registered = true
    // Spawn the TUI before waiting for its thread. The background continuation delivers the first turn
    // after attaching to that thread and restores the offline delivery owner if startup delivery fails.
    // @@@6112 Avoid the old startup deadlock: the TUI must create its thread before first-turn delivery can attach. ❌ Do not await it in the spawn descriptor path.
    const firstTurnDelivered = isFresh ? deliverFirstCodexPtyTurn(info, session) : Promise.resolve()
    // The spawn descriptor has already returned. Without the same cleanup here, the registered but offline
    // session silently queues messages forever and shows an empty terminal.
    firstTurnDelivered.catch(error => recoverCodexPtyFirstTurn(info, session, deliveryBlocker, error))
    sessions.set(info.sessionId, {
      session,
      deliveryBlocker,
      env: capabilities.spawnEnv,
      rolloutReady: firstTurnDelivered,
    })
    emitSessionpageAgentProvisioned(provisioned.event)
    return remoteTuiOverride(codexBin, session, capabilities.spawnEnv)
  } catch (err) {
    if (sessions.get(info.sessionId)?.session === session) sessions.delete(info.sessionId)
    if (registered) {
      await releaseCodexDelivery(deliveryBlocker)
    } else {
      try {
        await session.dispose()
      } finally {
        // Provisioning installs a compatibility row before the native app-server is live. If startup
        // fails before `promoteSessionpageDeliveryOwner`, preserve the identity as an offline session-TUI owner
        // instead of leaving it available to the native ACP fallback.
        restoreSessionpageOfflineDeliveryOwner(deliveryBlocker, 'codex')
      }
    }
    throw err
  }
}

/** 该 conversation 是否已有 live app-server(reopen 会复用它 —— 平台 token 亦须随之复用,不得轮换)。 */
export function hasLiveSession(sessionId: string): boolean {
  const session = sessions.get(sessionId)?.session
  // TUI 还没建出 thread 的新会话也是活的:它的 app-server 手里拿着平台 token,重拉时复用,不许轮换。
  return Boolean(session && (session.threadId || session.isAwaitingTuiThread()))
}

/** 会话真结束(stopSession / destroyAll)时 dispose app-server + 取消注册。detach(可重开)不调,留着复用。 */
export async function teardown(sessionId: string): Promise<void> {
  const starting = startingSessions.get(sessionId)
  const stopReason = new Error(`[sessionpage] codex session ${sessionId} stopped during startup`)
  starting?.controller.abort(stopReason)
  const tracked = sessions.get(sessionId)
  let cleanupError: unknown
  if (tracked) {
    const providerSessionId = tracked.session.threadId
    // unregister 内部会 dispose 该 session(kill app-server 进程 + 清 sock)。
    try {
      await releaseCodexDelivery(tracked.deliveryBlocker)
    } catch (error) {
      cleanupError = error
    } finally {
      if (sessions.get(sessionId) === tracked) sessions.delete(sessionId)
      if (providerSessionId) await closeRuntimeForkOwnership(providerSessionId)
    }
  }
  if (starting) {
    try {
      await starting.promise
    } catch (error) {
      if (error !== stopReason && cleanupError === undefined) cleanupError = error
    }
  }
  if (cleanupError !== undefined) throw cleanupError
}

registerSessionpageSessionRuntime({
  name: 'codex-pty-provisioning',
  teardown,
})
