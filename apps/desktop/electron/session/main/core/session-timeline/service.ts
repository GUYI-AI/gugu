import { buildSessionPermissionOptions, PERMISSION_OPTIONS_UNREADABLE } from '@shared/session-permission-options';
import { nativePublicationFailures, nativePublicationResult } from '../sessions/native-publication-host';
import { runtimeModelId } from '@gugu/session-core/models/custom-model';
import { turnAnnotationSchema, promptAttachmentSchema } from '@gugu/session-core/acp/client';
import { SessionInputAdmissionError, sessionInputAdmission } from '@gugu/core/shared/sessionInputAdmission';
import { priorInputAdmission, sameInput, type InputAdmissionPayload } from './input-admission';
import { resetAsks, respond as respondAsk, respondQuestion as respondAskQuestion, withdrawAll } from '../asks/ask';
import { askSourceSpec } from '../asks/sources';
import { nativeConversationAliases, nativeConversationUnread, nativeOwnerNotificationUnread } from '../sessions/session-conversation-read';
import { ownerNotificationFile } from '../sessions/owner-notifications';
import { indexFoldedRecord } from '../session-index/session-index';
import { nativeConversationListActivity } from '../sessions/session-conversation-live';
import { and, eq, inArray, isNull, notInArray } from 'drizzle-orm';
import { isImplicitSessionHomeProjectId } from '@shared/core/projects/session-home-project';
import type { OpenedOutput, TranscriptTurn } from '@gugu/session-core/acp/client';
import {
  type RecordCursor,
  type SessionTimeline,
  type Settlement,
  type SessionpageProjectSummary,
  type SessionpageSessionRespondRequest,
  type SessionpageSessionRespondResult,
  type SessionpageSessionCancelResult,
  type SessionpageSessionUpdateRequest,
  type SessionpageSessionUpdateResult,
  type SessionpageSessionSummary,
  type SessionpageSessionsListResult,
  type SessionpageSessionOptions,
  type SessionpageSessionOptionsRequest,
  type SessionpageSessionsEvent,
  type SessionpageSessionSetOptionRequest,
  type SessionpageSessionReloadModelRequest,
  type SessionpageOpenedFileReadRequest,
  type SessionpageOpenedFileChunk,
  type TimelineAfterResult,
  type TimelineOlderResult,
  type TimelineSnapshot,
} from '@gugu/session-core/session-record';
import { sessionListDelta } from '@gugu/session-core/session-record/session-list-delta';
import { SessionOptionsError, readSessionOptions, setSessionOption } from './live-options';
import { getPlugin } from '@main/core/agents/plugin-registry';
import { sessionParentId, sessionSpawnerId, mapSessionRowToLifecycle } from '@main/core/sessions/utils';
import { sessionBornInChatId } from '@shared/core/sessions/sessions';
import { sessionName } from '@main/core/sessions/session-name';
import { listedSessionRows } from '@main/core/sessions/session-row-readers';
import { agentIdsBySession, sessionAgents } from '@main/core/sessionpage/sessionpage-session-agent';
import { db } from '@main/db/client';
import { sessions, type SessionRow } from '@main/db/schema';
import { persistedWorkspacePath } from '@main/core/projects/utils';
import { tapMainEvents } from '@main/lib/events';
import { listSessionSchedules } from '@main/core/automations/repo';
import {
  automationChangedChannel,
  automationRunChangedChannel,
} from '@shared/core/automations/automationEvents';
import {
  schedulesBySession,
  sessionScheduleDigest,
  type SessionSchedule,
} from '@shared/core/automations/session-schedule';
import { log } from '@main/lib/logger';
import { makeRoomForInsert } from './conversation-queue';
import {
  legacyAgentStatusWord,
  parseAgentStatus,
  parseAgentStatusDetail,
} from '@gugu/core/shared/agentStatus';
import {
  sessionChangedChannel,
  sessionAgentBoundChannel,
  sessionCreatedChannel,
  type AgentStatusChange,
} from '@shared/core/sessions/sessionEvents';
import { locateSessionRecord } from './locate';
import { OpenedFileError, readOpenedFileChunk } from './opened-file';
import { sessionOpenedFile, sessionOutputs } from '../sessions/session-outputs';
import { readStartFailure } from './start-failures';
import { sessionLife } from '@main/core/sessions/session-life';
import { runtimeFork } from '@main/core/sessions/session-life-forks';
import { notStartedSessionOptions } from './not-started-options';
import { readSessionModelMenu, readSessionPermissionAgentName, type SessionpageSessionOptionsWithMenu } from './session-model-menu';
import {
  acpSessionLive,
  deliverPermissionDecision,
  deliverQuestionAnswer,
  deliverSessionCancel,
  deliverSessionText,
  ensureAcpSessionLive,
  permissionChannelError,
  prepareQuestionAnswer,
  SessionWriteError,
  type PreparedQuestionAnswer,
  type SessionWriteTarget,
} from './write-bridge';
import { foldedIndexSources } from './record-timeline';
import { locateRow, readLocalProjects, readSessionRow, readSessionRows } from './session-rows';
import { summaryRuntime } from '../sessions/session-row-readers';
import { unsubscribeAll } from './subscriptions';
import { stopAllRecordWaits } from './record-arrival';
import { acquire, beginEntriesReset, disposeAllEntries, entries, fail, release, withTimeline, type SessionTimelineResult } from './timeline-entries';

/**
 * 宿主侧会话时间线服务:会话列表与摘要、选项、历史分页、文件与后台任务、整机列表订阅、写侧。
 * 缓存与引用计数在 `timeline-entries.ts`,记录源在 `record-timeline.ts`,实时流在 `live-feed.ts`,
 * 会话行在 `session-rows.ts`,正文订阅在 `subscriptions.ts`;从这里搬走的导出照旧从这里导出。
 */

export { setSessionTimelineFactory } from './record-timeline';
export type { SessionTimelineFactory } from './record-timeline';
export { locateRow, readSessionRow, setConnectionConfigRootResolver } from './session-rows';
export type { ConnectionConfigRootResolver } from './session-rows';
export { subscribe, subscribePreview, unsubscribe, unsubscribeAll } from './subscriptions';
export { sessionHasRecordedTurn } from './recorded-turn';
export type { SessionTimelineFailure, SessionTimelineResult } from './timeline-entries';

function caughtMessage(error: unknown): string {
  return (error as { message?: string } | null | undefined)?.message ?? String(error);
}

/**
 * 会话行上的读数过网:新字段 `status` 带基础态 + 附属态,老字段 `agentStatus` 写老版本手机认得的词
 * (spec agent-status-vocabulary)。与 `mapSessionRowToSession` 读的是同一对列、同一个解析。
 */
function statusFieldsOf(row: SessionRow): Pick<SessionpageSessionSummary, 'agentStatus' | 'status'> {
  const status = parseAgentStatus(row.agentStatus);
  return {
    agentStatus: legacyAgentStatusWord(status),
    status: status === null ? null : { status, detail: parseAgentStatusDetail(row.agentStatusDetail, status) },
  };
}

// ─── 对外动作 ──────────────────────────────────────────────────────────────

/**
 * 没有记录可读的会话,摘要里多带两格:是哪一种(还没开起来 / 这一家没接),以及上次起它失败的原因码。
 * 各端据此在转录末尾说清楚、给「再试一次」—— ❌ 把 `unsupportedReason` 那句开发者原文摊给人看。
 */
function notStartedFacts(row: SessionRow): Pick<SessionpageSessionSummary, 'recordState' | 'startFailure'> {
  if (!locateSessionRecord({ provider: row.provider, providerSessionId: 'probe' }).supported) {
    return { recordState: 'harness-unsupported' };
  }
  let failure: string | null = null;
  try {
    failure = readStartFailure(row.id);
  } catch (error) {
    log.warn('sessionTimeline: 读起会话失败原因失败(不影响列表)', { conversationId: row.id, error: String(error) });
  }
  return { recordState: 'not-started', ...(failure ? { startFailure: failure } : {}) };
}

/** 这台机器的会话列表:手机、别的电脑、App 读的都是这一份(会话页路由表 `sessionTimeline.sessionsList`)。 */
export async function listSessions(): Promise<SessionpageSessionsListResult> {
  return sessionList(await sessionAgents(process.env));
}

/** Resolve the canonical binding even when its task is archived; a missing task is an orphan, not an offline host. */
export async function sessionOfAgent(agentUserId: string): Promise<{ projectId: string; sessionId: string } | null> {
  const wanted = agentUserId.replace(/^user:/, '');
  if (!wanted) throw new Error('Agent identity is required');
  const bound = [...await agentIdsBySession(process.env)].filter(([, id]) => id === `user:${wanted}`);
  if (bound.length > 1) throw new Error('Agent identity is bound to multiple tasks');
  if (!bound.length) return null;
  const [row] = db.select({ projectId: sessions.projectId, sessionId: sessions.id }).from(sessions).where(eq(sessions.id, bound[0][0])).limit(1).all();
  return row ?? null;
}

/**
 * 同一份列表(最近动过的在前),同步、不读名录(行上不带 agent):心跳的离线摘要只要前 `limit` 条,在库里截(#3340)。
 * `schedules: false`:行上不带定时标记 —— 心跳的摘要不报它,❌ 每一拍替它读一遍这批会话的定时与最近一次运行。
 */
export function listSessionStates(limit?: number, { schedules = true }: { schedules?: boolean } = {}): SessionpageSessionsListResult {
  return sessionList(null, limit, schedules);
}

/** 可能在忙的会话(状态既不是空闲也不是出错):换版忙不忙只看这几行,每一拍不随闲着的会话数长(#3340)。 */
export function activeSessionStates(): Array<Pick<SessionpageSessionSummary, 'conversationId' | 'runtime' | 'status'>> {
  return db.select().from(sessions).where(and(isNull(sessions.archivedAt), notInArray(sessions.agentStatus, ['idle', 'error']))).all()
    .map((row) => ({ conversationId: row.id, runtime: summaryRuntime(row.runtime), status: statusFieldsOf(row).status }));
}

function sessionList(agents: ReadonlyMap<string, { agentId: string; chatId: string | null }> | null, limit?: number, withSchedules = true): SessionpageSessionsListResult {
  const visibleProjects = readLocalProjects();
  // Through the one listing source: a row this home cannot name is in no list (@@@session-outside-home).
  const read = readSessionRows(false, inArray(sessions.projectId, visibleProjects.map(project => project.id)), limit);
  const names = new Map(listedSessionRows(read.map(({ session }) => session)).map(({ row, name }) => [row.id, name]));
  const rows = read.flatMap(({ session, project }) => { const name = names.get(session.id); return name === undefined ? [] : [{ session, project, name }]; });
  const projectById = new Map<string, SessionpageProjectSummary>();
  const summaries: SessionpageSessionSummary[] = [];
  // Only the listed rows' schedules: ❌ every automation on the machine (archived sessions' too) per list.
  const ids = rows.map(({ session }) => session.id);
  const schedules = withSchedules ? schedulesBySession(listSessionSchedules(ids)) : new Map<string, SessionSchedule[]>();

  for (const { session, project, name } of rows) {
    projectById.set(project.id, project);
    summaries.push(summaryOf(session, agents, schedules, name));
  }
  // 还没开过会话的项目也要列:手机新建会话只能挑这里列出的项目,刚在电脑上打开的项目 ❌ 因为没会话就看不见
  // (#6985:在手机上给一台刚加的机器开第一条会话)。只列本机项目,与侧栏同一个口径:隐式的任务工作区不算
  // 一个项目(侧栏也不列它),它只在里面有会话时随会话出现。
  for (const project of visibleProjects) {
    if (isImplicitSessionHomeProjectId(project.id)) continue;
    if (!projectById.has(project.id)) projectById.set(project.id, project);
  }

  return { projects: [...projectById.values()], sessions: summaries };
}

/** 一条会话的摘要,与 `listSessions` 同一个投影;建会话时交回发起方,它就不用自己拼一份「不知道」的。 */
export async function sessionSummary(conversationId: string): Promise<SessionpageSessionSummary | null> {
  const [row] = db.select().from(sessions).where(eq(sessions.id, conversationId)).limit(1).all();
  return row ? summaryOf(row, await sessionAgents(process.env), schedulesBySession(listSessionSchedules([row.id])), sessionName(row)) : null;
}

/**
 * `agents`:本机名录里「会话 → agent」(`user:<uuid>`)与主人和它的私聊,一次读完;null = 这一份不报 agent。
 * `schedules`:整台机器给自己排的定时按会话分好(一次读完),行上那枚定时标记从这里来。
 */
function summaryOf(
  session: SessionRow,
  agents: ReadonlyMap<string, { agentId: string; chatId: string | null }> | null,
  schedules: ReadonlyMap<string, SessionSchedule[]>,
  // A list passes the name its listing source gave; the summary of one session by id passes sessionName(row).
  title: string,
): SessionpageSessionSummary {
  const agent = agents?.get(session.id);
  const location = locateRow(session);
  const cwd = session.workspaceId ? persistedWorkspacePath(session.workspaceId) : null;
  return {
    ...(cwd ? { cwd } : {}),
    conversationId: session.id,
    projectId: session.projectId,
    title,
    // `harness` 报的是 provider 自己的 id：三家之外也要看得见是哪一家，
    // 而不是被折叠成一个「不支持」。
    harness: session.provider ?? 'unknown',
    runtime: summaryRuntime(session.runtime),
    ...statusFieldsOf(session),
    lastInteractedAt: session.lastInteractedAt,
    supported: location.supported,
    nativeInputVersion: 2,
    ...(session.runtime === 'acp' ? { nativeInputIdentity: true as const, nativeInputSteering: true as const } : {}),
    nativeLastMessage: nativeConversationListActivity(session.id),
    nativeUnreadKeys: nativeConversationUnread(session.id),
    nativeOwnerNotificationUnreadCount: nativeOwnerNotificationUnread(session.id).length,
    nativeUnreadAliases: nativeConversationAliases(session.id),
    ...(location.supported ? {} : { unsupportedReason: location.reason, ...notStartedFacts(session) }),
    // 这三项库里早就有,先前没往手机端传 —— 手机上于是既没有置顶区、也认不出未读、
    // 更画不出子 agent 的谱系,而桌面侧栏三样都有。口径与 `sessions/utils.ts`
    // 逐字相同,❌ 不在这里另立一套(两套必然漂移)。
    isPinned: session.isPinned === 1,
    isPinnedToSidebar: session.isPinnedToSidebar === 1,
    unseen: session.agentStatusSeen !== 1,
    parentConversationId: sessionParentId(session),
    spawnedByConversationId: sessionSpawnerId(session),
    ...(session.config?.activitySourceLinks ? { activitySourceLinks: session.config.activitySourceLinks } : {}),
    ...(agents ? { agent: agent ? { userId: agent.agentId.slice('user:'.length) } : null } : {}),
    // 这条会话的对话:主人和它的 agent 的私聊 —— 别的机器、手机都从这一行拿到它(任务页里 App 的 `ctx.chat`)。
    ...(agent?.chatId ? { chatId: agent.chatId } : {}),
    spawnedByExtensionId: session.spawnedByExtensionId ?? null,
    bornInChatId: sessionBornInChatId(session.config),
    schedule: sessionScheduleDigest(schedules.get(session.id) ?? []),
  };
}

export function snapshot(input: {
  conversationId: string;
  limit?: number;
  /** One read, kept by nobody (`TimelineEntry.once`). */
  once?: boolean;
}): Promise<SessionTimelineResult<TimelineSnapshot>> {
  return withTimeline(input.conversationId, async (timeline) =>
    ({ ...await timeline.getSnapshot(input.limit === undefined ? undefined : { limit: input.limit }), nativePublicationFailures: nativePublicationFailures(input.conversationId) }),
    { reader: true, ...(input.once ? { once: true } : {}) },
  );
}

export function after(input: {
  conversationId: string;
  cursor: RecordCursor;
  terminalPatch?: boolean;
}): Promise<SessionTimelineResult<TimelineAfterResult>> {
  return withTimeline(input.conversationId, async (timeline) => {
    // Asked for now (a revert just landed, say): the record as written by now, wherever it now is.
    await timeline.catchUp();
    const options = { terminalPatch: input.terminalPatch === true };
    return nativePublicationResult(input.conversationId, await timeline.getAfter(input.cursor, options));
  }, { reader: true });
}

/**
 * 这条聊天腿会话**从没开起来过**:没有 provider 会话 id,运行时里也没有它(正在起的那一刻不算 —— 那时
 * 运行时里有一份 `starting`)。建会话时 agent 没起来的就是这种,不论当时有没有记下原因码
 * (装这版之前建的那些没有)。对它 ❌ 走「唤醒」:唤醒不带第一句话。运行时问不到 = 抛(调用方报错),❌ 猜。
 */
async function neverStarted(row: SessionRow): Promise<boolean> {
  if (row.providerSessionId?.trim() || row.runtime !== 'acp') return false;
  return !(await acpSessionLive(row.id));
}

/** 那台机器上这家的模型目录里的显示名。目录读不到 = 抛,❌ 当空(胶囊上冒出引擎自己的模型 id)。 */
async function modelNames(provider: string | null): Promise<Map<string, string>> {
  if (!provider) return new Map();
  const { listLocalModels } = await import('@main/core/agents/session-discovery');
  const catalog = await listLocalModels(provider, { transport: 'acp' });
  return new Map(catalog.models.map((m) => [m.id, m.name]));
}

/** 会话记录里那一档模型(建会话 / 上次换模型时记下的),没有运行时也报得出来。 */
async function recordedSessionOptions(row: SessionRow) {
  const { sessionPlatformModel } = await import('@main/core/sessions/platform-model-selection');
  const platform = await sessionPlatformModel(row.id);
  return notStartedSessionOptions({
    model: runtimeModelId(row.config?.model),
    platformModelId: platform?.modelId,
    names: await modelNames(row.provider),
  });
}

/** 读这条会话此刻可改的选项。哪一步读不到都报 `options_failed`,❌ 给一份「没在跑」的选项充数。 */
export async function sessionOptions(input: SessionpageSessionOptionsRequest): Promise<SessionTimelineResult<SessionpageSessionOptionsWithMenu>> {
  const row = readSessionRow(input.conversationId);
  if (!row) return fail('session_not_found', '这台机器上没有这条会话');
  try {
    // #980 打开会话不叫醒 agent,手机上也一样(behavior session-page;owner 2026-10-30 取代 09-15「读选项先唤醒」):
    // 手机打开会话就来读这一份,而参数(权限档 / 推理档)住在活运行时里。没在跑就报记录里那一档模型(带模型菜单,换得了),
    // 权限档 / 推理档等它跑起来再报 —— 它们的 id 是各家运行时自己的。改一档是人点的,那一刻再起(`setSessionOptionValue`)。
    // 只读,❌ 为了问一句把它拉起来。
    const offline = await neverStarted(row) || (row.runtime === 'acp' && !(await acpSessionLive(row.id)));
    if (input.includeAdvertisedCommands && !input.includeOwnModelCatalog) {
      // Opening the slash menu is not a model-catalog read, and a recorded session has no live advertisement.
      return { ok: true, value: offline ? { mode: null, model: null, effort: null } : await readSessionOptions(row.id, true) };
    }
    const options = offline ? await recordedSessionOptions(row) : await readSessionOptions(row.id, input.includeAdvertisedCommands);
    return { ok: true, value: await withModelMenu(row, options, input.includeOwnModelCatalog) };
  } catch (error) {
    return optionsFailure(error);
  }
}

/** 改一项。返回**回读**到的那份，❌ 不把入参当结果。 */
export async function setSessionOptionValue(
  input: SessionpageSessionSetOptionRequest
): Promise<SessionTimelineResult<SessionpageSessionOptionsWithMenu>> {
  const row = readSessionRow(input.conversationId);
  if (!row) return fail('session_not_found', '这台机器上没有这条会话');
  // #980 打开时没叫醒它;改一档是人点的,参数又只有活运行时收得下 ⇒ 这一刻按桌面同一条「唤醒」拉起来。
  // 从没开起来的 ❌:唤醒不带第一句话(见 not-started-options),它只报记下的那一档,本来就没有可改的。
  try {
    if (row.runtime === 'acp' && !(await neverStarted(row))) await ensureAcpSessionLive(row.id);
  } catch (error) {
    if (error instanceof SessionWriteError) return fail(error.code, error.message);
    return fail('session_wake_failed', caughtMessage(error));
  }
  try {
    return { ok: true, value: await withModelMenu(row, await setSessionOption(input)) };
  } catch (error) {
    return optionsFailure(error);
  }
}

/**
 * 换到另一条计费路上的模型 —— 桌面会话菜单确认「打断并切换」之后走的同一个宿主入口(`reloadEmdashSession`):
 * 先把模型与计费路写进会话记录,再停、再起、续上历史。回的是重开之后回读到的那份选项。
 */
export async function reloadSessionModel(
  input: SessionpageSessionReloadModelRequest
): Promise<SessionTimelineResult<SessionpageSessionOptionsWithMenu>> {
  const row = readSessionRow(input.conversationId);
  if (!row) return fail('session_not_found', '这台机器上没有这条会话');
  try {
    const { reloadEmdashSession } = await import('@main/core/sessions/session-reload');
    await reloadEmdashSession({
      sessionId: row.id,
      reason: 'model-switch',
      model: input.model,
      modelSource: input.modelSource,
    });
  } catch (error) {
    return fail('reload_failed', caughtMessage(error));
  }
  return sessionOptions({ conversationId: row.id });
}

/**
 * 附上手机排菜单要的事实(见 session-model-menu):模型那一档在场时是模型菜单,权限那一档在场时是这家声明的
 * 档位表(#6693:手机从前自带一张只认 Claude 的表,hermes 的 `default` 实为「编辑」却被写成「照常问我」)。
 */
async function withModelMenu(
  row: SessionRow,
  options: SessionpageSessionOptions,
  includeOwnModelCatalog?: true
): Promise<SessionpageSessionOptionsWithMenu> {
  if (!row.provider) return options;
  const declared = declaredModeMap(row.provider);
  if (declared?.['ai-review']) {
    const platform = await (await import('@main/core/sessions/platform-model-selection')).sessionPlatformModel(row.id);
    const read = platform === undefined ? null : await (await import('./create-session')).createModels({ harness: row.provider, sessionView: 'general',
      model: platform ? 'platform:' + platform.modelId : row.config?.model });
    const reviewPermissionOptions = () => {
      const group = (read?.ok ? read.value.permissionOptions : null) ?? buildSessionPermissionOptions({
        modeMap: declared,
        ...(read && !read.ok ? { review: { allowed: false, reason: PERMISSION_OPTIONS_UNREADABLE } } : {}),
      });
      if (!group) return null;
      const mode = row.config?.permissionMode;
      return { ...group, selected: options.mode?.selected ?? (mode ? declared[mode]?.id ?? null : null) };
    };
    options = { ...options, mode: reviewPermissionOptions() };
  }
  const modeMap = options.mode ? declared : undefined;
  const modelMenu = options.model ? await readSessionModelMenu(row.id, row.provider, includeOwnModelCatalog) : undefined;
  const permissionAgentName = options.mode ? modelMenu?.agentName ?? await readSessionPermissionAgentName(row.provider) : undefined;
  return { ...options, ...(modelMenu ? { modelMenu } : {}), ...(modeMap ? { modeMap } : {}), ...(permissionAgentName ? { permissionAgentName } : {}) };
}

/** 这家声明的权限档表;没声明(或不认识这家)就没有。 */
function declaredModeMap(provider: string) {
  try {
    const autoApprove = getPlugin(provider).capabilities.autoApprove;
    return autoApprove?.kind === 'supported' ? autoApprove.modes : undefined;
  } catch {
    return undefined;
  }
}

function optionsFailure(error: unknown): SessionTimelineResult<never> {
  if (error instanceof SessionOptionsError) return fail(error.code, error.message);
  return fail('options_failed', caughtMessage(error));
}

/** 往前翻更早的轮（懒加载）。 */
export function older({ conversationId, beforeTurnId, limit, until }: {
  conversationId: string;
  beforeTurnId?: string;
  limit?: number;
  until?: string;
}): Promise<SessionTimelineResult<TimelineOlderResult>> {
  if (!beforeTurnId) return Promise.resolve(fail('invalid_cursor', '历史分页游标无效'));
  return withTimeline(conversationId, (timeline) =>
    timeline.getOlder({ beforeTurnId, ...(limit === undefined ? {} : { limit }), ...(until === undefined ? {} : { until }) })
  );
}

/** One page of a session's conversation, oldest turn first. */
export type RecordHistoryPage = { turns: TimelineSnapshot['turns']; hasOlder: boolean };

/**
 * An App's `readAgentHistory` (#7126): one page of what a session said, as its own record has it — the record the
 * session page and the phone read, so an agent in a terminal, or one not open now, is read like an open panel. Its
 * newest `limit` turns, or the `limit` before the turn numbered `beforeSeq` (the cursor a page gave).
 * `no-record`: no record of its own here (its harness's is not one gugu decodes, or it never started) — the stand-in
 * says nothing the session said. `no-such-turn`: `beforeSeq` is no turn of it.
 */
export async function recordHistoryPage(input: {
  conversationId: string;
  limit: number;
  beforeSeq?: number;
}): Promise<SessionTimelineResult<RecordHistoryPage | 'no-record' | 'no-such-turn'>> {
  const acquired = await acquire(input.conversationId);
  if (!acquired.ok) return acquired;
  try {
    if (acquired.value.standIn) return { ok: true, value: 'no-record' };
    const timeline = acquired.value.timeline;
    // Read the moment a turn ended (radar's 「做完了」): the record as written by now, not as far as the tail got.
    await timeline.catchUp();
    const before = input.beforeSeq === undefined ? undefined : await findTurn(timeline, (turn) => turn.seq === input.beforeSeq);
    if (input.beforeSeq !== undefined && !before) return { ok: true, value: 'no-such-turn' };
    const { turns, hasOlder } = before
      ? await timeline.getOlder({ beforeTurnId: before.id, limit: input.limit })
      : await timeline.getSnapshot({ limit: input.limit });
    const page = { turns, hasOlder };
    // The next page is asked for by the seq this one starts at: the messages waiting before that turn come with it.
    while (page.hasOlder) {
      const prior = await timeline.getOlder({ beforeTurnId: page.turns[0]!.id, limit: 1 });
      if (prior.turns[0]?.seq !== page.turns[0]!.seq) break;
      page.turns = [...prior.turns, ...page.turns];
      page.hasOlder = prior.hasOlder;
    }
    return { ok: true, value: page };
  } catch (error) {
    return fail('timeline_failed', caughtMessage(error));
  } finally {
    release(acquired.value);
  }
}

/**
 * When the turn opened by the person's message `anchor` started: a revert to it removes that turn and every one after.
 * Null when the session's history has no such message (nothing of ours to cut).
 */
export async function revertPointStartedAt(conversationId: string, anchor: string): Promise<number | null> {
  const acquired = await acquire(conversationId);
  if (!acquired.ok) throw new Error(acquired.error.message);
  try {
    const timeline = acquired.value.timeline;
    await timeline.catchUp();
    const turn = await findTurn(timeline, (one) => one.items.some((item) => item.kind === 'message' && item.role === 'user' && item.revertAnchor === anchor));
    return turn?.startedAt ?? null;
  } finally {
    release(acquired.value);
  }
}

/**
 * Every turn of the session's timeline as written by now, oldest first, a page at a time (@@@no-resident-turns): only the
 * page being read is held. `visit` returns false to stop. With `record`: 'no-record' when there is no record to read
 * (a stand-in, a harness without a reader); without it a stand-in's turns are read too. With `slim`: the stored turns
 * as `slimTurn` leaves them (messages whole, other items by their ids), slimmed in the fold process.
 */
export async function readTurnPages(conversationId: string, visit: (turns: readonly TranscriptTurn[]) => boolean | void,
  options: { record?: boolean; slim?: boolean } = {}): Promise<'no-record' | undefined> {
  const acquired = await acquire(conversationId);
  if (!acquired.ok) throw new Error(acquired.error.message);
  try {
    if (options.record && acquired.value.standIn) return 'no-record';
    const timeline = acquired.value.timeline;
    await timeline.catchUp();
    for await (const turns of timeline.pages({ slim: options.slim === true })) if (visit(turns) === false) break;
    return undefined;
  } finally {
    release(acquired.value);
  }
}

/** The first turn of the session's timeline that `test` picks, the newest ones (a snapshot's) read first. */
async function findTurn(timeline: SessionTimeline, test: (turn: TranscriptTurn) => boolean): Promise<TranscriptTurn | undefined> {
  const newest = (await timeline.getSnapshot()).turns.find(test);
  if (newest) return newest;
  // Its person's message is what is looked for: the slim turns have it whole.
  for await (const turns of timeline.pages({ slim: true })) {
    const found = turns.find(test);
    if (found) return found;
  }
  return undefined;
}

/** `refold`: fold it even when the index is current (its checkpoint is outdated: `checkpointOutdated`). */
export async function backfillSessionIndex(conversationId: string, respectRetry = true, refold = false) {
  const row = readSessionRow(conversationId);
  if (!row || entries.has(conversationId)) return 'unchanged';
  const location = locateRow(row, true);
  const result = await indexFoldedRecord(conversationId, foldedIndexSources(row, location), { backfill: true, respectRetry, ...(refold ? { force: true } : {}) });
  if (result === 'missing' && location.supported) {
    log.warn('sessionIndex: record not found', { sessionId: conversationId, harness: location.locator.harness, roots: location.locator.roots });
  }
  return result;
}

/**
 * 手机点开一张附件卡(#7193):读这条会话打开给人看的那份文件的一段(`opened-file.ts`)。只读它真的打开过的 ——
 * 依据是宿主记下的那一份(`session-outputs.ts`),与桌面「输出」同一个源,不分 harness。
 */
export async function readOpenedFile(
  input: SessionpageOpenedFileReadRequest
): Promise<SessionTimelineResult<SessionpageOpenedFileChunk>> {
  try {
    if (!(await sessionOpenedFile(input.conversationId, input.path)) && !(await ownerNotificationFile(input.conversationId, input.path))) {
      return fail('not_opened', `这条会话没有打开过 ${input.path}`);
    }
    return { ok: true, value: await readOpenedFileChunk(input.path, input.offset, input.length) };
  } catch (error) {
    if (error instanceof OpenedFileError) return fail(error.code, error.message);
    return fail('read_failed', caughtMessage(error));
  }
}

/** Look up the requested image in this session before touching its record. */
export async function readToolImage({ conversationId, itemId, index }: { conversationId: string; itemId: string; index: number }) {
  // The visible tile already came from a loaded timeline. Reading it must not restart the record source.
  return withTimeline(conversationId, timeline => timeline.readToolImage?.(itemId, index) ?? null, { cachedOnly: true });
}

/** 这条会话给人打开过的文件与网页,最近的在前(桌面「输出」、手机读的都是这一份)。 */
export async function outputs(input: { conversationId: string }): Promise<SessionTimelineResult<OpenedOutput[]>> {
  return { ok: true, value: await sessionOutputs(input.conversationId) };
}

/**
 * 这条会话的运行时说「本进程里还在跑」的后台命令(#6582 那道筛子,手机看会话末尾那一句用;桌面读的是自己 store 里同一格)。
 * 会话不在运行时里 ⇒ `[]`(没有活着的进程,就没有在跑的命令);运行时没报这一格(旧运行时)⇒ `null` = 不筛。
 */
export async function backgroundTasks(input: {
  conversationId: string;
}): Promise<SessionTimelineResult<{ runningCommandTaskIds: string[] | null }>> {
  const row = readSessionRow(input.conversationId);
  if (!row) return fail('session_not_found', `这台机器上没有会话 ${input.conversationId}`);
  try {
    // 用时再 import:它们拖着运行时进程那一串(app scope),只读时间线的路不该替它交税。
    const { readAcpSessionState } = await import('@main/core/acp/session-summary-reader');
    const state = await readAcpSessionState(row.id);
    return { ok: true, value: { runningCommandTaskIds: state ? (state.backgroundCommandTaskIds ? [...state.backgroundCommandTaskIds] : null) : [] } };
  } catch (error) {
    return fail('read_failed', caughtMessage(error));
  }
}

/**
 * 停一个后台任务:命令报供应商的 asyncTaskId,子智能体报派它的 tool_use id —— 与桌面那一行的停止键同一个调用
 * (`stopBackgroundTask`)。受理即返回,停没停下来看时间线。
 */
export async function stopBackgroundTask(input: {
  conversationId: string;
  stopId: string;
}): Promise<SessionTimelineResult<{ stopped: true }>> {
  const row = readSessionRow(input.conversationId);
  if (!row) return fail('session_not_found', `这台机器上没有会话 ${input.conversationId}`);
  try {
    const { getAcpRuntimeClient } = await import('@main/core/acp/runtime-process/host');
    const client = await getAcpRuntimeClient();
    const result = await client.stopBackgroundTask({ sessionId: row.id, taskId: input.stopId });
    if (!result.success) return fail('stop_failed', String((result.error as { message?: string })?.message ?? result.error));
    return { ok: true, value: { stopped: true } };
  } catch (error) {
    return fail('stop_failed', caughtMessage(error));
  }
}

// ─── 整台机器的会话列表订阅 ──────────────────────────────────────────────────

/**
 * 「哪条会话此刻卡在人这儿」的事实源:状态写入者写下之后的那份输出(spec agent-status-writer)。
 *
 * 由宿主在开机时注入 `onAgentStatus` —— ❌ 这里不 import embedded-boot：那个模块 import 的正是本模块
 * （经 device-rpc），直接引会成环。也 ❌ 不自造第二份「事件 → 状态」的推导：仓里已经因为同形拷贝各改各的
 * 踩过一次（#3961，presence 读的一直是没改的那份）。已读也经写入者播出,所以手机列表的未读跟着变。
 */
type SessionStatusFeed = (cb: (change: AgentStatusChange) => void) => () => void;

let sessionStatusFeed: SessionStatusFeed | null = null;

export function setSessionStatusFeed(feed: SessionStatusFeed | null): void {
  sessionStatusFeed = feed;
}

/** 状态可能连着跳好几下（working → needs_user）；合并到一帧再推，❌ 一次变化推一份列表。 */
const SESSIONS_PUSH_DEBOUNCE_MS = 200;

/** 列表上看得见、又不经状态写入者的变化:会话增删、这几格元信息,以及会话给自己排的定时。 */
const LISTED_FIELDS = ['title', 'isPinned', 'isPinnedToSidebar', 'archivedAt', 'parentSessionId', 'nativeUnreadKeys', 'nativeLastMessage'];
function changesSessionList(channel: string, data: unknown): boolean {
  if (channel === sessionCreatedChannel.name) {
    return true;
  }
  // 行上那枚定时标记:排上、取消、到点、没送到都经这两条(automations-service)。
  if (channel === automationChangedChannel.name || channel === automationRunChangedChannel.name) return true;
  // 行上的 `agent` 读的是名录,不是会话表:名录记上绑定时只有这一声(gugu-dev#2322)。
  if (channel === sessionAgentBoundChannel.name) return true;
  if (channel !== sessionChangedChannel.name) return false;
  const changes = (data as { changes?: Record<string, unknown> } | null)?.changes ?? {};
  return LISTED_FIELDS.some((field) => field in changes);
}

/**
 * One subscriber. `ready`: its base is out (pushes skip it until then). `needsFull`: what it holds is not the watch's
 * last list — its base was computed across a change, or a send to it failed (a send can fail after reaching it) — so
 * its next push is a full list. Every other ready subscriber holds exactly the watch's last list.
 */
type SessionsSubscriber = { emit: (event: SessionpageSessionsEvent) => void; ready: boolean; needsFull: boolean };
const sessionsSubscriptions = new Map<string, SessionsSubscriber>();

/**
 * @@@one-list-per-change - Every subscriber shares one change listener, one debounce, one `listSessions()` and one delta
 * per change. ❌ A listener, a full list and a delta per subscriber: N viewers (every window and phone of the owner)
 * made every status change cost N synchronous list builds back to back on the host main thread.
 * The watch lives while anyone subscribes; its pushes run one at a time (a later list must not overtake an earlier
 * one), and changes during a push fold into one more push after it. A new watch never waits on an old watch's push.
 * `last` is the list ready subscribers hold; `lastAt` is the change count when it was read.
 */
type SessionsWatch = {
  stop: () => void;
  timer: ReturnType<typeof setTimeout> | null;
  pushing: boolean;
  dirty: boolean;
  last: SessionpageSessionsListResult | null;
  lastAt: number;
};
let sessionsWatch: SessionsWatch | null = null;
/** Changes seen so far: a list read with no change in between is the same list. */
let sessionsChanges = 0;

async function pushSessionsOnce(watch: SessionsWatch): Promise<void> {
  const waiting = [...sessionsSubscriptions.values()].filter((subscriber) => subscriber.ready).length;
  if (!waiting) return;
  const startedAt = performance.now();
  const at = sessionsChanges;
  let next: SessionpageSessionsListResult;
  try {
    next = await listSessions();
  } catch (error) {
    // 列不出来(名录读坏了)响亮记下,这一份不推;下一次变化再列。❌ 推一份缺行的冒充整份。
    log.error('sessionTimeline: 会话列表推送列不出来', { subscribers: waiting, error: String(error) });
    return;
  }
  if (sessionsWatch !== watch) return;
  // The recipients are the subscribers ready now, as the watch moves to the new list: one that became ready during the
  // read holds the list being replaced (or needs a full one), and must not be left behind on it.
  const ready = [...sessionsSubscriptions].filter(([, subscriber]) => subscriber.ready);
  const delta = watch.last ? sessionListDelta(watch.last, next) : null;
  watch.last = next;
  watch.lastAt = at;
  log.debug('sessionTimeline: session list pushed', { subscribers: ready.length, listMs: Math.round(performance.now() - startedAt) });
  for (const [subscriptionId, subscriber] of ready) {
    if (sessionsSubscriptions.get(subscriptionId) !== subscriber) continue;
    // One subscriber's failed send costs only that subscriber: its next push is a full list, even when nothing changed
    // (a delta that reached it before the send failed would otherwise leave it on a list the host never sent again).
    // ❌ The others miss the push, or the pushes stop for everyone.
    try {
      if (subscriber.needsFull) subscriber.emit({ subscriptionId, full: next });
      else if (delta) subscriber.emit({ subscriptionId, ...delta });
      subscriber.needsFull = false;
    } catch (error) {
      subscriber.needsFull = true;
      log.error('sessionTimeline: 会话列表推送没送到', { subscriptionId, error: String(error) });
    }
  }
}

async function pushSessions(watch: SessionsWatch): Promise<void> {
  watch.timer = null;
  if (watch.pushing) {
    watch.dirty = true;
    return;
  }
  watch.pushing = true;
  try {
    do {
      watch.dirty = false;
      await pushSessionsOnce(watch);
    } while (watch.dirty && sessionsWatch === watch);
  } catch (error) {
    log.error('sessionTimeline: 会话列表推送出错', { error: String(error) });
  } finally {
    watch.pushing = false;
  }
}

function scheduleSessionsPush(): void {
  const watch = sessionsWatch;
  if (!watch || watch.timer) return;
  watch.timer = setTimeout(() => void pushSessions(watch), SESSIONS_PUSH_DEBOUNCE_MS);
  watch.timer.unref();
}

function sessionsChanged(): void {
  sessionsChanges += 1;
  scheduleSessionsPush();
}

function watchSessions(feed: SessionStatusFeed): void {
  if (sessionsWatch) return;
  const stops = [
    feed(sessionsChanged),
    tapMainEvents((channel, data) => { if (changesSessionList(channel, data)) sessionsChanged(); }),
  ];
  sessionsWatch = { stop: () => { for (const off of stops) off(); }, timer: null, pushing: false, dirty: false, last: null, lastAt: 0 };
}

function unwatchSessionsWhenIdle(): void {
  const watch = sessionsWatch;
  if (sessionsSubscriptions.size || !watch) return;
  sessionsWatch = null;
  watch.stop();
  if (watch.timer) clearTimeout(watch.timer);
  watch.timer = null;
}

/**
 * 整台机器的会话列表订阅。订上那一刻的整份是订阅的一部分:先算出它,算不出来就把错误照常交回(客户端的退避接住),
 * ❌ 回一个「订上了」再永远不推。算出来了就拿它当底推出去,之后只推变了的行(sessionListDelta)。
 */
export async function subscribeSessions(
  subscriptionId: string,
  emit: (event: SessionpageSessionsEvent) => void
): Promise<SessionTimelineResult<{ subscriptionId: string }>> {
  unsubscribeSessions(subscriptionId);
  if (!sessionStatusFeed) {
    // fail loud：没有事实源就说没有，❌ 不返回一个永远不推的订阅冒充成功 ——
    // 那样手机会一直等一个不会来的提醒，而屏幕上看不出任何异常。
    return fail('status_feed_missing', '宿主没有接入会话状态事实源');
  }
  // 先登记、挂上变化来源再算底:算的那一会儿里退订了,拆的就是这一条(❌ 给死掉的线留一条孤儿)。
  const mine: SessionsSubscriber = { emit, ready: false, needsFull: false };
  sessionsSubscriptions.set(subscriptionId, mine);
  watchSessions(sessionStatusFeed);
  const changesBefore = sessionsChanges;

  let base: SessionpageSessionsListResult;
  try {
    base = await listSessions();
  } catch (error) {
    if (sessionsSubscriptions.get(subscriptionId) === mine) unsubscribeSessions(subscriptionId);
    return fail('sessions_list_failed', `会话列表列不出来: ${error instanceof Error ? error.message : String(error)}`);
  }
  const watch = sessionsWatch;
  if (sessionsSubscriptions.get(subscriptionId) !== mine || !watch) return fail('unsubscribed', '订阅在建好之前就被退掉了');
  emit({ subscriptionId, full: base });
  mine.ready = true;
  // The first base becomes the watch's last list. A later base is that list when no change came between the two;
  // otherwise the next push sends this subscriber a full list. A change during the base asks for one more push.
  const unchanged = sessionsChanges === changesBefore;
  if (!watch.last) {
    watch.last = base;
    watch.lastAt = changesBefore;
  } else if (!unchanged || watch.lastAt !== changesBefore) mine.needsFull = true;
  if (!unchanged || mine.needsFull) scheduleSessionsPush();
  return { ok: true, value: { subscriptionId } };
}

export function unsubscribeSessions(subscriptionId: string): void {
  if (!sessionsSubscriptions.delete(subscriptionId)) return;
  unwatchSessionsWhenIdle();
}

export function unsubscribeAllSessions(): void {
  sessionsSubscriptions.clear();
  unwatchSessionsWhenIdle();
}

type InputAdmissionResult = SessionTimelineResult<{ accepted: 'started' | 'queued'; clientMessageId?: string; admission: 'accepted' }>;
const admittingInputs = new Map<string, { input: InputAdmissionPayload; result: Promise<InputAdmissionResult> }>();

export async function send(input: InputAdmissionPayload, admissionFence?: () => void): Promise<InputAdmissionResult> {
  admissionFence?.();
  const { conversationId, clientMessageId } = input;
  if (!clientMessageId) return sendOnce(input, admissionFence);
  const key = JSON.stringify([conversationId, clientMessageId]);
  const pending = admittingInputs.get(key);
  if (pending) return sameInput(input, pending.input) ? pending.result : {
    ok: false, error: { code: 'invalid_request', message: '原消息尚在确认，不能更换内容', admission: 'uncertain' },
  };
  const result = sendOnce(input, admissionFence);
  admittingInputs.set(key, { input, result });
  try { return await result; }
  finally { admittingInputs.delete(key); }
}

type InputRequestError = { code: string; message: string };

function invalidSendInput({ clientMessageId, text, attachments, annotations, steerIfBusy }: InputAdmissionPayload): InputRequestError | undefined {
  if (steerIfBusy !== undefined && steerIfBusy !== true) return { code: 'invalid_request', message: '插话意图无效' };
  if (attachments !== undefined && !promptAttachmentSchema.array().safeParse(attachments).success) {
    return { code: 'invalid_request', message: '附件引用无效' };
  }
  if (annotations !== undefined && !turnAnnotationSchema.array().safeParse(annotations).success) return { code: 'invalid_request', message: '评论无效' };
  if (clientMessageId !== undefined && (!clientMessageId.trim() || clientMessageId.length > 256)) {
    return { code: 'invalid_request', message: '消息标识无效' };
  }
  if (!text.trim() && !attachments?.length && !annotations?.length) {
    return { code: 'empty_text', message: '消息是空的' };
  }
}

function checkSendAdmission(input: InputAdmissionPayload, rejection: InputRequestError): InputAdmissionResult;
function checkSendAdmission(input: InputAdmissionPayload): InputAdmissionResult | undefined;
function checkSendAdmission(input: InputAdmissionPayload, rejection?: InputRequestError): InputAdmissionResult | undefined {
  try {
    const prior = priorInputAdmission(input);
    if (prior === 'accepted') return { ok: true, value: { accepted: 'queued', admission: 'accepted', clientMessageId: input.clientMessageId } };
    if (rejection) return { ok: false, error: { ...rejection, admission: prior ?? 'rejected' } };
    if (prior === 'uncertain') return { ok: false, error: { code: 'input_conflict', message: '原消息的接管记录尚无法确认', admission: 'uncertain' } };
  } catch (error) {
    return { ok: false, error: { code: 'send_failed', message: caughtMessage(error), admission: 'uncertain' } };
  }
}

async function sendToRuntimeFork(
  { conversationId, text, clientMessageId, attachments, annotations, pictureSizes, steerIfBusy }: InputAdmissionPayload,
  admissionFence?: () => void,
): Promise<InputAdmissionResult> {
  try {
    admissionFence?.();
    const messageId = clientMessageId ?? crypto.randomUUID();
    sessionLife().enqueue({ sessionId: conversationId, messageId, text: text.trim(), kind: 'ordinary',
      delivery: { queue: true, origin: 'manual', ...(steerIfBusy ? { steerIfBusy } : {}), ...(attachments?.length ? { attachments } : {}),
        ...(annotations?.length ? { annotations } : {}), ...(pictureSizes ? { pictureSizes } : {}) } });
    if (steerIfBusy) await makeRoomForInsert(conversationId, messageId).catch((error: unknown) => log.error('session-timeline: interrupt for an insert failed', { sessionId: conversationId, error: caughtMessage(error) }));
    return { ok: true, value: { accepted: 'queued', admission: 'accepted', ...(clientMessageId ? { clientMessageId } : {}) } };
  } catch (error) {
    return { ok: false, error: { code: error instanceof SessionInputAdmissionError ? error.code ?? 'send_failed' : 'send_failed',
      message: caughtMessage(error), admission: sessionInputAdmission(error) } };
  }
}

function sendDeliveryErrorCode(error: unknown): string {
  return error instanceof SessionWriteError || error instanceof SessionInputAdmissionError ? error.code ?? 'send_failed' : 'send_failed';
}

async function sendOnce(input: InputAdmissionPayload, admissionFence?: () => void): Promise<InputAdmissionResult> {
  const { conversationId, clientMessageId } = input;
  const invalid = invalidSendInput(input);
  if (invalid) return checkSendAdmission(input, invalid);
  // Confirm custody before re-reading a provider or resolving files whose permissions may have changed.
  const prior = checkSendAdmission(input);
  if (prior) return prior;
  // A side chat has no session row: its custody send lands in its fork entry's queue.
  if (runtimeFork(conversationId)) return sendToRuntimeFork(input, admissionFence);
  const row = readSessionRow(conversationId);
  if (!row) return checkSendAdmission(input, { code: 'session_not_found', message: '这台机器上已没有这条任务' });
  if (!row.provider?.trim()) return checkSendAdmission(input, { code: 'provider_unknown', message: '任务没有记下 provider，投不出去' });
  // 还没开起来的会话(建的时候 agent 没起来,#6264):先按「再试一次」同一条路把它起来 —— 第一句话随之投递 ——
  // 再发这一句。❌ 直接唤醒:唤醒不带第一句,agent 会只看到后来这一句。
  // A never-started session is ACP only (neverStarted), and its delivery itself starts it (session-life row 1).
  try {
    const accepted = await deliverSessionText(mapSessionRowToLifecycle(row), input, admissionFence);
    return { ok: true, value: { ...accepted, admission: 'accepted', ...(clientMessageId ? { clientMessageId } : {}) } };
  } catch (error) {
    const admission = sessionInputAdmission(error);
    const detail = { code: sendDeliveryErrorCode(error), message: caughtMessage(error) };
    return admission === 'rejected' ? checkSendAdmission(input, detail) : { ok: false, error: { ...detail, admission } };
  }
}

/** 停掉这条会话正在飞的一轮。受理即返回;停没停下来由时间线自己结算(与发送同一口径)。 */
export async function cancel(
  conversationId: string, turnId?: string
): Promise<SessionTimelineResult<SessionpageSessionCancelResult>> {
  const row = readSessionRow(conversationId);
  if (!row) return fail('session_not_found', `这台机器上没有会话 ${conversationId}`);
  if (turnId === undefined) withdrawAll(conversationId, 'agent-question');
  try {
    return { ok: true, value: await deliverSessionCancel(mapSessionRowToLifecycle(row), turnId) };
  } catch (error) {
    if (error instanceof SessionWriteError) return fail(error.code, error.message);
    return fail('cancel_failed', caughtMessage(error));
  }
}

/**
 * 重命名 / 置顶 / 归档 —— 桌面侧栏右键菜单同三条操作,❌ 不另写。顺序:先改名、再置顶、最后归档
 * (归档会把行从列表收起,放最后)。归档先停运行时,停不下来就抛 —— 原话回给手机。
 */
export async function updateSession(
  input: SessionpageSessionUpdateRequest
): Promise<SessionTimelineResult<SessionpageSessionUpdateResult>> {
  const row = readSessionRow(input.conversationId);
  if (!row) return fail('session_not_found', `这台机器上没有会话 ${input.conversationId}`);
  try {
    if (typeof input.title === 'string') {
      if (!input.title.trim()) return fail('title_empty', '名字不能是空的');
      const { renameSession } = await import('@main/core/sessions/renameSession');
      await renameSession(row.id, input.title);
    }
    if (typeof input.pinned === 'boolean') {
      const { setSessionPinned } = await import('@main/core/sessions/session-pin-write');
      await setSessionPinned(row.id, input.pinned);
    }
    if (input.archived === true) {
      const { archiveSession } = await import('@main/core/sessions/archiveSession');
      await archiveSession(row.projectId, row.id, { removeSocialIdentity: input.removeSocialIdentity });
    }
    const after = db.select().from(sessions).where(eq(sessions.id, row.id)).get();
    return {
      ok: true,
      value: {
        title: sessionName(after ?? row),
        isPinned: (after?.isPinned ?? row.isPinned) === 1,
        archived: !!after?.archivedAt,
      },
    };
  } catch (error) {
    return fail('update_failed', caughtMessage(error));
  }
}

/**
 * 回答一个审批/提问项。
 *
 * **先 CAS 再投递**：谁先在时间线上把这一项从 pending 抢成 resolved，谁才有资格去动 provider。
 * 反过来（先投递再记账）两个端会各投一次，而 provider 侧只认第一次 —— 第二个人得到的
 * 「成功」是假的。
 *
 * 投递失败要把这一项放回 pending（`releaseSettlement`），让人重答。
 * ❌ 别用 `cancelSettlement` 顶替：那是「provider 侧已了结」，会把一条还能救的显示成已取消。
 *
 * 抢跑失败**不是错误**：它走正常应答、带回那条既有结算（`accepted: false`），
 * 端上据此显示「已在某端回答」。做成错误码的话，端上要显示这句话就得从一个
 * 只有 message 的失败里去猜是谁答的 —— 也正是先前那条错位字符串的来处。
 */
export async function respond(
  input: SessionpageSessionRespondRequest
): Promise<SessionTimelineResult<SessionpageSessionRespondResult>> {
  const row = readSessionRow(input.conversationId);
  if (!row) return fail('session_not_found', '这台机器上没有这条会话');
  const refusedTurn = 'note' in input && input.note && summaryRuntime(row.runtime) === 'acp' ? sessionLife().busyTurn(row.id) : undefined;
  const result = await respondOn(row, input);
  // Every surface answers through here, so the list learns of an answer once, whichever device gave it.
  if (result.ok && result.value.accepted) {
    // 「拒绝并发送」, all here on the host whichever page answered (it may close at once): the refusal has landed, then
    // the note gets priority at admission, but never steers. Only the winner reaches this path.
    const note = result.value.settlement.note;
    if (note) {
      const messageId = crypto.randomUUID();
      const followUp = { conversationId: row.id, text: note, clientMessageId: messageId, afterTurn: true } as const;
      const sent = await send(followUp);
      if (!sent.ok && sent.error.admission === 'rejected') return fail('note_not_sent', sent.error.message);
      if (!sent.ok && !checkSendAdmission(followUp)?.ok) return fail('note_uncertain', sent.error.message);
      // Once admitted, even a lost interrupt ACK must not turn this into a second send.
      await (await import('./conversation-queue')).sendNowEndingTurn(row.id, messageId, refusedTurn)
        .catch((error: unknown) => log.error('session-timeline: interrupt for a denial failed', { sessionId: row.id, error: caughtMessage(error) }));
    }
  }
  return result;
}

function respondHostOption(
  timeline: SessionTimeline,
  input: Extract<SessionpageSessionRespondRequest, { optionId: string }>,
): SessionTimelineResult<SessionpageSessionRespondResult> | undefined {
  // The host's own ask is settled here, on either kind of session.
  const current = settlementOf(timeline, input.itemId);
  if (!current?.origin) return;
  const { source: origin } = current.origin;
  if (origin === 'agent-question') return fail('answer_invalid', '请提交这道题的完整回答');
  const source = askSourceSpec(origin);
  if (source?.raisedBy === 'host') return respondAsk(timeline, input, current);
  if (source) return;
  timeline.cancelSettlement(current.itemId);
  const cancelled = settlementOf(timeline, current.itemId);
  if (!cancelled) throw new Error('Cancelled request is missing from the timeline');
  return { ok: true, value: { accepted: false, settlement: cancelled } };
}

async function respondOn(
  row: SessionRow,
  input: SessionpageSessionRespondRequest
): Promise<SessionTimelineResult<SessionpageSessionRespondResult>> {
  const target = mapSessionRowToLifecycle(row);

  const acquired = await acquire(input.conversationId);
  if (!acquired.ok) return acquired;
  if (acquired.value.standIn) {
    release(acquired.value);
    return fail('session_not_started', '这条会话还没有开出来,没有可回答的请求');
  }
  const { timeline } = acquired.value;
  try {
    if (!('optionId' in input)) {
      const question = settlementOf(timeline, input.itemId);
      if (question?.origin?.source === 'agent-question') return respondAskQuestion(timeline, input, question);
      return await respondQuestion(target, timeline, input);
    }
    const hostReply = respondHostOption(timeline, input);
    if (hostReply) return hostReply;
    // 这条腿上根本没有结算口 ⇒ 抢之前就拒,❌ 抢成 resolved 推出去再放回(#6739)。
    const unavailable = permissionChannelError(target, input.kind);
    if (unavailable) return fail(unavailable.code, unavailable.message);
    const settled = timeline.settle({
      itemId: input.itemId,
      optionId: input.optionId,
      by: input.by,
      ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    });
    if (!settled.ok) {
      return { ok: true, value: { accepted: false, settlement: settled.existing } };
    }
    try {
      await deliverPermissionDecision(target, { itemId: input.itemId, optionId: input.optionId, note: settled.settlement.note });
    } catch (error) {
      timeline.releaseSettlement(input.itemId);
      if (error instanceof SessionWriteError) return fail(error.code, error.message);
      return fail('respond_failed', caughtMessage(error));
    }
    return { ok: true, value: { accepted: true, settlement: settled.settlement } };
  } finally {
    release(acquired.value);
  }
}

/**
 * 终端提问(#6798、#7035):核对回答 → 认领 → 写取消键关掉选择器 → 等记录里这道题有了结果 → 把回答当消息发过去。
 * 回答发出去就是受理;agent 接下来怎么做以记录为准,卡片跟着记录走。
 */
async function respondQuestion(
  target: SessionWriteTarget,
  timeline: SessionTimeline,
  input: Exclude<SessionpageSessionRespondRequest, { optionId: string }>
): Promise<SessionTimelineResult<SessionpageSessionRespondResult>> {
  await timeline.catchUp();
  const current = settlementOf(timeline, input.itemId);
  const unavailable = permissionChannelError(target, 'question', current?.questions);
  if (unavailable) return fail(unavailable.code, unavailable.message);
  if (!current?.questions) return fail('question_not_found', '这条会话里没有这道提问');
  if ('discuss' in input) return fail('answer_invalid', 'Discussion is only available for a host question');
  let prepared: PreparedQuestionAnswer;
  try {
    prepared = prepareQuestionAnswer(target, current.questions, 'decline' in input ? 'decline' : input.answers);
  } catch (error) {
    if (error instanceof SessionWriteError) return fail(error.code, error.message);
    throw error;
  }
  const settled = timeline.settle({ itemId: input.itemId, optionId: null, by: input.by });
  if (!settled.ok) return { ok: true, value: { accepted: false, settlement: settled.existing } };

  const stillOpen = async () => {
    await timeline.catchUp();
    return timeline.questionOpen(input.itemId);
  };
  const delivered = await deliverQuestionAnswer(target, prepared, { askedAt: current.askedAt, stillOpen });
  if (!delivered.ok) {
    if (delivered.error.code === 'question_gone') {
      // 问出这道题的进程已经不在了:这条永远等不到结果,作废它,❌ 放回可答。
      timeline.releaseSettlement(input.itemId);
      timeline.cancelSettlement(input.itemId);
      return fail(delivered.error.code, delivered.error.message);
    }
    // 其余失败一律放掉认领:选择器还开着 ⇒ 回到可答(再答 = 再按一次取消键,无害);
    // 已经有了结果(终端那头答了,或取消了却没发出回答)⇒ 放掉即「不需要回答了」,原因随错误带回。
    await timeline.catchUp();
    timeline.releaseSettlement(input.itemId);
    return fail(delivered.error.code, delivered.error.message);
  }
  return { ok: true, value: { accepted: true, settlement: settled.settlement } };
}

function settlementOf(timeline: SessionTimeline, itemId: string): Settlement | null {
  return timeline.getSettlements().find((s) => s.itemId === itemId) ?? null;
}

/** 测试与收尾用：拆掉所有订阅与缓存实例。 */
export function resetSessionTimelineService(): void {
  resetAsks();
  beginEntriesReset();
  unsubscribeAll();
  stopAllRecordWaits();
  disposeAllEntries();
}

export async function changeQueue(input: { conversationId: string; action: import('@gugu/session-core/session-record/contract').SessionpageQueueAction }): Promise<SessionTimelineResult<null>> {
  const row = readSessionRow(input.conversationId);
  if (!row) return fail('session_not_found', 'The session is no longer available');
  if (row.runtime !== 'acp') return fail('unsupported_runtime', 'This session does not expose a prompt queue');
  try {
    const { changeConversationQueue } = await import('./conversation-queue');
    await changeConversationQueue(row.id, input.action);
    return { ok: true, value: null };
  } catch (error) {
    return fail('queue_update_failed', error instanceof Error ? error.message : String(error));
  }
}

export { nativeAttachment } from './native-attachment';
