import { randomUUID } from 'node:crypto'
import { isGuguPermissionMode, type GuguPermissionMode } from '@gugu/session-core/acp'
import { providerConsumesStartupPrompt } from '@gugu/session-core/agents/plugins'
import type { AgentProviderId } from '@gugu/session-plugins/agents'
import { pluginIdForAgentType } from '@gugu/core/agentTypes'
import { agentSupportsPermissionMode } from '@shared/core/agents/agent-payload'
import { getPlugin, listPlugins, toAgentProviderId } from '@main/core/agents/plugin-registry'
import { resolveAgentSessionProject } from '@main/core/projects/operations/resolve-agent-session-project'
import { resolveAssistantSessionWorkspace } from '@main/core/projects/operations/session-directory-workspace'
import { openProject } from '@main/core/projects/operations/openProject'
import { persistedWorkspacePath, resolveSession } from '@main/core/projects/utils'
import { projectManager } from '@main/core/projects/project-manager'
import { getSessions } from '@main/core/sessions/getSessions'
import { sessionService } from '@main/core/sessions/session-service'
import { attachAgentToSession } from '@main/core/sessions/attach-agent-to-session'
import { rollbackAgentSessionStartup } from '@main/core/sessions/agent-session-startup'
import { assertNoDeliveryEnvelopeInPersistedText } from '@main/core/sessions/build-session-row'
import { UNATTENDED_SESSION_PERMISSION_MODE } from '@main/core/sessions/unattended-session-autonomy'
import { recordChildHarnessDefault } from '@main/core/sessions/child-harness-default'
import { sessionLife } from '@main/core/sessions/session-life'
import { admitCreationTurns, bindIdentityThenCreate, claimIdentityCreation } from '@main/core/sessions/session-life-creation'
import { unbindSessionAgent } from '@main/core/sessionpage/sessionpage-session-agent'
import { RETIRED_REMOTE_WORKSPACE_MESSAGE } from '@main/core/workspaces/resolve-workspace-kind'
import { log } from '@main/lib/logger'
import { resolveCreateModelChoice } from './core/sessions/spawn-model-selection'

export interface SessionpageAgentSessionStartInput {
  agentUserId: string
  /** Existing owner-checked roster binding when replaying an interrupted create. */
  existingSessionId?: string
  displayName: string
  agentType: string
  projectPath: string
  /** Set by the authenticated host after checking the provision's assistant role. */
  assistant?: { deviceId: string; ownerId: string }
  chatId: string
  initialText?: string
  initialPrompt?: string
  initialMessageId?: string
  initialChatPublicId?: number | null
  initialChatKind?: string | null
  specialFocus?: string | null
  avatar?: string | null
  /**
   * 建的人在创建框里选的模型(#6264),与手机「新建会话」同一套取值:`platform:` 前缀 = 咕咕平台模型,
   * 其它 = 这家 agent 自家的模型。缺席 = 没选,回落 agent 级选择。
   */
  model?: string | null
  /** 创建框里选的思考强度档位 id(#6264,如 high)。缺席 = 没选,用这家 agent 的默认。 */
  effort?: string | null
  /**
   * 创建框里选的权限模式(#6264,GuguPermissionMode)。缺席 = 没选,按无人值守默认档;
   * 选了这家 agent 没有的档当场拒,❌ 不静默换档。
   */
  permissionMode?: string | null
  /**
   * #7199 这个 agent 开子 agent 不指定 harness 时用哪个(child-harness-default.ts)。缺席 = 没配,子 agent 继承它自己的。
   * 这台机器不认得这个 harness 就当场拒建,❌ 记下一个以后 spawn 才炸的设置。
   */
  childHarness?: string | null
  signal: AbortSignal
}

export interface SessionpageAgentSessionProvisioned {
  guguAgentUserId: string
  chatId: string
  created: boolean
  sessionId: string
  projectId: string
}

export interface SessionpageAgentSessionProvisioner {
  (input: {
    agentUserId: string
    displayName: string
    /** The normalized provider used by attachAgentToSession and ACP startSession. */
    providerId: AgentProviderId
    projectPath: string
    chatId: string
    sessionId: string
    projectId: string
  }): Promise<{ guguAgentUserId: string; chatId: string; created: boolean }>
}

// #4182 —— 用任务 bundle 自己的 logger（host-boundary：会话页 bundle 不 import 宿主模块）。
const agentSessionLog = {
  info: (fields: Record<string, unknown>, msg: string) => log.info({ scope: 'sessionpage/agent-session', ...fields }, msg),
  error: (fields: Record<string, unknown>, msg: string) => log.error({ scope: 'sessionpage/agent-session', ...fields }, msg),
}

/**
 * Create one durable session and start it through the same ACP runtime used by session-page sessions.
 * The host callback performs the gugu identity/cache/owner projection via provisionSessionpageAgentForSession
 * before the provider session is started, so a successful return always has a live delivery owner.
 */
export async function startSessionpageAgentSession(
  input: SessionpageAgentSessionStartInput,
  provision: SessionpageAgentSessionProvisioner,
): Promise<SessionpageAgentSessionProvisioned> {
  const release = claimIdentityCreation(input.agentUserId)
  try {
    return await startSessionpageAgentSessionClaimed(input, provision)
  } finally {
    release()
  }
}

async function startSessionpageAgentSessionClaimed(
  input: SessionpageAgentSessionStartInput,
  provision: SessionpageAgentSessionProvisioner,
): Promise<SessionpageAgentSessionProvisioned> {
  // #4181 —— 这条链路曾静默挂死 30 分钟以上且零日志。每个阶段落一行，挂点自己报名；
  // #4184 —— host-owned abort：每个阶段边界检查取消（150s 有界启动预算）。两套互补：测点管可见，abort 管有界。
  const signal = input.signal
  const throwIfAborted = () => signal.throwIfAborted()
  throwIfAborted()
  const startedAt = Date.now()
  const mark = (stage: string) =>
    agentSessionLog.info({ agentUserId: input.agentUserId, stage, elapsedMs: Date.now() - startedAt }, 'agent session start stage — #4181')
  agentSessionLog.info({ agentUserId: input.agentUserId, agentType: input.agentType, displayName: input.displayName }, 'agent session start begin — #4181')
  // 目录还没登记 / 隐式任务工作区还没建(没有渲染层的咕咕 server)时当场补齐,见 resolve-agent-session-project.ts。
  const assistantWorkspace = input.assistant ? await resolveAssistantSessionWorkspace(input.projectPath, {
    sessionId: input.existingSessionId, assistantId: input.agentUserId, deviceId: input.assistant.deviceId, ownerId: input.assistant.ownerId,
  }) : null
  const project = assistantWorkspace?.project ?? await resolveAgentSessionProject(input.projectPath)
  throwIfAborted()
  mark('projects-loaded')
  const opened = projectManager.getProject(project.id)
    ? { repositoryWorkspaceId: project.repositoryWorkspaceId }
    : await openProject(project.id).then((result) => {
      if (!result.success) throw new Error(`session-page project ${project.id} failed to open: ${result.error.type}`)
      return result.data
    })
  mark('project-opened')
  const repositoryWorkspaceId = assistantWorkspace?.workspaceId ?? opened.repositoryWorkspaceId ?? project.repositoryWorkspaceId
  if (!repositoryWorkspaceId)
    throw new Error(`session-page project ${project.id} has no repository workspace to run in`)
  const provider = toAgentProviderId(pluginIdForAgentType(input.agentType))
  const existing = input.existingSessionId
    ? (await getSessions()).find((session) => session.id === input.existingSessionId)
    : undefined
  if (input.existingSessionId && (!existing || existing.projectId !== project.id || existing.providerId !== provider || existing.runtime !== 'acp')) {
    throw new Error(`agent.create cannot resume its bound task ${input.existingSessionId}`)
  }
  const sessionId = existing?.id ?? randomUUID()
  // 在建会话之前解释模型:选了一个这台机器给不了的模型就当场拒,❌ 不静默落成自家模型(那会去烧用户自己的 Key,
  // 在一台没登录过这家 agent 的服务器上就是 401)。
  const modelChoice = await resolveCreateModelChoice(provider, 'acp', input.model)
  throwIfAborted()
  // 权限模式同理:这家 agent 没声明这一档就当场拒;没选按无人值守默认档。
  const requestedPermissionMode = input.permissionMode?.trim() || null
  let permissionMode: GuguPermissionMode = UNATTENDED_SESSION_PERMISSION_MODE
  if (requestedPermissionMode) {
    if (!isGuguPermissionMode(requestedPermissionMode)) {
      throw new Error(`agent.create 权限模式「${requestedPermissionMode}」不是咕咕的权限档`)
    }
    if (!agentSupportsPermissionMode(getPlugin(provider).capabilities, requestedPermissionMode)) {
      throw new Error(`agent.create ${provider} 没有「${requestedPermissionMode}」这一档权限`)
    }
    permissionMode = requestedPermissionMode
  }
  const effort = input.effort?.trim() || null
  const childHarness = input.childHarness?.trim() || null
  if (childHarness && !listPlugins().some((plugin) => plugin.metadata.id === childHarness)) {
    throw new Error(`agent.create 子 agent 默认 harness「${childHarness}」这台机器不认得`)
  }
  assertNoDeliveryEnvelopeInPersistedText(input.initialText, 'origin.firstUtterance')
  const promptCapability = getPlugin(provider).capabilities.prompt
  const acceptsDeliveryBridgeStartup = promptCapability.startupDelivery === 'delivery-bridge'
  if (input.initialPrompt && !providerConsumesStartupPrompt(promptCapability, 'pty') && !acceptsDeliveryBridgeStartup) {
    throw new Error(
      `agent.create ${provider} received an initial prompt but does not declare an argv/stdin startup channel`,
    )
  }
  const cleanup = () => rollbackAgentSessionStartup({
    projectId: project.id, sessionId, created: !existing, started: false,
  })
  try {
    throwIfAborted()
    // 落行并挂载(挂不上就撤掉这一行再抛,见 attachAgentToSession);ACP 会话的引擎在下面显式起。
    // The identity this command was given is bound first (identity is its own persistent fact; the identity stage
    // reads it as bound). A new session row that cannot be written takes its binding back with it.
    let provisioned!: Awaited<ReturnType<typeof provision>>
    const bindIdentity = async (projectPath: string) => {
      provisioned = await provision({
        agentUserId: input.agentUserId,
        displayName: input.displayName,
        providerId: provider,
        projectPath,
        chatId: input.chatId,
        sessionId,
        projectId: project.id,
      })
    }
    let session: Awaited<ReturnType<typeof attachAgentToSession>>
    if (existing) {
      session = existing
      await sessionService.ensureSessionMounted(session.id)
      const mounted = resolveSession(project.id, session.id)
      if (!mounted) throw new Error(`session-page agent session ${session.id} is not mounted`)
      await bindIdentity(mounted.sessionPath)
    } else {
      // From the workspace's persisted record (the path mounting it uses): nothing has mounted a new session yet, and
      // the in-memory registry holds a workspace only once something mounts or leases it (a new account has neither).
      const projectPath = persistedWorkspacePath(repositoryWorkspaceId)
      if (!projectPath) throw new Error(RETIRED_REMOTE_WORKSPACE_MESSAGE)
      session = await bindIdentityThenCreate(() => bindIdentity(projectPath), () => attachAgentToSession({
      id: sessionId,
      projectId: project.id,
      workspaceId: repositoryWorkspaceId,
      provider,
      // 这条会话就是这个 agent 的运行时:它的名字就是这个 agent 在通讯录里的名字。
      agentDisplayName: input.displayName,
      permissionMode,
      ...(effort ? { effort } : {}),
      // 不带首句 = 常驻,等主人的第一条消息:出生 idle(#7199;从前记一句占位当首轮,一出生就「在干活」,云电脑永远不闲)。
      origin: input.initialText?.trim() ? { kind: 'create', firstUtterance: input.initialText.trim() } : { kind: 'resident' },
      runtime: 'acp',
      ...(modelChoice
        ? { ...(modelChoice.model ? { model: modelChoice.model } : {}), platformModel: modelChoice.platformModel }
        : {}),
    }),
      () => unbindSessionAgent(sessionId, process.env))
    }
    throwIfAborted()
    mark('identity-provisioned')
    // 在首轮跑起来之前记下:首轮里就可能开子 agent。
    if (childHarness) await recordChildHarnessDefault(provisioned.guguAgentUserId, childHarness)
    // The identity is bound above as part of creation; session-life starts the session from here and its LifeView
    // tells whether the start succeeded. The command answers now with the identity it was given.
    // Its creation turn (the first task / first message) is admitted here once, under the session's stable
    // `<id>:creation:0`: a replayed create of the same bound session finds it queued and admits nothing twice.
    if (session.providerSessionId) sessionLife().start(session.id, 'user-open')
    else await admitCreationTurns({ ...session, initialQueue: input.initialPrompt ? [{ text: input.initialPrompt, origin: 'communication' }] : undefined })
    mark('life-admitted')
    return { ...provisioned, sessionId: session.id, projectId: project.id }
  } catch (error) {
    agentSessionLog.error(
      { agentUserId: input.agentUserId, elapsedMs: Date.now() - startedAt, error: error instanceof Error ? error.message : String(error) },
      'agent session start failed — #4181',
    )
    // ACP's existing start owner cancels an in-flight handshake when stopped. A late
    // session-id-only stop here could instead kill a successful retry of this task.
    await cleanup()
    throw error
  }
}
