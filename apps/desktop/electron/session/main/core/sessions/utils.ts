import { runtimeModelId, customModelRefFromOption, customModelOptionId } from '@gugu/session-core/models/custom-model';
import { knownSessionName } from './session-name';
import type { AgentProviderId } from '@gugu/session-plugins/agents';
import { type SessionRow } from '@main/db/schema';
import { readInterruptedTurn } from '@main/core/agent-status/interrupted-turns';
import { parseAgentStatus, parseAgentStatusDetail } from '@gugu/core/shared/agentStatus';
import { isDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import {
  type Session,
  type SessionRuntime,
  type InitialQueuePrompt,
  type InterruptedBy,
  sessionBornInChatId,
} from '@shared/core/sessions/sessions';

// #6823 Stored startup text without an origin (payloads from before #6823 — 2026-09-30: 246 rows on the Windows Beta
// profile, 173 on mac1, and 「重来」 delivers them again — plus 「重来」's replay) is read with core's one envelope reader.
const storedOrigin = (text: string): InitialQueuePrompt['origin'] => (isDeliveryEnvelope(text) ? 'communication' : 'manual');

function initialQueueFromRow(row: SessionRow): InitialQueuePrompt[] | undefined {
  if (row.providerSessionId !== null) return undefined;
  const config = row.config;
  if (config?.type !== 'acp') return undefined;
  if (config.initialQueue?.length) {
    return config.initialQueue.map((prompt) => ({ ...prompt, origin: prompt.origin ?? storedOrigin(prompt.text) }));
  }
  const legacyPrompt = config.initialPrompt?.trim();
  return legacyPrompt ? [{ text: legacyPrompt, origin: storedOrigin(legacyPrompt) }] : undefined;
}

/**
 * 这条会话的父会话。本机的在 `parent_session_id`;别的机器上的记在 config `parentRemote`(本机外键装不下)。
 * 侧栏、手机、session_get 都读这一处。`spawnedByRemote.nested` 是 2026-10-01 起到它被 `parentRemote` 取代之间
 * 写下的同一个事实(父会话 = 派它的那条),那些行照样读得出来。
 */
export function sessionParentId(row: Pick<SessionRow, 'parentSessionId' | 'config'>): string | null {
  const legacy = row.config?.spawnedByRemote;
  return row.parentSessionId ?? row.config?.parentRemote?.sessionId ?? (legacy?.nested ? legacy.sessionId : null);
}

/** 父会话在哪:本机的一条(按 id),别的机器上的一条,或没有(根会话)。 */
export type SessionParent = { localSessionId: string } | { deviceId: string; sessionId: string } | null;

/**
 * 父会话在行里的存法 —— 建行(spawn)与改(session_set_parent)都经这一处:本机的进外键,
 * 别的机器上的进 config `parentRemote`,两格只有一格有值。
 */
export function storedParent(parent: SessionParent): {
  parentSessionId: string | null;
  parentRemote: { deviceId: string; sessionId: string } | undefined;
} {
  if (parent === null) return { parentSessionId: null, parentRemote: undefined };
  if ('localSessionId' in parent) return { parentSessionId: parent.localSessionId, parentRemote: undefined };
  return { parentSessionId: null, parentRemote: { deviceId: parent.deviceId, sessionId: parent.sessionId } };
}

/**
 * 停 / 归档自己:回执还没到,调用方的进程先没了 —— session_stop 和 agent 操作的 App 页面(owner 10-14)同一道检查。
 * 改自己挂在谁下面没有这个问题。
 */
export function refuseItself(verb: string, targetId: string, callerSessionId: string | null | undefined): void {
  if (targetId === callerSessionId) throw new Error(`a session cannot ${verb} itself — a person does that from the session page`);
}

/**
 * 派它的会话。本机的在 `spawned_by_session_id`;别的机器上的会话派来的记在 config。「连同子会话」按它与
 * 父会话两条边数后代,所以别的机器上的 child 也数得到。
 */
export function sessionSpawnerId(row: Pick<SessionRow, 'spawnedBySessionId' | 'config'>): string | null {
  return row.spawnedBySessionId ?? row.config?.spawnedByRemote?.sessionId ?? null;
}

/** 停着的会话:是不是开机收残记下的「上一轮被宿主的退出打断」。读不出不挡列表。 */
function interruptedBy(sessionId: string): { interruptedBy?: InterruptedBy } {
  try {
    const by = readInterruptedTurn(sessionId);
    return by ? { interruptedBy: by } : {};
  } catch {
    return {};
  }
}

export type { LifecycleSession } from '@shared/core/sessions/sessions';
import type { LifecycleSession } from '@shared/core/sessions/sessions';

/**
 * A session with its one name (session-name.ts), given by the caller: a list passes the name its listing source gave
 * (session-row-readers.ts `listedSessionRows`); a read of one session by id passes `sessionName(row)`, which fails loudly.
 */
export function mapSessionRowToSession(
  row: SessionRow,
  resume: boolean,
  title: string
): Session {
  return { ...mapSessionRowToLifecycle(row, resume), title };
}

export function mapSessionRowToLifecycle(
  row: SessionRow,
  resume: boolean = false
): LifecycleSession {
  const config = row.config;
  const acp = config?.type === 'acp' ? config : undefined;
  const agentStatus = parseAgentStatus(row.agentStatus);
  // Its name when this home has one; none is made up for a row it cannot name (@@@session-outside-home).
  const title = knownSessionName(row);
  return {
    id: row.id,
    ...(title === undefined ? {} : { title }),
    createdAt: row.createdAt,
    projectId: row.projectId,
    ...(row.workspaceId ? { workspaceId: row.workspaceId } : {}),
    ...(row.linkedIssue ? { linkedIssue: row.linkedIssue } : {}),
    ...(row.automationRunId ? { automationRunId: row.automationRunId } : {}),
    providerId: row.provider as AgentProviderId,
    // #5597 Reopen and reload use the persisted permission mode for both transports.
    // @@@5597-permission-mode-survives-the-row The reader must restore the saved four-way mode.
    // The legacy bool hid its omission: a terminal Claude plan had no permission flag and fell back to read-only,
    // while ACP kept the mode only in the new optimistic row and lost it on reopen or reload.
    permissionMode: config?.permissionMode,
    ...(acp?.planMode ? { planMode: true } : {}),
    providerSessionId: row.providerSessionId ?? undefined,
    providerSessionState: config?.providerSessionState,
    pendingRestart: config?.pendingRestart,
    model: runtimeModelId(config?.model),
    customModel: customModelRefFromOption(config?.model) ?? undefined,
    effort: config?.effort,
    fastMode: config?.fastMode,
    contextChoice: config?.contextChoice,
    // ACP only. [] records an explicit choice that still needs a dedicated adapter.
    // PTY has no ACP MCP switches. Preserve an explicit empty list so inheritance can distinguish it from absence.
    mcpDisabledServers: acp?.mcpDisabledServers,
    mcpToggleDecided: acp?.mcpToggleDecided,
    mcpSessionServers: acp?.mcpSessionServers,
    mcpSessionExtensions: acp?.mcpSessionExtensions,
    contextUsage: acp?.contextUsage,
    libraryMcp: config?.libraryMcp,
    mcpSessionLibrary: config?.mcpSessionLibrary,
    initialQueue: initialQueueFromRow(row),
    resume,
    lastInteractedAt: row.lastInteractedAt ?? null,
    agentStatus,
    agentStatusDetail: parseAgentStatusDetail(row.agentStatusDetail, agentStatus),
    agentStatusSeen: row.agentStatusSeen === 1,
    ...(row.agentStatus === 'idle' || row.agentStatus === 'error' ? interruptedBy(row.id) : {}),
    runtime: (row.runtime as SessionRuntime | null) ?? 'pty',
    isPinned: row.isPinned === 1,
    isPinnedToSidebar: row.isPinnedToSidebar === 1,
    archivedAt: row.archivedAt ?? null,
    parentSessionId: sessionParentId(row),
    spawnedBySessionId: sessionSpawnerId(row),
    spawnedByExtensionId: row.spawnedByExtensionId,
    bornInChatId: sessionBornInChatId(config),
    // 谱系两种 runtime 都有(spec session-fork-share「任意会话可 fork」),
    // ❌ 别再只读 pty 那一支:ACP 分叉会因此在侧栏丢掉「fork 自 ×」。
    forkedFrom: config?.forkedFrom,
    forkFromProviderSessionId: acp?.forkFromProviderSessionId,
    forkOnStartProviderSessionId: config?.forkOnStartProviderSessionId,
    // Its one name: a bound task's pending-bind record is empty (session-name.ts).
    agentDisplayName: knownSessionName({ id: row.id, config }),
    // 重来靠的那句话:载荷里还留着的优先(它本来就是要投递的那句),否则用创建时记下的事实。
    // 口径与 restartSession 完全一致 —— 界面据此决定摆「重来」还是「删掉」。
    firstUtterance: config?.initialPrompt?.trim() || config?.firstUtterance?.trim() || undefined,
    startupOrigin: config?.startupOrigin,
    initialMessageId: config?.initialMessageId,
    taskChatId: config?.taskChatId,
  };
}

/** The stored choice, including the connection identity stripped from the runtime model ID. */
export function recordedSessionModelOption(session: Pick<Session, 'model' | 'customModel'>): string | undefined {
  return session.customModel ? customModelOptionId(session.customModel) : session.model;
}
