import { isActivityAction, runActivityAction } from '../activity/actions';
import { SESSION_DETAILS_BATCH_SIZE, SESSION_PREVIEW_CONCURRENCY } from '@gugu/session-core/session-record/contract';
import { parseConversationLink } from '@gugu/core/shared/ui/guguLink';
import { readCurrentActivitySource } from './session-activity-source';
import { isProjectAgentAction, runProjectAgentAction } from '../projects/project-agent-actions';
import { machineLocalProjectsOf, machineOutwardProjectIds } from '../projects/project-public-id';
import { inArray, sql } from 'drizzle-orm';
import { readAcpSessionSummaries } from '@main/core/acp/session-summary-reader';
import {
  sessionpageProjectGroupForSession,
} from '@main/core/sessionpage/sessionpage-session-agent';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import type { RemoteSessionCaller } from '@gugu/session-core/session-record/contract';
import {
  sessionManageTabsChannel,
  sessionManageTabsResultChannel,
} from '@shared/events/appEvents';
import { platformOptionId } from '@shared/platform-model-id';
import {
  listLocalHarnesses,
  listLocalModels,
} from '../agents/session-discovery';
import { familyOf, setSessionParent } from './session-family';
import { archiveSession } from './archiveSession';
import { sessionPlatformModel, sessionPlatformModels } from './platform-model-selection';
import { sessionModelFromDecision } from './session-model-fact';
import { refuseItself, sessionParentId } from './utils';
import { requestPaneOpen } from './session-pane-open';
import type {
  SessionAction,
  SessionCallerContext,
  SessionRow,
  SessionSnapshot,
} from './orchestration/types';
import {
  allSessionRows,
  byLastActiveDesc,
  callerRow,
  localSessionIds,
  projectSessionRows,
  resolveSessionRow,
  sessionMetadata,
  sessionModel,
  sessionPreview,
  snapshot,
  transportOf,
} from './orchestration/rows';
import { stopSessionTransport } from './orchestration/stop';
import { localEnvelopeSender, remoteEnvelopeSender, sessionDirectEnvelope } from './orchestration/envelope';
import { callerChildHarnessDefault } from './orchestration/harness-gates';
import {
  openBrowserInTab,
  openExtensionInTab,
  openFileInTab,
  remotePaneOpener,
  requireCallerWorkspace,
} from './orchestration/tab-actions';
import { assertMessageableTarget, sendSessionMessage } from './orchestration/message-delivery';
import { spawnForRemoteCaller, spawnSession } from './orchestration/spawn-actions';

export { revealExtensionTabInSession } from './session-pane-open';
export { localSessionIds, receivedMessageIds } from './orchestration/rows';
export { stopExactSessionpageSession, stopSessionByPerson } from './orchestration/stop';
export { resolveCreateModelChoice, resolveSpawnModelSelection } from './orchestration/model-choice';
export {
  openSessionFileForApp,
  openTaskBrowserPane,
  openTaskPagesOfApp,
  setRemotePaneOpener,
  setRemoteTaskViewers,
  showTaskPageOnDesktop,
} from './orchestration/tab-actions';
export { messageSessionDeliveryFrom, messageSessionFrom } from './orchestration/message-delivery';
export type { HostSessionDeliveryReceipt, SessionDirectRecipientResult } from './orchestration/message-delivery';
export { spawnSessionForApp } from './orchestration/spawn-actions';
export type {
  SessionAction,
  SessionCallerContext,
  SessionMessageRoute,
  SessionSnapshot,
  SessionStopReason,
} from './orchestration/types';

// `SessionModel` 与它的取值规则搬去了 `./session-model-fact` —— 那一格的合同里有一条
// 「平台模型必须报出两个**不同**的字符串」,而它在 e2e 那侧的变异下跑不到(主断言先红)。
// 单独成模块只为让它可判据:那边不依赖 Electron,几毫秒就能把四种取值全判一遍。
export type { SessionModel } from './session-model-fact';

export async function runSessionAction(
  context: SessionCallerContext,
  action: SessionAction,
  signal?: AbortSignal,
): Promise<unknown> {
  signal?.throwIfAborted();
  if (isProjectAgentAction(action)) return runProjectAgentAction(context, action);
  if (isActivityAction(action)) return runActivityAction(action);
  const caller = await callerRow(context);
  signal?.throwIfAborted();
  if (action.action === 'get_many') return readSessionDetails(action.session_ids, signal);
  if (action.action === 'children' && action.metadata_only) return childMetadata(action.session_id ?? caller.id, signal);

  if ((action.action === 'spawn' || action.action === 'message' || action.action === 'ask_user')
    && !action.source_link && transportOf(caller) === 'acp') {
    const source = await readCurrentActivitySource(caller.id);
    signal?.throwIfAborted();
    if (source) action = { ...action, source_link: source };
  }

  if (action.action === 'list_harnesses') {
    const childDefault = await callerChildHarnessDefault(caller.id, caller.provider ?? null);
    return {
      current_harness: caller.provider ?? 'unknown',
      // #7199 session_spawn 不传 harness 时用哪个:配了子 agent 默认就是它,没配就是 current_harness。
      spawn_default_harness: childDefault ?? caller.provider ?? 'unknown',
      harnesses: await listLocalHarnesses(),
    };
  }

  if (action.action === 'list_models') {
    const harness = action.harness?.trim() || caller.provider;
    if (!harness) throw new Error('current session has no harness; pass harness from session_list_harnesses');
    // transport 的默认与 spawn 的默认是**同一条**(继承 caller):这样「查到什么就能 spawn 什么」
    // 在省略参数时也成立。咕咕那一组按 provider × transport 算(qoder 的 acp 腿一个都没有、
    // tui 腿有),两处默认不同就会让 agent 照着一条腿的目录去起另一条腿的会话。
    return listLocalModels(harness, {
      force: action.force === true,
      transport: action.transport ?? transportOf(caller),
    });
  }

  if (action.action === 'spawn') return spawnSession(context, action, caller, signal);
  if (action.action === 'ask_user') {
    if (action.source_link && !parseConversationLink(action.source_link)?.messageId) throw new Error('Invalid question source');
    const { postAgentQuestion } = await import('./agent-question');
    signal?.throwIfAborted();
    return postAgentQuestion({ sessionId: caller.id, projectId: caller.projectId, questions: action.questions, sourceLink: action.source_link });
  }

  if (action.action === 'schedule_create' || action.action === 'schedule_list' || action.action === 'schedule_cancel') {
    // 到点是把交代当一条消息送回来:这条腿收不进消息,排上了也送不到,当场说。
    if (action.action === 'schedule_create') assertMessageableTarget([caller], null, caller);
    // 看与取消可以指名主人的另一条会话(与 session_archive 同一个口径):那条会话必须在这台机器上,别的机器由宿主路由过去。
    const target = action.action !== 'schedule_create' && action.session_id !== undefined
      ? resolveSessionRow(await allSessionRows(), action.session_id)
      : caller;
    signal?.throwIfAborted();
    // 动态取:已安排那一侧到点要回头用本模块投递,静态互相 import 会成环。
    const { runAgentScheduleAction } = await import('../automations/agent-schedules');
    return runAgentScheduleAction(
      { sessionId: target.id, projectId: target.projectId, provider: target.provider ?? null },
      action,
    );
  }
  if (action.action === 'list_tabs' || action.action === 'close_tab') {
    await requireCallerWorkspace(context, signal);
    const tabId = action.action === 'close_tab' ? action.tab_id : undefined;
    const result = remotePaneOpener
      ? await remotePaneOpener.open(context.sessionId, tabId === undefined ? { kind: 'tabs' } : { kind: 'close-tab', tabId }, 'pinned', signal)
      : await requestPaneOpen(sessionManageTabsResultChannel, 'tabs', (requestId) => {
          events.emit(sessionManageTabsChannel, { requestId, projectId: context.projectId, sessionId: context.sessionId, ...(tabId === undefined ? {} : { tabId }) });
        }, signal, tabId === undefined ? 10_000 : null);
    if (!('tabs' in result) || !result.tabs) throw new Error('This Gugu window did not return live tabs. Update Gugu and retry.');
    return { tabs: result.tabs, tab_count: result.tabs.length, ...('closed' in result ? { closed: result.closed } : {}) };
  }
  if (action.action === 'open_in_tab') {
    if ('url' in action) return openBrowserInTab(context, action, signal);
    return 'path' in action ? openFileInTab(context, action, signal) : openExtensionInTab(context, action, signal);
  }

  // `session:<id>` 够得着这台机器上任一项目里的会话(宿主已把别的机器上的地址转走)。
  const rows = await allSessionRows();
  signal?.throwIfAborted();

  if (action.action === 'message') {
    const sender = await localEnvelopeSender(caller);
    return sendSessionMessage(caller.id, (id, said) => sessionDirectEnvelope(sender, id, said, action), action, `session:${caller.id}`, rows, signal);
  }
  return runTargetAction(caller, action, rows, signal);
}

/**
 * 这条会话的 child = 挂在它下面的(父会话这条边,与侧栏建树同一个 `sessionParentId`;父会话可以在别的机器上)。
 * 派出去但没挂的不算:那是给人用的,`spawned_by_session_id` 只当来历报(owner 10-08)。
 */
function childrenOf(rows: SessionRow[], parentSessionId: string): SessionRow[] {
  return rows.filter((row) => sessionParentId(row) === parentSessionId);
}

async function listChildren(rows: SessionRow[], parentSessionId: string, signal?: AbortSignal): Promise<SessionSnapshot[]> {
  const summaries = await readAcpSessionSummaries();
  const outward = await machineOutwardProjectIds();
  signal?.throwIfAborted();
  const children = await Promise.all(
    childrenOf(rows, parentSessionId).map(async (row) => snapshot(row, summaries, await sessionModel(row), outward)),
  );
  return children.sort(byLastActiveDesc);
}

/** Filter children in SQLite before decoding configs; model/runtime/preview reads wait for the selected page. */
async function childMetadata(parentSessionId: string, signal?: AbortSignal) {
  const storedConfig = sql`case when json_valid(${sessions.config}) then ${sessions.config} else '{}' end`;
  const parent = sql`coalesce(${sessions.parentSessionId}, json_extract(${storedConfig}, '$.parentRemote.sessionId'),
    case when json_extract(${storedConfig}, '$.spawnedByRemote.nested') = 1 then json_extract(${storedConfig}, '$.spawnedByRemote.sessionId') end)`;
  const rows = await db.select().from(sessions).where(sql`${parent} = ${parentSessionId}`);
  const outward = await machineOutwardProjectIds();
  signal?.throwIfAborted();
  // Schema-invalid/future config has the same null semantics as the ordinary row reader.
  return childrenOf(rows, parentSessionId).map(row => sessionMetadata(row, outward)).sort(byLastActiveDesc);
}

/** One page batch owns one sessions query, one summaries read and one selected model-KV query. */
async function readSessionDetails(sessionIds: readonly string[], signal?: AbortSignal) {
  if (!Array.isArray(sessionIds) || sessionIds.length > SESSION_DETAILS_BATCH_SIZE || sessionIds.some(id => typeof id !== 'string' || !id)) {
    throw new Error(`get_many requires at most ${SESSION_DETAILS_BATCH_SIZE} session ids`);
  }
  if (!sessionIds.length) return [];
  signal?.throwIfAborted();
  const rows = await db.select().from(sessions).where(inArray(sessions.id, [...new Set(sessionIds)]));
  const byId = new Map(rows.map(row => [row.id, row]));
  const [summaries, models, outward] = await Promise.all([readAcpSessionSummaries(), sessionPlatformModels(sessionIds), machineOutwardProjectIds()]);
  // Preview I/O runs on a small fixed pool inside the bounded batch (at most SESSION_PREVIEW_CONCURRENCY reads in flight,
  // never the unbounded per-row Promise.all). Serial reads gave up the overlap of file reads and parsing (#2007: ~2x slower
  // than the old unbounded fan-out on 512 KiB transcripts). Results are written by index so the order is the request's.
  const result: unknown[] = new Array(sessionIds.length);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < sessionIds.length; i = next++) {
      signal?.throwIfAborted();
      const id = sessionIds[i];
      const row = byId.get(id);
      if (!row) { result[i] = { session_id: id, preview: { error: { code: 'session_not_found', message: '这台机器上没有这条会话' } } }; continue; }
      const value = snapshot(row, summaries, sessionModelFromDecision(models.get(id), row.config?.model ?? null), outward);
      if (row.archivedAt) { result[i] = value; continue; }
      try { result[i] = { ...value, preview: await sessionPreview(id) }; }
      catch (error) { result[i] = { ...value, preview: { error: { code: 'preview_failed', message: error instanceof Error ? error.message : String(error) } } }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(SESSION_PREVIEW_CONCURRENCY, sessionIds.length) }, worker));
  return result;
}

/** 指名一条会话的动作。发起方在别的机器上时 session_id 必须给(children 省略 = 这台上挂在它下面的那些)。 */
async function runTargetAction(
  caller: SessionRow | RemoteSessionCaller,
  action: Extract<SessionAction, { action: 'children' | 'get' | 'stop' | 'archive' | 'set_parent' }>,
  rows: SessionRow[],
  signal?: AbortSignal,
): Promise<unknown> {
  const local = 'projectId' in caller ? caller : null;
  const callerSessionId = 'projectId' in caller ? caller.id : caller.sessionId;

  // 父会话可以在别的机器上(它派来、挂在它下面的 child 在这台):这里只按 id 查,存不存在由发起方那边先问过。
  if (action.action === 'children') return listChildren(rows, action.session_id ?? callerSessionId, signal);

  if (action.session_id === undefined && !(action.action === 'get' && local)) {
    throw new Error(`${action.action} needs session_id`);
  }
  const target = action.session_id === undefined ? local! : resolveSessionRow(rows, action.session_id);
  if (action.action !== 'get' && action.action !== 'set_parent') refuseItself(action.action, target.id, callerSessionId);

  if (action.action === 'set_parent') {
    signal?.throwIfAborted();
    const { parent_session_id, not_reached } = await setSessionParent(target.id, action.parent_session_id);
    return {
      session_id: target.id,
      parent_session_id,
      ...(not_reached.length > 0 ? { not_reached } : {}),
    };
  }

  if (action.action === 'get') {
    const summaries = await readAcpSessionSummaries();
    signal?.throwIfAborted();
    return { ...snapshot(target, summaries, await sessionModel(target), await machineOutwardProjectIds()), preview: await sessionPreview(target.id) };
  }

  if (action.action === 'stop') {
    signal?.throwIfAborted();
    await stopSessionTransport(target);
    const { withdrawAll } = await import('../asks');
    withdrawAll(target.id, 'agent-question');
    signal?.throwIfAborted();
    // #6095 —— 回执要是 stop **之后**的状态。两件事让它成立:
    //   ① transport 那一步已经把「被打断」经状态写入者落了库(pty 在 stopSession 里、ACP 在
    //      stopSessionTransport 里),所以这里重读的行不是调用瞬间的旧快照;
    //   ② summaries 要读**真的那一份**。此前这里传 `{}`,于是 ACP 会话 stop 完永远回
    //      `unknown` —— 那不是一个读数,是「我没读」披着读数的皮,而一毫秒后的 `session_get`
    //      会对同一条会话给出另一个答案。
    const [fresh, summaries] = await Promise.all([
      projectSessionRows(target.projectId),
      readAcpSessionSummaries(),
    ]);
    const refreshed = fresh.find((row) => row.id === target.id);
    signal?.throwIfAborted();
    if (!refreshed) throw new Error('session disappeared after stop');
    return snapshot(refreshed, summaries, await sessionModel(refreshed), await machineOutwardProjectIds());
  }

  if (action.action === 'archive') {
    // spec session-graph:agent 收起会话只有归档,走人在会话页点的同一个 `archiveSession`(范围 =
    // 确认框里那个「连同子会话」勾选),人能在会话历史里恢复。归档不删 task 也不删工作目录,所以没有
    // 「工作目录不许一个 task 都不剩」那道闸。❌ 给 agent 删除:删除永久、撤不回来,只归人(owner 2026-09-28)。
    // with_children is that box; with live children under the target it has no default (archiving only the parent leaves them running without it).
    if (action.with_children === undefined) {
      const { members } = await familyOf(target.id);
      if (members.length > 0) throw new Error(`session has ${members.length} child session(s): pass with_children=true to archive them with it, or with_children=false to archive only this one and leave them running, no longer listed under it`);
    }
    signal?.throwIfAborted();
    const withChildren = action.with_children === true;
    const { archived, unreached } = await archiveSession(target.projectId, target.id, { withChildren, removeSocialIdentity: action.remove_social_identity });
    signal?.throwIfAborted();
    if (archived.length === 0) throw new Error('session is already archived');
    return {
      session_id: target.id,
      archived: true,
      with_children: withChildren,
      // 清单是这一次真正收走的行(含别的机器上的),点名的那条在最后。
      children_archived: archived.length - 1,
      // 够不着的机器上由这棵树派出去的 child 原样留着,要说出来。
      ...(unreached.length > 0 ? { not_reached: unreached.map((machine) => machine.detail) } : {}),
    };
  }

  // 不认识的动作名当场拒绝:没有落空的默认分支(此前落空的是 wait,删掉以后不能让归档接手)。
  throw new Error(`${(action as { action: string }).action} is not a session action`);
}

/**
 * A session action leaving this machine (the one exit, cross-machine-sessions.ts `call`). Project ids are already
 * account-level (the project group, project-public-id.ts), so nothing is translated; a local project id of this machine
 * is refused here, where its right id is known.
 */
export async function assertOutboundProjectIds(action: object): Promise<void> {
  const { project_id, source_project_id } = action as { project_id?: unknown; source_project_id?: unknown };
  for (const id of [project_id, source_project_id]) if (typeof id === 'string') await machineLocalProjectsOf(id);
}

/** 本机发起方在跨机器请求里的自述;机器与 Agent ID 由宿主补。 */
export async function sessionCallerFacts(
  context: SessionCallerContext,
): Promise<Pick<RemoteSessionCaller, 'sessionId' | 'name' | 'harness' | 'childHarness' | 'groupChatId' | 'transport' | 'model' | 'platformModel'>> {
  const caller = await callerRow(context);
  const sender = await localEnvelopeSender(caller);
  const platform = await sessionPlatformModel(caller.id);
  const group = await sessionpageProjectGroupForSession(caller.id, process.env);
  return {
    sessionId: caller.id,
    name: sender.title,
    harness: caller.provider ?? null,
    childHarness: (await callerChildHarnessDefault(caller.id, caller.provider ?? null)) ?? null,
    ...(group.kind === 'group' ? { groupChatId: group.groupChatId } : {}),
    transport: transportOf(caller),
    model: caller.config?.model ?? null,
    platformModel: platform ? platformOptionId(platform.modelId) : null,
  };
}

/**
 * 别的机器上的会话交给这台执行的 session 动作(owner 2026-09-30 拍板跨机器):与本机工具同一份实现,
 * 凡本机从发起方行上读的都改读请求带来的自述。
 */
export async function runRemoteSessionAction(
  caller: RemoteSessionCaller,
  action: SessionAction | { action: 'locate'; session_ids: string[] },
  signal?: AbortSignal,
): Promise<unknown> {
  signal?.throwIfAborted();
  if (isProjectAgentAction(action)) return runProjectAgentAction({}, action);
  if (isActivityAction(action)) return runActivityAction(action);
  if (action.action === 'get_many') return readSessionDetails(action.session_ids, signal);
  if (action.action === 'children' && action.metadata_only) return childMetadata(action.session_id ?? caller.sessionId, signal);
  if (action.action === 'locate') return { session_ids: await localSessionIds(action.session_ids) };

  if (action.action === 'list_harnesses') {
    return {
      current_harness: caller.harness ?? 'unknown',
      spawn_default_harness: caller.childHarness || caller.harness || 'unknown',
      harnesses: await listLocalHarnesses(),
    };
  }

  if (action.action === 'list_models') {
    const harness = action.harness?.trim() || caller.harness;
    if (!harness) throw new Error('the calling session has no harness; pass harness from session_list_harnesses');
    return listLocalModels(harness, { force: action.force === true, transport: action.transport ?? caller.transport });
  }

  if (action.action === 'spawn') return spawnForRemoteCaller(caller, action, signal);
  if (action.action === 'ask_user') throw new Error('session_ask_user asks in the calling agent conversation; it cannot target another machine');

  if (action.action === 'list_tabs' || action.action === 'close_tab') {
    throw new Error('Tab tools only operate on the calling session’s own task; they cannot target another machine.');
  }
  if (action.action === 'open_in_tab') {
    throw new Error('session_open_in_tab opens a tab in the calling session\'s own pane; it has no meaning on another machine');
  }
  // 别的机器上的 agent 指名这台机器上的一条会话,看它的或取消它的「已安排」(宿主按 session_id 路由到这里)。
  if ((action.action === 'schedule_list' || action.action === 'schedule_cancel') && action.session_id !== undefined) {
    const target = resolveSessionRow(await allSessionRows(), action.session_id);
    signal?.throwIfAborted();
    const { runAgentScheduleAction } = await import('../automations/agent-schedules');
    return runAgentScheduleAction({ sessionId: target.id, projectId: target.projectId, provider: target.provider ?? null }, action);
  }
  if (action.action === 'schedule_create' || action.action === 'schedule_list' || action.action === 'schedule_cancel') {
    throw new Error(`${action.action} without session_id works on the machine the calling session runs on; it has no meaning on another machine`);
  }

  const rows = await allSessionRows();
  signal?.throwIfAborted();
  if (action.action === 'message') {
    const sender = remoteEnvelopeSender(caller);
    return sendSessionMessage(null, (id, said) => sessionDirectEnvelope(sender, id, said, action), action, `session:${caller.sessionId}`, rows, signal);
  }
  return runTargetAction(caller, action, rows, signal);
}
