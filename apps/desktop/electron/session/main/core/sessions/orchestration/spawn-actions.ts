import { isAbsolute, relative, resolve, sep } from 'node:path';
import { NOT_IN_ANY_CHAT, type RemoteSessionCaller, type AppSpawnAction } from '@gugu/session-core/session-record/contract';
import { spawnTreeHome } from '@gugu/session-core/session-record/spawn-tree-home';
import { appDeviceId } from '@shared/extensions/machine-call';
import { sessionpageLegFor } from '@shared/core/sessions/provider-selection';
import { createStageLedger } from '@main/lib/stage-ledger';
import { sessionpageLegOfView, type SessionRuntime } from '@shared/core/sessions/sessions';
import { encodeTypedId } from '@gugu/core/shared/typedId.mjs';
import { platformOptionId } from '@shared/platform-model-id';
import { getPlugin } from '../../agents/plugin-registry';
import { resolveWorkspace } from '@main/core/projects/utils';
import { assertTerminalModeAllowed } from '@main/core/settings/terminal-visibility';
import { otherMachines, resolveSpawnParent } from '../session-family';
import { sessionPlatformModel } from '../platform-model-selection';
import { mapSessionRowToSession, recordedSessionModelOption } from '../utils';
import type { DeliveryEnvelope, SessionAction, SessionCallerContext, SessionMessageRoute, SessionRow, SessionSnapshot } from './types';
import { sessionModel, snapshot, transportOf } from './rows';
import { envelopeOf, localEnvelopeSender, remoteEnvelopeSender } from './envelope';
import { assertOfferedHarness, assertSpawnableSurface, callerChildHarnessDefault } from './harness-gates';
import { carriedPlatformModel, newSessionEngine, newSessionMemory, resolveSpawnModelSelection, spawnModelSelection } from './model-choice';
import { SPAWN_ACTION_BUDGET_MS, createChildSession, directoryPlacement, spawnedBy } from './child-session';
import { SANDBOX_SAME_FOLDER, sessionSandbox } from '../../../../../foundation/session-sandbox';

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
    // Keep the caller's model, with the added connection it comes through, unless a harness override chooses its own default.
    model: selection.kind === 'gugu' ? undefined : selection.model ?? (requestedHarness ? undefined : recordedSessionModelOption(callerSession)),
    // The gateway token already pins a platform model. A harness model here could contradict it.
    platformModel: selection.kind === 'gugu' ? { modelId: selection.modelId } : requestedHarness || requestedModel ? null : undefined,
  };
}

/**
 * Where the caller talks to its new child: the chat the child is born in, naming the child by its typed session
 * address — its user id is minted only at its own session start, and spawn must not wait for that (`to_user_ids` resolves
 * the address at send time, #4631).
 * ⚠️ A message in a group naming no one wakes nobody, so the route always names the child.
 */
function spawnMessageRoute(childId: string, chatId: string): SessionMessageRoute {
  return { tool: 'message_send', chat_id: chatId, to_user_ids: [encodeTypedId('session', childId)] };
}

async function spawnPlacement(action: SpawnAction, callerSessionId: string) {
  const parentSessionId = action.parent_session_id === undefined ? callerSessionId : action.parent_session_id;
  const { parent, rootChatId } = await resolveSpawnParent(parentSessionId);
  return { parent, chatId: spawnTreeHome({ parentSessionId, rootChatId, chatId: action.chat_id }) };
}

/** Whether `path` is `folder` or lies under it, however either is spelled. */
const isWithin = (folder: string, path: string) => {
  const below = relative(resolve(folder), resolve(path));
  return below !== '..' && !below.startsWith(`..${sep}`) && !isAbsolute(below);
};

/**
 * A child born in a group works in that group's folders on this machine (owner 12-04): a mount or a folder inside one,
 * never outside them and never the task workspace. A cwd named must be in one; omitted, the caller's own folder when it
 * is, else the group's only folder here. Anything else fails naming the folders, before any agent exists. The caller
 * chose this group, so the errors say how to get into it and never offer a spawn outside every chat.
 */
async function groupFolderOf(chatId: string, cwd: string | undefined, callerFolder?: string): Promise<string> {
  const folders = await otherMachines().groupFolders(chatId);
  const add = `mount one with group_folder_add (group_id ${chatId}, path, device)`;
  if (!folders.length) throw new Error(`group ${chatId} has no folder on this machine for the agent to work in; ${add}`);
  const named = cwd ?? callerFolder;
  if (named !== undefined && folders.some((folder) => isWithin(folder, named))) return named;
  if (cwd === undefined && folders.length === 1) return folders[0]!;
  const listed = folders.map((folder) => JSON.stringify(folder)).join(', ');
  throw new Error(cwd === undefined
    ? `group ${chatId} has ${folders.length} folders on this machine; pass cwd in one of ${listed}`
    : `cwd ${cwd} is not in any of group ${chatId}'s folders on this machine (${listed}); pick one of them or a folder inside, or ${add}`);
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

  const { chatId, parent } = await spawnPlacement(action, context.sessionId);
  // #5665 The child works in the caller's folder when it is one of its group's here, else the cwd named in one of them
  // (groupFolderOf); a folder other than the caller's is its root workspace, the same step as a new session on the session page.
  const callerFolder = (await resolveWorkspace(context.projectId, caller.workspaceId))?.path;
  const cwd = await groupFolderOf(chatId, action.cwd, callerFolder);
  const sharesCallerFolder = cwd === callerFolder;
  // The sandbox opens the folder a session works in, so another one, or a link put in its place, would open that to the child.
  if (!sharesCallerFolder && sessionSandbox(context.sessionId)) throw new Error(SANDBOX_SAME_FOLDER);
  const { projectId, workspaceId } = sharesCallerFolder
    ? { projectId: context.projectId, workspaceId: caller.workspaceId }
    : await directoryPlacement(cwd);
  signal?.throwIfAborted();
  const transport = action.transport ?? transportOf(caller);
  const { provider, selectionKind, model, platformModel } = await modelForLocalSpawn(context, caller, action, transport, signal);
  ledger.mark('model-selection-resolved', { source: selectionKind });
  signal?.throwIfAborted();

  const relations = spawnedBy({ localSessionId: context.sessionId }, parent);
  const row = await createChildSession({
    ledger, projectId, workspaceId, sharesCallerFolder, provider, transport, prompt,
    title: action.title, thinking: action.thinking, sandbox: action.sandbox, sourceLink: action.source_link,
    envelope: envelopeOf(await localEnvelopeSender(caller)),
    birthGroup: { chatId, asTask: true },
    // #4366 A platform session stores no harness model. Inheriting only that column made its child fall back to BYOK.
    // The platform selection lives separately from the harness model and follows the caller.
    model, platformModel, inheritPlatformModelFrom: context.sessionId, relations, signal,
  });
  return {
    ...snapshot(row, {}, await sessionModel(row)),
    message_route: spawnMessageRoute(row.id, chatId),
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
  // An App says where the agent goes, as session_spawn does: a group, or explicitly none (owner 12-04).
  if (!input.chat) throw new Error(`spawn.chat is required: the group the agent joins (getContext().chat.id), or "${NOT_IN_ANY_CHAT}"`);
  if (input.device !== undefined) {
    const deviceId = appDeviceId(input.device);
    if (!(await otherMachines().isThisDevice(deviceId))) {
      if (!input.extensionName) throw new Error('App spawn needs the installed App name');
      const { title, harness, model, transport, cwd, chat } = input;
      // Unnamed, the other computer picks; it asks its own switch either way.
      if (transport) await assertTerminalModeAllowed(transport);
      return await otherMachines().appSpawn({ extensionId: input.extensionId, extensionName: input.extensionName }, deviceId, {
        action: 'spawn', prompt: input.prompt, spawn: { title, harness, model, transport, cwd, chat },
      });
    }
  }
  const ledger = spawnLedger('App spawn', { extensionId: input.extensionId });
  const prompt = input.prompt.trim();
  if (!prompt) throw new Error('prompt is required');
  // Born in a group: in one of its folders here (groupFolderOf). In no group: the folder named, else this machine's home.
  const chat = input.chat === NOT_IN_ANY_CHAT ? undefined : input.chat;
  const cwd = input.cwd?.trim() || undefined;
  const { projectId, workspaceId } = await directoryPlacement(chat ? await groupFolderOf(chat, cwd) : cwd);
  const model = await modelForAppSpawn(input);
  return createChildSession({
    ledger, projectId, workspaceId, ...model, prompt, title: input.title, envelope: input.envelope,
    ...(chat ? { birthGroup: { chatId: chat, asTask: false } } : {}),
    awaitStart: true,
    relations: {
      ...(input.bySession ? spawnedBy({ localSessionId: input.bySession }) : { parentSessionId: null }),
      spawnedByExtensionId: input.extensionId,
    },
  });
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
  const { chatId, parent } = await spawnPlacement(action, caller.sessionId);
  // The working directory: one of the child's group's folders here (groupFolderOf).
  const { projectId, workspaceId } = await directoryPlacement(await groupFolderOf(chatId, action.cwd));
  signal?.throwIfAborted();
  const transport = action.transport ?? caller.transport;
  const model = await modelForRemoteSpawn(caller, action, transport);
  signal?.throwIfAborted();

  const relations = spawnedBy({
    deviceId: caller.deviceId, sessionId: caller.sessionId,
    ...(caller.agentUserId ? { agentUserId: caller.agentUserId } : {}),
    ...(caller.name ? { name: caller.name } : {}),
  }, parent);
  const row = await createChildSession({
    ledger, projectId, workspaceId, transport, prompt,
    title: action.title, thinking: action.thinking, sandbox: action.sandbox, sourceLink: action.source_link,
    envelope: envelopeOf(remoteEnvelopeSender(caller)),
    birthGroup: { chatId, asTask: true },
    ...model, relations, signal,
  });
  return {
    ...snapshot(row, {}, await sessionModel(row)),
    message_route: spawnMessageRoute(row.id, chatId),
  };
}
