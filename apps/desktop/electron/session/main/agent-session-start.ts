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
import type { LifecycleSession } from '@shared/core/sessions/sessions'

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
  /** A `platform:` option or a harness model. An absent choice keeps the agent default. */
  model?: string | null
  /** #6264 An absent effort keeps the harness default; the same setting serves remote and phone creation. */
  effort?: string | null
  /** Defaults to the unattended mode. Explicit choices must be supported by this harness. */
  permissionMode?: string | null
  /** Default harness for this agent's children. */
  // #7199 Reject a configured child harness the host cannot provide. Accepting it here would record a choice that always fails later at spawn.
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

/** Bind the delivery identity before starting the session through session life. */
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
  const { signal } = input
  signal.throwIfAborted()
  const startedAt = Date.now()
  // #4181 This path once stalled for over 30 minutes without diagnostics. Trace stages separately
  // from the host-owned cancellation budget (#4184), which still must stop work at phase boundaries.
  const mark = (stage: string) =>
    agentSessionLog.info({ agentUserId: input.agentUserId, stage, elapsedMs: Date.now() - startedAt }, 'agent session start stage — #4181')
  agentSessionLog.info({ agentUserId: input.agentUserId, agentType: input.agentType, displayName: input.displayName }, 'agent session start begin — #4181')
  const assistantWorkspace = input.assistant ? await resolveAssistantSessionWorkspace(input.projectPath, {
    sessionId: input.existingSessionId, assistantId: input.agentUserId, deviceId: input.assistant.deviceId, ownerId: input.assistant.ownerId,
  }) : null
  const project = assistantWorkspace?.project ?? await resolveAgentSessionProject(input.projectPath)
  signal.throwIfAborted()
  mark('projects-loaded')
  let openedWorkspaceId: string | null | undefined
  if (!projectManager.getProject(project.id)) {
    const opened = await openProject(project.id)
    if (!opened.success) throw new Error(`session-page project ${project.id} failed to open: ${opened.error.type}`)
    openedWorkspaceId = opened.data.repositoryWorkspaceId
  }
  mark('project-opened')
  const repositoryWorkspaceId = assistantWorkspace?.workspaceId ?? openedWorkspaceId ?? project.repositoryWorkspaceId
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
  // Resolve explicit choices before creating a durable session.
  // ❌ Falling back to the harness model would spend the person's own key; a fresh server with no harness login would instead return 401.
  const modelChoice = await resolveCreateModelChoice(provider, 'acp', input.model)
  signal.throwIfAborted()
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
  try {
    signal.throwIfAborted()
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
    // Lifecycle: an existing session is found and started whether or not this home can name it (@@@session-outside-home).
    let session: LifecycleSession
    if (existing) {
      session = existing
      await sessionService.ensureSessionMounted(session.id)
      const mounted = resolveSession(project.id, session.id)
      if (!mounted) throw new Error(`session-page agent session ${session.id} is not mounted`)
      await bindIdentity(mounted.sessionPath)
    } else {
      // A new account may have a workspace on disk before it has any mounts.
      const projectPath = persistedWorkspacePath(repositoryWorkspaceId)
      if (!projectPath) throw new Error(RETIRED_REMOTE_WORKSPACE_MESSAGE)
      // Identity is committed before startup, and the binding rolls back if the row cannot be written or mounted.
      session = await bindIdentityThenCreate(
        () => bindIdentity(projectPath),
        () => {
          const firstUtterance = input.initialText?.trim()
          return attachAgentToSession({
            id: sessionId,
            projectId: project.id,
            workspaceId: repositoryWorkspaceId,
            provider,
            agentDisplayName: input.displayName,
            permissionMode,
            ...(effort ? { effort } : {}),
            origin: firstUtterance ? { kind: 'create', firstUtterance } : { kind: 'resident' },
            runtime: 'acp',
            ...(modelChoice?.model ? { model: modelChoice.model } : {}),
            ...(modelChoice ? { platformModel: modelChoice.platformModel } : {}),
          })
        },
        () => unbindSessionAgent(sessionId, process.env),
      )
    }
    signal.throwIfAborted()
    mark('identity-provisioned')
    // The first turn can spawn children, so publish their default before starting it.
    if (childHarness) await recordChildHarnessDefault(provisioned.guguAgentUserId, childHarness)
    // #7199 Without a first message the resident session starts idle. A placeholder first turn made
    // the cloud machine look permanently busy. A real first turn keeps a stable replay key.
    if (session.providerSessionId) sessionLife().start(session.id, 'user-open')
    else await admitCreationTurns({ ...session, initialQueue: input.initialPrompt ? [{ text: input.initialPrompt, origin: 'communication' }] : undefined })
    mark('life-admitted')
    return { ...provisioned, sessionId: session.id, projectId: project.id }
  } catch (error) {
    agentSessionLog.error(
      { agentUserId: input.agentUserId, elapsedMs: Date.now() - startedAt, error: error instanceof Error ? error.message : String(error) },
      'agent session start failed — #4181',
    )
    // Session life owns cancellation of a starting runtime. A stop here could affect a retry.
    await rollbackAgentSessionStartup({ projectId: project.id, sessionId, created: !existing, started: false })
    throw error
  }
}
