// The session page's PTY start helpers, split out of main.ts: the host PTY hook that runs the platform token and the
// provider provisioning side by side for a starting session-page agent, and the chat-page first turn that lands the
// "new agent" sentence as a real gugu message before either leg starts. main.ts keeps sessionpagePtyHook and
// landChatPageFirstTurn as local consts built from these factories, at the places they stood.
// It also builds the three PTY callbacks main.ts registers on the session-page bridge (the hook, the chat-page startup
// envelope and the teardown); each registration stays in main.ts as `emdash.setX(createX({ ... }))`.
import { hostname } from 'os'
import { renderFirstTurn, type FirstTurnRender } from '@gugu/core/local/agent/firstTurnRender'
import {
  formatDeliveryTimestamp,
  type GuguIdentity,
} from '@gugu/core/local/agent/deliveryEnvelope'
import { createLogger } from './lib/logger'
import { makeChatClient, makeIdentityClient } from './supabase'
import type { createAccountAuth } from './foundation/account'
import { landAgentCardFirstTurn } from './sessionpage/agent-card-first-turn'
import {
  openOwnerDirectChatForAgent,
  provisionSessionpageAgentForSession,
  type SessionpageProvisionDeps,
} from './sessionpage/emdash-agent-provisioning'
import type { CodexPtyOverride } from './sessionpage/codex-pty-provisioning'
import {
  startSessionTuiHost,
  type SessionTuiHostContext,
  type SessionTuiStartInfo as EmdashPtySessionpageStartInfo,
} from './sessionpage/session-tui-host-start'
import type { SessionpagePlatformHooks } from './sessionpage/sessionpage-platform-hooks'
import {
  findInjectionContract,
  hasCredentialSink,
} from './engine-injection-contract'
import { definedEnv } from './process-args'
import { teardownSessionpageSessionRuntimes } from './sessionpage/sessionpage-session-runtime-registry'
import {
  demoteSessionpageDeliveryOwnerFromRegistration,
  runSessionpagePtyTeardownSteps,
} from './sessionpage/sessionpage-delivery-owner-registry'
import { platformCredentialGenerationForSession } from './sessionpage/sessionpage-platform-model'
import { claudeSessionDelivery } from './sessionpage/claude-session-delivery'

import type { RuntimeAuthProvider } from '@gugu/core'
import { ptySessionCallerContext } from './sessionpage/session-surface'
import { relayTurnLifecycleEvent, type TurnLifecycleEdge } from './sessionpage/turn-lifecycle-relay'
import type { SessionpageMcpInjectorDeps } from './sessionpage-mcp-injector'

// ❌ No value import of ./sessionpage/emdash-main-bridge: main.ts loads it by dynamic import; this file only names its type.
type EmdashBridgeModule = typeof import('./sessionpage/emdash-main-bridge')
/** What each setter registers: its parameter without the `null` that clears it. */
type EmdashPtySessionpageHook = NonNullable<Parameters<EmdashBridgeModule['setEmdashPtySessionpageHook']>[0]>
type EmdashPtyChatStartupEnvelope = NonNullable<Parameters<EmdashBridgeModule['setEmdashPtyChatStartupEnvelope']>[0]>
type EmdashPtySessionpageTeardown = NonNullable<Parameters<EmdashBridgeModule['setEmdashPtySessionpageTeardown']>[0]>

interface DesktopSessionTuiContextDeps {
  emdash: Pick<EmdashBridgeModule, 'emitSessionpageAgentEvent'>
  provisionDeps: SessionpageProvisionDeps
  readAuthProvider: () => RuntimeAuthProvider | null
  getMcpHost: SessionpageMcpInjectorDeps['primaryGuguMcpHost']
  sessionSocialBridge: SessionpageMcpInjectorDeps['sessionSocialBridge']
  runLocalSessionAction: SessionpageMcpInjectorDeps['runLocalSessionAction']
  getPlatformRecovery: SessionTuiHostContext['platformRecovery']
  loadEmdashBridge: () => Pick<EmdashBridgeModule, 'recordFailedSessionDirectMessage'> | null
  reportMissingProject: (message: string) => void
}

export function createDesktopSessionTuiHostContext(deps: DesktopSessionTuiContextDeps): SessionTuiHostContext {
  const {
    emdash, provisionDeps, readAuthProvider, getMcpHost, sessionSocialBridge, runLocalSessionAction,
    getPlatformRecovery, loadEmdashBridge, reportMissingProject,
  } = deps
  // Sidecar-backed session-TUI legs (codex app-server, opencode serve) deliver over their own socket and
  // publish turn boundaries back through this one relay; the host never writes to the PTY for them.
  // 被打断的 stop 与等待边也走这一条;翻法只有 `relayTurnLifecycleEvent` 一处。
  const sessionpageProvisionDeps = {
    ...provisionDeps,
    onTurnLifecycle: (
      info: {
        sessionId: string
        providerId: string
        projectId?: string | null
      },
      edge: TurnLifecycleEdge,
    ) => {
      if (!info.projectId) {
        reportMissingProject(
          `[sessionpage] cannot relay ${info.providerId} turn lifecycle without a project id: ${info.sessionId}`,
        )
        return
      }
      emdash.emitSessionpageAgentEvent(relayTurnLifecycleEvent(
        edge,
        {
          sessionId: info.sessionId,
          providerId: info.providerId,
          projectId: info.projectId,
        },
        Date.now(),
      ))
    },
  }
  // Platform model quota applies to whatever session-page agent is starting, so it wraps the
  // provider-specific hook rather than being repeated inside each branch. A provider that
  // needs no divert still gets its argv back unchanged, plus the relay environment.
  return {
    provisionDeps: sessionpageProvisionDeps,
    runtime(what) {
      const authProvider = readAuthProvider()
      if (!authProvider) throw new Error(`${what}:runtime auth provider 未就绪`)
      return { authProvider, env: process.env }
    },
    mcpHost(what) {
      const primaryGuguMcpHost = getMcpHost()
      if (!primaryGuguMcpHost) throw new Error(`${what}:Gugu MCP host 未就绪`)
      return primaryGuguMcpHost
    },
    socialBridge(info, host) {
      const sessionContext = ptySessionCallerContext(info)
      return sessionSocialBridge(host, info.sessionId, (action, auth, signal) => runLocalSessionAction(auth, sessionContext, action, signal), 'terminal')
    },
    platformRecovery: getPlatformRecovery,
    recordFailedSessionDirectMessage(params, message, error) {
      const emdash = loadEmdashBridge()
      if (!emdash) throw new Error('opencode serve/attach: session-page bridge unavailable while surfacing first-turn failure')
      emdash.recordFailedSessionDirectMessage(params, message, error)
    },
  }
}

export interface LandChatPageFirstTurnDeps {
  /** main.ts's `getSessionpageAuth` (`mainAccount.sessionpageAuth`), a const declared before landChatPageFirstTurn. */
  getSessionpageAuth: ReturnType<typeof createAccountAuth>['sessionpageAuth']
  /** main.ts's module-level `localDeviceId`, initialized before app.whenReady's callback runs. */
  localDeviceId: () => Promise<string | null>
  getLocalDeviceSelfSnapshot: () => Promise<{ label: string } | null>
  envelopeSenderIdentities: (senderUserId: string, accessToken: string | undefined) => Promise<Map<string, GuguIdentity>>
}

/**
 * 对话页「新建 Agent」那一句 —— **它是一条真的咕咕消息,不是会话的启动参数**。
 *
 * 两条腿(ACP 的 `session/prompt`、PTY 的 argv/stdin)共用这一个函数,所以「首句怎么变成一条
 * 消息」只有一条链(#4500 §二 第一禁令)。会话起来之前依序做完:
 *   1. 私聊开好 —— 它是这条消息的容器,也是 agent 回复要落回去的地方;
 *   2. 按 exact `messageId` **幂等**落库 —— 聊天页那个正常气泡就是它。幂等是因为 spawn 会重试
 *      (pty 起不来、能力物化失败),重试必须收敛到同一条消息而不是又发一条;
 *   3. 给 agent 标记已读 —— 否则收件箱读者会把同一条**再投递一遍**,变成两轮;
 *   4. 交回 route=chat 信封,由调用方塞进这条腿自己的启动槽。
 *
 * ⚠️ 信封是**临时构造**的,❌ 不写进持久化的 `config.initialPrompt`(spec agent-create);
 *    落库与重开会话读到的一直是裸文本 + 稳定 message id。
 */
export function createLandChatPageFirstTurn(deps: LandChatPageFirstTurnDeps) {
  const { getSessionpageAuth, localDeviceId, getLocalDeviceSelfSnapshot, envelopeSenderIdentities } = deps
  return async (input: {
    sessionId: string
    guguAgentUserId: string
    knownChatId: string | null | undefined
    messageId: string
    text: string
    files?: import('@gugu/session-core/session-record/contract').TurnFileRef[]
    /** gugu-dev#181 派任务:首句落成这个对话里的一张 Agent 卡(agent-card-first-turn.ts),❌ 进 agent 私聊。 */
    taskChatId?: string
    projectId: string
  }): Promise<{ chatId: string; render: FirstTurnRender }> => {
    const content = input.text.trim()
    if (!content) {
      throw new Error(`chat-page first turn for ${input.sessionId} has no text`)
    }
    const auth = await getSessionpageAuth()
    if (!auth) throw new Error('chat-page startup envelope: owner not authenticated')
    if (input.taskChatId) {
      const deviceId = await localDeviceId()
      if (!deviceId) throw new Error(`Agent card for ${input.sessionId}: this device is not registered yet`)
      return landAgentCardFirstTurn({
        auth,
        sessionId: input.sessionId,
        projectId: input.projectId,
        agentUserId: input.guguAgentUserId,
        chatId: input.taskChatId,
        messageId: input.messageId,
        text: content,
        files: input.files,
        deviceId,
        machineLabel: (await getLocalDeviceSelfSnapshot())?.label || hostname(),
        senderIdentities: await envelopeSenderIdentities(auth.userId, auth.accessToken),
        timestamp: formatDeliveryTimestamp(new Date().toISOString()),
        env: process.env,
      })
    }
    const chatId = input.knownChatId || await openOwnerDirectChatForAgent(
      input.guguAgentUserId,
      auth.accessToken,
      process.env,
    )
    // The row's own text is rendered later (renderFirstTurn); landing fixes the chat facts it renders with.
    const render: FirstTurnRender = {
      kind: 'envelope',
      envelope: { guguUserId: input.guguAgentUserId, chatId, messageId: input.messageId, senderUserId: auth.userId, replyTo: null, threadRootId: null },
      identities: await envelopeSenderIdentities(auth.userId, auth.accessToken),
      chat: { publicId: null, name: null, kind: 'dm' },
      timestamp: formatDeliveryTimestamp(new Date().toISOString()),
    }
    const { error: messageError } = await makeChatClient(auth.accessToken).rpc('send_message_idempotent', {
      p_message_id: input.messageId,
      p_chat_id: chatId,
      p_sender_user_id: auth.userId,
      p_to_user_ids: [input.guguAgentUserId],
      p_content: content,
      p_content_type: 'text',
      p_reply_to_message_id: null,
      p_thread_root_id: null,
      p_is_thread_root: false,
      p_is_whisper: false,
    })
    if (messageError) throw new Error(`chat-page initial message write failed: ${messageError.message}`)
    const { error: readError } = await makeIdentityClient(auth.accessToken).rpc('mark_read_on_deliver', {
      p_chat_id: chatId,
      p_message_id: input.messageId,
      p_user_id: input.guguAgentUserId,
    })
    if (readError) throw new Error(`chat-page initial message read mark failed: ${readError.message}`)
    return { chatId, render }
  }
}

export interface SessionpagePtyHookDeps {
  /** main.ts's module-level `autonomyDebugLogger`. */
  autonomyDebugLogger: ReturnType<typeof createLogger>
  /** The callback's `sessionpagePlatformHooks` and `sessionTuiHostContext`, both consts declared before the hook. */
  sessionpagePlatformHooks: SessionpagePlatformHooks
  sessionTuiHostContext: SessionTuiHostContext
}

export function createSessionpagePtyHook(deps: SessionpagePtyHookDeps) {
  const { autonomyDebugLogger, sessionpagePlatformHooks, sessionTuiHostContext } = deps
  return async (info: EmdashPtySessionpageStartInfo): Promise<CodexPtyOverride | null> => {
    if (process.env.GUGU_DEBUG_AUTONOMY === '1') {
      autonomyDebugLogger.warn({
        sessionId: info.sessionId,
        providerId: info.providerId,
        permissionMode: info.permissionMode,
        resumeProviderSessionId: info.resumeProviderSessionId,
        forkFromProviderSessionId: info.forkFromProviderSessionId,
      }, 'main PTY hook received')
    }
    // Reopen with a live app-server: that process keeps the token baked into its environment
    // at spawn. Issuing afresh here would first REVOKE that token under the live process —
    // every turn 401s from then on — while the replacement has no consumer. Reuse the held
    // launch; the provisioning below reuses the same app-server, and renewal keeps running
    // on the held record. (An electron restart empties both maps together, so a fresh spawn
    // with a fresh token is exactly what happens then.)
    //
    // 谁该复用、谁该重签,由引擎的注入契约说了算,不由这里认 provider 名字:令牌绑在哪个东西的
    // 存活上是引擎的进程拓扑决定的(codex 绑 app-server,claude TUI 绑可见进程本身)。表上没有
    // 这个引擎(插件引擎)→ 不复用,与从前一致。
    // 平台那一半与网页版无头宿主共用同一份实现(sessionpage-platform-hooks.ts):复用判定 + 解析。
    // 这里保留的是桌面壳**独有**的那一半 —— 与 provider hook(sidecar / 投递登记)的叠放。
    // #5331 这两发是并发的,不是排队的:平台令牌签发(云,实测 1.4–2.2 s)与 provider 供给
    // (身份 + 能力包物化 + sidecar,实测 1.9–3.3 s)之间没有依赖 —— 从前两段时长直接相加,
    // 全挡在用户面前。现在同时开跑,宿主段的耗时是两者的**最大值**而不是和。
    //
    // ⚠️ 先挂一个空 catch:provider 那一侧若在落地令牌之前就抛,这个 promise 会没人接
    //    (Node 把它算成 unhandledRejection,electron 里直接是一条崩溃日志)。真正的错误
    //    仍由下面的 await 抛出来,一次都不会被吞。
    const hookStartedAt = Date.now()
    const platformPromise = sessionpagePlatformHooks.ptyPlatform(info).then((it) => {
      platformMs = Date.now() - hookStartedAt
      return it
    })
    platformPromise.catch(() => undefined)
    let platformMs = 0
    const logHookLedger = (providerMs: number, reusedHeld: boolean): void => {
      createLogger('sessionpage/pty-start').info({
        sessionId: info.sessionId,
        providerId: info.providerId,
        reusedHeld,
        platformMs,
        providerMs,
        totalMs: Date.now() - hookStartedAt,
      }, 'pty sessionpage host steps')
    }
    const providerStartedAt = Date.now()
    const overridePromise = startSessionTuiHost(sessionTuiHostContext, info, platformPromise.then((it) => it.platform))
    overridePromise.catch(() => undefined)
    const [{ platform, reusedHeld }, override] = await Promise.all([platformPromise, overridePromise])
    logHookLedger(Date.now() - providerStartedAt, reusedHeld)
    if (reusedHeld) {
      const contract = findInjectionContract(info.providerId, 'tui')
      const clientArgs = contract && hasCredentialSink(contract, 'visibleClient', 'providerConfigArgs')
        ? platform.clientArgs
        : []
      return override ? {
        ...override,
        args: [...override.args, ...clientArgs],
        env: { ...platform.env, ...(override.env ?? {}) },
      } : override
    }
    if (!Object.keys(platform.env).length) return override
    if (override) {
      // The app-server already got the relay and token when its process was built inside the
      // hook. But the visible TUI runs codex's own login gate first — auth.json or a supported
      // auth env var — and a platform-quota user has neither, so without this env it lands on
      // the onboarding screen asking for an API key (owner hit this on the real rig). The TUI
      // only draws the UI; inference stays in the app-server, and OPENAI_BASE_URL keeps any
      // stray direct call on the relay where the token is single-model.
      const contract = findInjectionContract(info.providerId, 'tui')
      const clientArgs = contract && hasCredentialSink(contract, 'visibleClient', 'providerConfigArgs')
        ? platform.clientArgs
        : []
      return {
        ...override,
        args: [...override.args, ...clientArgs],
        env: { ...platform.env, ...(override.env ?? {}) },
      }
    }
    // The plain case: no divert, so the session is pinned by environment on its own argv.
    // A provider with no divert still gets its own argv back — the override contract requires
    // a command, and reconstructing one here would drift from the session backend's buildCommand.
    return {
      command: info.baseCommand,
      // 同样只追加(见 claude 分支的说明);非平台会话 clientArgs 为空 → argv 与从前一致。
      args: [...info.baseArgs, ...platform.clientArgs],
      env: { ...platform.env, ...platform.spawnEnv },
    }
  }
}

export interface EmdashPtySessionpageHookDeps {
  /** The callback's `sessionpagePtyHook`, a const built from createSessionpagePtyHook just before the registration. */
  sessionpagePtyHook: ReturnType<typeof createSessionpagePtyHook>
}

/** The callback main.ts hands `emdash.setEmdashPtySessionpageHook`. */
export function createEmdashPtySessionpageHook(deps: EmdashPtySessionpageHookDeps): EmdashPtySessionpageHook {
  const { sessionpagePtyHook } = deps
  return async (info) => {
    const override = await sessionpagePtyHook(info)
    return override ? { ...override, env: override.env ? definedEnv(override.env) : undefined } : null
  }
}

export interface EmdashPtyChatStartupEnvelopeDeps {
  /** The callback's `sessionpageProvisionDeps`, a const declared before the registration. */
  sessionpageProvisionDeps: SessionpageProvisionDeps
  /** The callback's `landChatPageFirstTurn`, a const built from createLandChatPageFirstTurn before the registration. */
  landChatPageFirstTurn: ReturnType<typeof createLandChatPageFirstTurn>
}

/** The callback main.ts hands `emdash.setEmdashPtyChatStartupEnvelope` (#4653). */
export function createEmdashPtyChatStartupEnvelope(deps: EmdashPtyChatStartupEnvelopeDeps): EmdashPtyChatStartupEnvelope {
  const { sessionpageProvisionDeps, landChatPageFirstTurn } = deps
  return async (request) => {
    const provisioned = await provisionSessionpageAgentForSession(
      {
        sessionId: request.sessionId,
        providerId: request.providerId,
        surface: 'tui',
        cwd: request.cwd,
        projectId: request.projectId,
        // spec agent-provisioning:显式命名过就用那个名字开户(与 pty hook 同一口径)。
        displayName: request.agentDisplayName,
      },
      sessionpageProvisionDeps,
    )
    if (!provisioned?.guguAgentUserId) {
      throw new Error(
        `[sessionpage] chat-page first turn: no gugu identity for ${request.sessionId}`,
      )
    }
    const delivered = await landChatPageFirstTurn({
      sessionId: request.sessionId,
      guguAgentUserId: provisioned.guguAgentUserId,
      knownChatId: provisioned.chatId,
      messageId: request.messageId,
      text: request.text,
      taskChatId: request.taskChatId,
      projectId: request.projectId,
    })
    // The terminal leg is not in session-life yet (⑤): its first turn is rendered here, once.
    return renderFirstTurn(request.text.trim(), delivered.render).text
  }
}

export interface EmdashPtySessionpageTeardownDeps {
  /** The callback's `sessionpagePlatformHooks`, a const declared before the registration. */
  sessionpagePlatformHooks: SessionpagePlatformHooks
}

/** The callback main.ts hands `emdash.setEmdashPtySessionpageTeardown`. */
export function createEmdashPtySessionpageTeardown(deps: EmdashPtySessionpageTeardownDeps): EmdashPtySessionpageTeardown {
  const { sessionpagePlatformHooks } = deps
  return async (sessionId) => {
    // Do not revoke sender debt here: stopSession can reopen the same durable conversation/identity.
    // Revocation is permanent and belongs to the archive/delete reaper that removes that identity.
    await runSessionpagePtyTeardownSteps({
      stopTransport: async () => {
        await teardownSessionpageSessionRuntimes(sessionId)
      },
      // Settle and revoke any platform token this session held; leaving it alive would keep
      // billing a session that no longer exists.
      settlePlatform: () => {
        // The PTY exit callback can run outside the AsyncLocalStorage scope that marks a
        // controlled platform restart. Carry the retiring generation explicitly so that a
        // restart release cannot be mistaken for final session end and forget the recovery
        // target before the replacement owner is admitted.
        const expectedAccessSessionId = platformCredentialGenerationForSession(sessionId) ?? undefined
        return sessionpagePlatformHooks.release(
          sessionId,
          expectedAccessSessionId,
        )
      },
      // claude 会话结束也要摘登记:否则下次投递会打给一个已经不存在的会话,报的还是 claude 的错、
      // 指不到「会话没了」这个成因。摘掉后投递会响亮地说「没有投递登记」。
      restoreCompatibilityOwner: () => {
        demoteSessionpageDeliveryOwnerFromRegistration((replaceAfterRelease) => {
          claudeSessionDelivery.teardown(sessionId, replaceAfterRelease)
        }, 'claude')
      },
    })
  }
}
