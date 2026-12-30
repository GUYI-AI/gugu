import { hostname } from 'os'
import { renderFirstTurn, type FirstTurnRender } from '@gugu/core/local/agent/firstTurnRender'
import { formatDeliveryTimestamp, type GuguIdentity } from '@gugu/core/local/agent/deliveryEnvelope'
import { createLogger } from './lib/logger'
import { makeChatClient, makeIdentityClient } from './supabase'
import type { createAccountAuth } from './foundation/account'
import { landAgentCardFirstTurn } from './sessionpage/agent-card-first-turn'
import { isFirstTurnMessageLanded } from './sessionpage/first-turn-message'
import { privateFolderPlace } from './sessionpage/sessionpage-identity-host'
import {
  openOwnerDirectChatForAgent,
  readSessionpageAgentBinding,
  type SessionpageProvisionDeps,
} from './sessionpage/emdash-agent-provisioning'
import {
  startSessionTuiHost,
  type SessionTuiHostContext,
  type SessionTuiHostOverride,
  type SessionTuiStartInfo as EmdashPtySessionpageStartInfo,
} from './sessionpage/session-tui-host-start'
import type { SessionpagePlatformHooks } from './sessionpage/sessionpage-platform-hooks'
import { findInjectionContract, hasCredentialSink } from './engine-injection-contract'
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
  // Sidecar-backed session-TUI legs (codex app-server, opencode-family serve) deliver over their own socket and
  // publish turn boundaries back through this one relay; the host never writes to the PTY for them.
  // 被打断的 stop 与等待边也走这一条;翻法只有 `relayTurnLifecycleEvent` 一处。
  const sessionpageProvisionDeps = {
    ...provisionDeps,
    onTurnLifecycle: ({ sessionId, providerId, projectId }: {
      sessionId: string; providerId: string; projectId?: string | null
    }, edge: TurnLifecycleEdge) => {
      if (!projectId) {
        reportMissingProject(`[sessionpage] cannot relay ${providerId} turn lifecycle without a project id: ${sessionId}`)
        return
      }
      emdash.emitSessionpageAgentEvent(relayTurnLifecycleEvent(edge, { sessionId, providerId, projectId }, Date.now()))
    },
  }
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
  getSessionpageAuth: ReturnType<typeof createAccountAuth>['sessionpageAuth']
  localDeviceId: () => Promise<string | null>
  /** The folder its private chat gets when it was born outside a chat (`sessionPrivateFolder`). */
  privateFolderOf: (sessionId: string) => Promise<string | null>
  getLocalDeviceSelfSnapshot: () => Promise<{ label: string } | null>
  envelopeSenderIdentities: (senderUserId: string, accessToken: string | undefined) => Promise<Map<string, GuguIdentity>>
}

// Land the first prompt once in chat before startup (@@@first-turn-lands-once), then mark it read to prevent redelivery.
// ACP and PTY both render this temporary envelope; the persisted prompt stays plain text.
export function createLandChatPageFirstTurn(deps: LandChatPageFirstTurnDeps) {
  const { getSessionpageAuth, localDeviceId, privateFolderOf, getLocalDeviceSelfSnapshot, envelopeSenderIdentities } = deps
  return async (input: {
    sessionId: string
    guguAgentUserId: string
    knownChatId: string | null | undefined
    messageId: string
    text: string
    /** gugu-dev#181 派任务:首句落成这个对话里的一张 Agent 卡(agent-card-first-turn.ts),❌ 进 agent 私聊。 */
    taskChatId?: string
    projectId: string
    cwd: string
  }): Promise<{ chatId: string; render: FirstTurnRender }> => {
    const content = input.text.trim()
    if (!content) throw new Error(`chat-page first turn for ${input.sessionId} has no text`)
    const auth = await getSessionpageAuth()
    if (!auth) throw new Error('chat-page startup envelope: owner not authenticated')
    if (input.taskChatId) {
      const deviceId = await localDeviceId()
      if (!deviceId) throw new Error(`Agent card for ${input.sessionId}: this device is not registered yet`)
      return landAgentCardFirstTurn({
        auth,
        sessionId: input.sessionId,
        projectId: input.projectId,
        cwd: input.cwd,
        agentUserId: input.guguAgentUserId,
        chatId: input.taskChatId,
        messageId: input.messageId,
        text: content,
        deviceId,
        machineLabel: (await getLocalDeviceSelfSnapshot())?.label || hostname(),
        senderIdentities: await envelopeSenderIdentities(auth.userId, auth.accessToken),
        timestamp: formatDeliveryTimestamp(new Date().toISOString()),
        env: process.env,
      })
    }
    const chatId = input.knownChatId || await openOwnerDirectChatForAgent(input.guguAgentUserId, auth.accessToken, process.env,
      await privateFolderPlace(privateFolderOf, localDeviceId, input.sessionId))
    // The row's own text is rendered later (renderFirstTurn); landing fixes the chat facts it renders with.
    const render: FirstTurnRender = {
      kind: 'envelope',
      envelope: { guguUserId: input.guguAgentUserId, chatId, messageId: input.messageId, senderUserId: auth.userId, replyTo: null },
      identities: await envelopeSenderIdentities(auth.userId, auth.accessToken),
      chat: { publicId: null, name: null, kind: 'dm' },
      timestamp: formatDeliveryTimestamp(new Date().toISOString()),
    }
    const chat = makeChatClient(auth.accessToken)
    if (!await isFirstTurnMessageLanded(chat, input.sessionId, input.messageId)) {
      const { error: messageError } = await chat.rpc('send_message_idempotent', {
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
    }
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
  autonomyDebugLogger: ReturnType<typeof createLogger>
  sessionpagePlatformHooks: SessionpagePlatformHooks
  sessionTuiHostContext: SessionTuiHostContext
}

export function createSessionpagePtyHook(deps: SessionpagePtyHookDeps) {
  const { autonomyDebugLogger, sessionpagePlatformHooks, sessionTuiHostContext } = deps
  return async (info: EmdashPtySessionpageStartInfo): Promise<SessionTuiHostOverride | null> => {
    if (process.env.GUGU_DEBUG_AUTONOMY === '1') {
      autonomyDebugLogger.warn({
        sessionId: info.sessionId,
        providerId: info.providerId,
        permissionMode: info.permissionMode,
        resumeProviderSessionId: info.resumeProviderSessionId,
        forkFromProviderSessionId: info.forkFromProviderSessionId,
      }, 'main PTY hook received')
    }
    // Reuse the token baked into a live sidecar; replacing it would revoke the one still in use.
    // Platform and provider work run together. Observe early rejections until Promise.all joins them.
    // Apply model quota around every provider hook; a plain launch keeps its own argv and gets the relay environment.
    const hookStartedAt = Date.now()
    let platformMs = 0
    const platformPromise = sessionpagePlatformHooks.ptyPlatform(info).then((it) => {
      platformMs = Date.now() - hookStartedAt
      return it
    })
    platformPromise.catch(() => undefined)
    const providerStartedAt = Date.now()
    const forProvider = platformPromise.then(it => it.platform)
    forProvider.catch(() => undefined)
    const overridePromise = startSessionTuiHost(sessionTuiHostContext, info, forProvider)
    overridePromise.catch(() => undefined)
    const [{ platform, reusedHeld }, override] = await Promise.all([platformPromise, overridePromise]).catch(async error => {
      // The provider can fail before the concurrent issue finishes, before local-session owns teardown.
      const issued = await platformPromise.catch(() => null)
      if (issued && !issued.reusedHeld && issued.platform.accessSessionId) {
        await sessionpagePlatformHooks.release(info.sessionId, issued.platform.accessSessionId)
      }
      throw error
    })
    const providerMs = Date.now() - providerStartedAt
    createLogger('sessionpage/pty-start').info({
      sessionId: info.sessionId,
      providerId: info.providerId,
      reusedHeld,
      platformMs,
      providerMs,
      totalMs: Date.now() - hookStartedAt,
    }, 'pty sessionpage host steps')
    if (reusedHeld ? !override : Object.keys(platform.env).length === 0) return override
    if (override) {
      // The app-server already got the relay and token when its process was built inside the
      // hook. But the visible TUI runs codex's own login gate first — auth.json or a supported
      // auth env var — and a platform-quota user has neither, so without this env it lands on
      // the onboarding screen asking for an API key (owner hit this on the real rig). The TUI
      // only draws the UI; inference stays in the app-server, and OPENAI_BASE_URL keeps any
      // stray direct call on the relay where the token is single-model.
      const contract = findInjectionContract(info.providerId, 'tui')
      const clientArgs = contract && hasCredentialSink(contract, 'visibleClient', 'providerConfigArgs') ? platform.clientArgs : []
      return { ...override, args: [...override.args, ...clientArgs], env: { ...platform.env, ...override.env } }
    }
    return {
      // Reuse the session backend's built command for a plain launch; rebuilding it here could drift.
      command: info.baseCommand,
      args: [...info.baseArgs, ...platform.clientArgs],
      env: { ...platform.env, ...platform.spawnEnv },
    }
  }
}

export function createEmdashPtySessionpageHook(
  { sessionpagePtyHook }: { sessionpagePtyHook: ReturnType<typeof createSessionpagePtyHook> },
): EmdashPtySessionpageHook {
  return async (info) => {
    const override = await sessionpagePtyHook(info)
    return override ? { ...override, env: override.env ? definedEnv(override.env) : undefined } : null
  }
}

export function createEmdashPtyChatStartupEnvelope({ sessionpageProvisionDeps, landChatPageFirstTurn }: {
  sessionpageProvisionDeps: SessionpageProvisionDeps
  landChatPageFirstTurn: ReturnType<typeof createLandChatPageFirstTurn>
}): EmdashPtyChatStartupEnvelope {
  return async (request) => {
    // Bound by this start's identity stage (session-life-pty), before the process stage that lands its first turn.
    const provisioned = await readSessionpageAgentBinding(
      { sessionId: request.sessionId, providerId: request.providerId, surface: 'tui' },
      sessionpageProvisionDeps,
      'chat-page first turn',
    )
    if (!provisioned) {
      throw new Error(`[sessionpage] chat-page first turn: no gugu identity for ${request.sessionId}`)
    }
    const delivered = await landChatPageFirstTurn({
      sessionId: request.sessionId,
      guguAgentUserId: provisioned.guguAgentUserId,
      knownChatId: provisioned.chatId,
      messageId: request.messageId,
      text: request.text,
      taskChatId: request.taskChatId,
      projectId: request.projectId,
      cwd: request.cwd,
    })
    // The terminal leg is not in session-life yet (⑤): its first turn is rendered here, once.
    return (text) => renderFirstTurn(text.trim(), delivered.render).text
  }
}

export function createEmdashPtySessionpageTeardown(
  { sessionpagePlatformHooks }: { sessionpagePlatformHooks: SessionpagePlatformHooks },
): EmdashPtySessionpageTeardown {
  return async (sessionId) => {
    // Do not revoke sender debt here: stopSession can reopen the same durable conversation/identity.
    // Revocation is permanent and belongs to the identity removal (archive, permanent delete) that releases its roster row.
    await runSessionpagePtyTeardownSteps({
      stopTransport: () => teardownSessionpageSessionRuntimes(sessionId),
      // The PTY exit callback can run outside the AsyncLocalStorage scope that marks a
      // controlled platform restart. Carry the retiring generation explicitly so that a
      // restart release cannot be mistaken for final session end and forget the recovery
      // target before the replacement owner is admitted.
      // Settle and revoke any platform token this session held; leaving it alive would keep
      // billing a session that no longer exists.
      settlePlatform: () => sessionpagePlatformHooks.release(sessionId, platformCredentialGenerationForSession(sessionId) ?? undefined),
      restoreCompatibilityOwner: () => {
        // claude 会话结束也要摘登记:否则下次投递会打给一个已经不存在的会话,报的还是 claude 的错、
        // 指不到「会话没了」这个成因。摘掉后投递会响亮地说「没有投递登记」。
        demoteSessionpageDeliveryOwnerFromRegistration((replaceAfterRelease) => {
          claudeSessionDelivery.teardown(sessionId, replaceAfterRelease)
        }, 'claude')
      },
    })
  }
}
