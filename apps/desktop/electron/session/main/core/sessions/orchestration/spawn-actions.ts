import { machineLocalProjectsOf, machineOutwardProjectIds } from '../../projects/project-public-id';
import { getProjectById } from '../../projects/operations/getProjects';
import { sessionpageProjectGroupForSession } from '@main/core/sessionpage/sessionpage-session-agent';
import type { RemoteSessionCaller, AppSpawnAction } from '@gugu/session-core/session-record/contract';
import { appDeviceId } from '@shared/extensions/machine-call';
import { sessionpageLegFor } from '@shared/core/sessions/provider-selection';
import { createStageLedger } from '@main/lib/stage-ledger';
import { sessionpageLegOfView, type SessionRuntime } from '@shared/core/sessions/sessions';
import { encodeTypedId } from '@gugu/core/shared/typedId.mjs';
import { platformOptionId } from '@shared/platform-model-id';
import { getPlugin } from '../../agents/plugin-registry';
import { sessionPlatformModel } from '../platform-model-selection';
import { mapSessionRowToSession } from '../utils';
import type { DeliveryEnvelope, SessionAction, SessionCallerContext, SessionRow, SessionSnapshot } from './types';
import { sessionModel, snapshot, transportOf } from './rows';
import { envelopeOf, localEnvelopeSender, remoteEnvelopeSender } from './envelope';
import { assertOfferedHarness, assertSpawnableSurface, callerChildHarnessDefault } from './harness-gates';
import { carriedPlatformModel, newSessionEngine, newSessionMemory, resolveSpawnModelSelection, spawnModelSelection } from './model-choice';
import { SPAWN_ACTION_BUDGET_MS, createChildSession, namedPlacement, projectRootPlacement, spawnedBy } from './child-session';

type SpawnAction = Extract<SessionAction, { action: 'spawn' }>;

function spawnLedger(what: string, fields: Record<string, unknown>) {
  return createStageLedger({ scope: 'sessionpage/session-spawn', what, fields, budgetMs: SPAWN_ACTION_BUDGET_MS });
}

async function modelForLocalSpawn(
  context: SessionCallerContext, caller: SessionRow, action: SpawnAction, transport: SessionRuntime, signal?: AbortSignal,
) {
  const callerSession = mapSessionRowToSession(caller);
  // #7199 A configured child harness counts as a named harness. Otherwise inherit the caller's.
  const requestedHarness = action.harness?.trim() || (await callerChildHarnessDefault(caller.id, callerSession.providerId));
  const requestedModel = action.model?.trim() || undefined;
  const provider = requestedHarness ? assertOfferedHarness(requestedHarness) : callerSession.providerId;
  await assertSpawnableSurface(provider, transport);
  signal?.throwIfAborted();
  const callerPlatform = requestedHarness && !requestedModel ? await sessionPlatformModel(context.sessionId) : null;
  const selection =
    (callerPlatform ? await carriedPlatformModel(platformOptionId(callerPlatform.modelId), provider, transport) : null)
    ?? (await resolveSpawnModelSelection(provider, transport, requestedModel));
  return {
    provider,
    selectionKind: selection.kind,
    // Keep the caller's native model unless a harness override chooses its own default.
    model: selection.kind === 'gugu' ? undefined : selection.model ?? (requestedHarness ? undefined : callerSession.model),
    // The gateway token already pins a platform model. A harness model here could contradict it.
    platformModel: selection.kind === 'gugu' ? { modelId: selection.modelId } : requestedHarness || requestedModel ? null : undefined,
  };
}

export async function spawnSession(
  context: SessionCallerContext, action: SpawnAction, caller: SessionRow, signal?: AbortSignal,
): Promise<SessionSnapshot> {
  signal?.throwIfAborted();
  const ledger = spawnLedger('session spawn action', { callerSessionId: context.sessionId });
  const prompt = action.prompt.trim();
  if (!prompt) throw new Error('prompt is required');
  if (!caller.workspaceId || caller.workspaceId !== context.workspaceId) {
    throw new Error('current session workspace is not ready');
  }

  // An unnamed target shares the caller's working copy. A named project uses its root workspace.
  const named = await namedPlacement(action);
  const { projectId, workspaceId } = named
    ? await projectRootPlacement(named, `project ${action.project_path ?? action.project_id}`)
    : { projectId: context.projectId, workspaceId: caller.workspaceId };
  signal?.throwIfAborted();
  const transport = action.transport ?? transportOf(caller);
  const { provider, selectionKind, model, platformModel } = await modelForLocalSpawn(context, caller, action, transport, signal);
  ledger.mark('model-selection-resolved', { source: selectionKind });
  signal?.throwIfAborted();

  // Read the local roster before creating the session. Record why group routing is unavailable.
  // Read this before creating the child. Hiding a roster read error by silently falling back to point-to-point was the bug; a post-create failure strands a live child with a failed receipt.
  const projectGroup = await sessionpageProjectGroupForSession(context.sessionId, process.env);
  ledger.mark('project-group-resolved', { group: projectGroup.kind === 'group' ? 'yes' : projectGroup.reason });
  signal?.throwIfAborted();
  const { relations, not_reached } = await spawnedBy({ localSessionId: context.sessionId }, action.parent_session_id);
  const row = await createChildSession({
    ledger, projectId, workspaceId, provider, transport, prompt,
    title: action.title, thinking: action.thinking, sourceLink: action.source_link,
    envelope: envelopeOf(await localEnvelopeSender(caller)),
    ...(action.chat_id ? { birthGroup: { chatId: action.chat_id, asTask: true } } : {}),
    // #4366 A platform session stores no harness model. Inheriting only that column made its child fall back to BYOK.
    // The platform selection lives separately from the harness model and follows the caller.
    model, platformModel, inheritPlatformModelFrom: context.sessionId, relations, signal,
  });
  const state = snapshot(row, {}, await sessionModel(row), await machineOutwardProjectIds());
  // #4631 Resolve the typed session address at send time, so spawn need not wait for a user ID.
  // The same-project group route must name the child: an agent’s unaddressed broadcast never wakes it.
  const childAddress = encodeTypedId('session', row.id);
  return {
    ...state,
    ...(not_reached.length ? { not_reached } : {}),
    message_route: projectGroup.kind === 'group' && projectId === context.projectId
      ? { tool: 'message_send', chat_id: projectGroup.groupChatId, to_user_ids: [childAddress] }
      : { tool: 'session_message', to: [childAddress] },
  };
}

/** App spawns use new-session defaults and record both the App and its operating agent. */
type AppSessionSpawnInput = AppSpawnAction['spawn'] & {
  extensionId: string;
  extensionName?: string;
  bySession?: string;
  envelope: DeliveryEnvelope;
  prompt: string;
};

async function modelForAppSpawn(input: AppSessionSpawnInput) {
  const requestedHarness = input.harness?.trim() || undefined;
  const requestedModel = input.model?.trim() || undefined;
  const memory = await newSessionMemory();
  const provider = requestedHarness ? assertOfferedHarness(requestedHarness) : await newSessionEngine(memory);
  const transport: SessionRuntime = input.transport
    ?? (sessionpageLegFor(getPlugin(provider).capabilities.sessionBundle.sessionpage, sessionpageLegOfView(memory.sessionView)) === 'acp' ? 'acp' : 'pty');
  await assertSpawnableSurface(provider, transport);
  const last = !requestedHarness && memory.lastStarted?.provider === provider ? memory.lastStarted : null;
  const selection = await spawnModelSelection(provider, transport, requestedModel, last);
  return {
    provider, transport,
    model: selection.kind === 'gugu' ? undefined : selection.model,
    platformModel: selection.kind === 'gugu' ? { modelId: selection.modelId } : requestedHarness || requestedModel || last ? null : undefined,
  };
}

export function spawnSessionForApp(input: AppSessionSpawnInput & { device?: undefined }): Promise<SessionRow>;
export function spawnSessionForApp(input: AppSessionSpawnInput): Promise<SessionRow | { agentId: string }>;
export async function spawnSessionForApp(input: AppSessionSpawnInput): Promise<SessionRow | { agentId: string }> {
  if (input.device !== undefined) {
    const deviceId = appDeviceId(input.device);
    const { otherMachines } = await import('../session-family');
    if (!(await otherMachines().isThisDevice(deviceId))) {
      if (!input.extensionName) throw new Error('App spawn needs the installed App name');
      const { title, harness, model, transport, project, chat } = input;
      return await otherMachines().appSpawn({ extensionId: input.extensionId, extensionName: input.extensionName }, deviceId, {
        action: 'spawn', prompt: input.prompt, spawn: { title, harness, model, transport, project, chat },
      });
    }
  }
  const ledger = spawnLedger('App spawn', { extensionId: input.extensionId });
  const prompt = input.prompt.trim();
  if (!prompt) throw new Error('prompt is required');
  const project = input.project?.trim();
  const placement = project ? (/[/\\~]/.test(project) ? { project_path: project } : { project_id: project }) : {};
  const { projectId, workspaceId } = await projectRootPlacement(placement, project ? `project ${project}` : "this machine's home project");
  const model = await modelForAppSpawn(input);
  return createChildSession({
    ledger, projectId, workspaceId, ...model, prompt, title: input.title, envelope: input.envelope,
    ...(input.chat ? { birthGroup: { chatId: input.chat, asTask: false } } : {}),
    awaitStart: true,
    bindIdentityFirst: true,
    relations: {
      ...(input.bySession ? (await spawnedBy({ localSessionId: input.bySession })).relations : { parentSessionId: null }),
      spawnedByExtensionId: input.extensionId,
    },
  });
}

async function placementForRemoteSpawn(caller: RemoteSessionCaller, action: SpawnAction) {
  const named = await namedPlacement(action);
  // Match the caller's group here before falling back to the task workspace.
  let matchedProjectId: string | undefined;
  if (!named && caller.groupChatId) [matchedProjectId] = await machineLocalProjectsOf(caller.groupChatId);
  const placement = named ?? (matchedProjectId ? { project_id: matchedProjectId } : {});
  const root = await projectRootPlacement(placement,
    named ? `project ${action.project_path ?? action.project_id} on this machine` : 'default project on this machine');
  if (named) return { ...root, projectNote: undefined };
  const project = await getProjectById(root.projectId);
  if (!project) throw new Error(`Project not found: ${root.projectId}`);
  // The receipt explains whether the destination matched the caller's group or used the task workspace.
  const projectNote = matchedProjectId
    ? `Project "${project.name}" (root workspace, matched the caller's project group).`
    : caller.groupChatId
      ? `Task workspace "${project.name}": this device has no local project associated with the caller's project group. Use project_add_device to associate a folder first.`
      : `Task workspace "${project.name}" (no caller project group supplied).`;
  return { ...root, projectNote };
}

function harnessForRemoteSpawn(caller: RemoteSessionCaller, action: SpawnAction) {
  const explicitHarness = action.harness?.trim();
  const configuredHarness = explicitHarness ? undefined : caller.childHarness?.trim() || undefined;
  const requestedHarness = explicitHarness || configuredHarness;
  const harnessId = requestedHarness ?? caller.harness?.trim();
  if (!harnessId) {
    throw new Error('the calling session has no harness to inherit; pass harness from session_list_harnesses with device');
  }
  // Every harness from another machine must be offered on this one.
  try {
    return { provider: assertOfferedHarness(harnessId), requestedHarness };
  } catch {
    const source = configuredHarness
      ? " (the calling agent's default for sub-agents)"
      : requestedHarness ? '' : ' (inherited from the calling session)';
    throw new Error(`harness '${harnessId}'${source} is not offered on this machine; pick one from session_list_harnesses with the same device`);
  }
}

async function modelForRemoteSpawn(caller: RemoteSessionCaller, action: SpawnAction, transport: SessionRuntime) {
  const { provider, requestedHarness } = harnessForRemoteSpawn(caller, action);
  await assertSpawnableSurface(provider, transport);
  const requestedModel = action.model?.trim() || undefined;
  const inheritModel = !requestedHarness && !requestedModel;
  const modelToResolve = requestedModel ?? (inheritModel ? caller.platformModel ?? undefined : undefined);
  // Verify inherited platform models against this machine’s catalog. A silent BYOK fallback
  // would change who pays while the caller still sees the platform model.
  const carried = requestedHarness && !requestedModel ? await carriedPlatformModel(caller.platformModel, provider, transport) : null;
  const selection = carried ?? (await resolveSpawnModelSelection(provider, transport, modelToResolve));
  return {
    provider,
    model: selection.kind === 'gugu' ? undefined : selection.model ?? (inheritModel ? caller.model ?? undefined : undefined),
    platformModel: selection.kind === 'gugu' ? { modelId: selection.modelId } : inheritModel && !caller.model ? undefined : null,
  };
}

export async function spawnForRemoteCaller(
  caller: RemoteSessionCaller, action: SpawnAction, signal?: AbortSignal,
): Promise<SessionSnapshot> {
  const ledger = spawnLedger('remote session spawn action', { callerSessionId: caller.sessionId, callerDeviceId: caller.deviceId });
  const prompt = action.prompt.trim();
  if (!prompt) throw new Error('prompt is required');
  const { projectId, workspaceId, projectNote } = await placementForRemoteSpawn(caller, action);
  signal?.throwIfAborted();
  const transport = action.transport ?? caller.transport;
  const model = await modelForRemoteSpawn(caller, action, transport);
  signal?.throwIfAborted();

  const { relations, not_reached } = await spawnedBy({
    deviceId: caller.deviceId, sessionId: caller.sessionId,
    ...(caller.agentUserId ? { agentUserId: caller.agentUserId } : {}),
    ...(caller.name ? { name: caller.name } : {}),
  }, action.parent_session_id);
  const row = await createChildSession({
    ledger, projectId, workspaceId, transport, prompt,
    title: action.title, thinking: action.thinking, sourceLink: action.source_link,
    envelope: envelopeOf(remoteEnvelopeSender(caller)),
    ...(action.chat_id ? { birthGroup: { chatId: action.chat_id, asTask: true } } : {}),
    ...model, relations, signal,
  });
  return {
    ...snapshot(row, {}, await sessionModel(row), await machineOutwardProjectIds()),
    ...(projectNote ? { project_note: projectNote } : {}),
    ...(not_reached.length ? { not_reached } : {}),
    message_route: { tool: 'session_message', to: [encodeTypedId('session', row.id)] },
  };
}
