// Preserve the existing initialization order before the extracted orchestration modules run.
import '@gugu/core/shared/agentReceiptNote';
import '@gugu/core/shared/ui/chatModels';
import '@gugu/core/local/state/agentFileBoundary';
import './session-name';
import '@main/core/host-locale';
import './app-session-calls';
import { isActivityAction, runActivityAction } from '../activity/actions';
import './tab-hygiene';
import { parseConversationLink } from '@gugu/core/shared/ui/guguLink';
import { readCurrentActivitySource } from './session-activity-source';
import './session-direct-identity';
import '@main/core/session-timeline/preview-rpc';
import '@main/core/sessions/session-service';
import '@shared/extensions/machine-call';
import '@shared/core/sessions/provider-selection';
import '@shared/core/sessions/session-life';
import '@main/lib/stage-ledger';
import { events } from '@main/lib/events';
import '@shared/preview/remote-page-url';
import '@shared/extensions/manifest';
import '@shared/extensions/file-openers';
import {
  sessionManageTabsChannel,
  sessionManageTabsResultChannel,
} from '@shared/events/appEvents';
import './session-deferred-messages';
import './child-harness-default';
import { platformOptionId } from '@shared/platform-model-id';
import {
  listLocalHarnesses,
  listLocalModels,
} from '../agents/session-discovery';
import { getAccountToolModelsResolver } from '../agents/platform-model-catalog-hook';
import { parseOutputModalities } from '../../../../../shared/mcp/output-modalities';
import './session-family';
import './attach-agent-to-session';
import { sessionPlatformModel } from './platform-model-selection';
import './session-model-fact';
import '../session-timeline/remote-pane';
import './unattended-session-autonomy';
import { requestPaneOpen } from './session-pane-open';
import {
  allSessionRows,
  callerRow,
  localSessionIds,
  resolveSessionRow,
  transportOf,
} from './orchestration/rows';
import { localEnvelopeSender, remoteEnvelopeSender, sessionDirectEnvelope } from './orchestration/envelope';
import { callerChildHarnessDefault } from './orchestration/harness-gates';
import {
  openBrowserInTab,
  openAppInTab,
  openFileInTab,
  remotePaneOpener,
  requireCallerWorkspace,
} from './orchestration/tab-actions';
import { assertMessageableTarget, sendSessionMessage } from './orchestration/message-delivery';
import { spawnForRemoteCaller, spawnSession } from './orchestration/spawn-actions';
import { childMetadata, readSessionDetails, runTargetAction } from './orchestration/target-actions';
import type { AgentScheduleAction } from '../automations/agent-schedules';
import type { RemoteSessionCaller } from '@gugu/session-core/session-record/contract';
import type {
  SessionAction,
  SessionCallerContext,
  SessionRow,
} from './orchestration/types';

export { revealAppTabInSession } from './session-pane-open';
export { localSessionIds, receivedMessageIds } from './orchestration/rows';
export { stopExactSessionpageSession, stopSessionByPerson } from './session-transport-stop';
export { resolveCreateModelChoice, resolveSpawnModelSelection } from './orchestration/model-choice';
export {
  openSessionFileForApp,
  openSessionBrowserPane,
  closeSessionBrowserPane,
  openSessionAppPagesOfApp,
  setRemotePaneOpener,
  setRemoteSessionViewers,
  setTabAppManifestReader,
  showSessionAppPageOnDesktop,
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

function needsCallerActivitySource(
  action: SessionAction,
  caller: SessionRow,
): action is Extract<SessionAction, { action: 'spawn' | 'message' | 'ask_user' }> {
  return (action.action === 'spawn' || action.action === 'message' || action.action === 'ask_user')
    && !action.source_link && transportOf(caller) === 'acp';
}

async function listCallerHarnesses(caller: SessionRow) {
  const childDefault = await callerChildHarnessDefault(caller.id, caller.provider ?? null);
  return {
    current_harness: caller.provider ?? 'unknown',
    // #7199 session_spawn 不传 harness 时用哪个:配了子 agent 默认就是它,没配就是 current_harness。
    spawn_default_harness: childDefault ?? caller.provider ?? 'unknown',
    harnesses: await listLocalHarnesses(),
  };
}

/**
 * session_list_models by output_modalities (OpenRouter's words; default text). text is the chat models a session runs
 * on, listed per harness and shape as before; every other kind is the account's Gugu models, the same on every harness
 * and machine (the tool refuses harness, transport, force and device with them). Every row says what it makes.
 */
async function listModelsByModality(
  action: Extract<SessionAction, { action: 'list_models' }>,
  listText: () => Promise<Awaited<ReturnType<typeof listLocalModels>>>,
) {
  const wanted = parseOutputModalities(action.output_modalities);
  const others = wanted.filter((modality) => modality !== 'text');
  const text = wanted.includes('text') ? await listText() : null;
  const textRows = text ? { ...text, models: text.models.map((model) => ({ ...model, output_modalities: ['text'] })) } : null;
  // One shape for every call: output_modalities and models always; the text fields (harness_id, selected…) when text was asked.
  if (!others.length) return { ...textRows, output_modalities: wanted };
  const resolver = getAccountToolModelsResolver();
  if (!resolver) throw new Error(`session_list_models: ${others.join(', ')} models are not available on this host`);
  const account = await resolver(others);
  return { ...textRows, output_modalities: wanted, models: [...(textRows?.models ?? []), ...account.models], max_price_cny: account.max_price_cny };
}

function listCallerModels(caller: SessionRow, action: Extract<SessionAction, { action: 'list_models' }>) {
  return listModelsByModality(action, () => {
    const harness = action.harness?.trim() || caller.provider;
    if (!harness) throw new Error('current session has no harness; pass harness from session_list_harnesses');
    // transport 的默认与 spawn 的默认是**同一条**(继承 caller):这样「查到什么就能 spawn 什么」
    // 在省略参数时也成立。咕咕那一组按 provider × transport 算(qoder 的 acp 腿一个都没有、
    // tui 腿有),两处默认不同就会让 agent 照着一条腿的目录去起另一条腿的会话。
    return listLocalModels(harness, {
      force: action.force === true,
      transport: action.transport ?? transportOf(caller),
    });
  });
}

async function askCallerUser(
  caller: SessionRow,
  action: Extract<SessionAction, { action: 'ask_user' }>,
  signal?: AbortSignal,
) {
  if (action.source_link && !parseConversationLink(action.source_link)?.messageId) throw new Error('Invalid question source');
  const { postAgentQuestion } = await import('./agent-question');
  signal?.throwIfAborted();
  return postAgentQuestion({ sessionId: caller.id, projectId: caller.projectId, questions: action.questions, sourceLink: action.source_link });
}

function isSessionScheduleAction(action: SessionAction): action is AgentScheduleAction {
  return action.action === 'schedule_create' || action.action === 'schedule_list' || action.action === 'schedule_cancel';
}

async function runScheduleForTarget(target: SessionRow, action: AgentScheduleAction, signal?: AbortSignal) {
  signal?.throwIfAborted();
  // 动态取:已安排那一侧到点要回头用本模块投递,静态互相 import 会成环。
  const { runAgentScheduleAction } = await import('../automations/agent-schedules');
  return runAgentScheduleAction(
    { sessionId: target.id, projectId: target.projectId, provider: target.provider ?? null },
    action,
  );
}

async function runLocalScheduleAction(
  caller: SessionRow,
  action: AgentScheduleAction,
  signal?: AbortSignal,
) {
  // 到点是把交代当一条消息送回来:这条腿收不进消息,排上了也送不到,当场说。
  if (action.action === 'schedule_create') assertMessageableTarget([caller], null, caller);
  // 看与取消可以指名主人的另一条会话(与 session_archive 同一个口径):那条会话必须在这台机器上,别的机器由宿主路由过去。
  const target = action.action !== 'schedule_create' && action.session_id !== undefined
    ? resolveSessionRow(await allSessionRows(), action.session_id)
    : caller;
  return runScheduleForTarget(target, action, signal);
}

async function manageCallerTabs(
  context: SessionCallerContext,
  action: Extract<SessionAction, { action: 'list_tabs' | 'close_tab' }>,
  signal?: AbortSignal,
) {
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

function openCallerTab(
  context: SessionCallerContext,
  action: Extract<SessionAction, { action: 'open_in_tab' }>,
  signal?: AbortSignal,
) {
  if ('url' in action) return openBrowserInTab(context, action, signal);
  return 'path' in action ? openFileInTab(context, action, signal) : openAppInTab(context, action, signal);
}

async function runLocalTargetAction(
  caller: SessionRow,
  action: Extract<SessionAction, { action: 'get_many' | 'children' | 'message' | 'get' | 'stop' | 'archive' | 'set_parent' }>,
  executionSelf: boolean,
  signal?: AbortSignal,
): Promise<unknown> {
  if (action.action === 'get_many') return readSessionDetails(action.session_ids, signal);
  if (action.action === 'children' && action.metadata_only) return childMetadata(action.session_id ?? caller.id, signal);

  // `session:<id>` 够得着这台机器上任一项目里的会话(宿主已把别的机器上的地址转走)。
  const rows = await allSessionRows();
  signal?.throwIfAborted();

  if (action.action === 'message') {
    const sender = await localEnvelopeSender(caller);
    return sendSessionMessage(caller.id, (id, said) => sessionDirectEnvelope(sender, id, said, action), action, `session:${caller.id}`, rows, signal);
  }
  return runTargetAction(caller, action, rows, signal, executionSelf);
}

export async function runSessionAction(
  context: SessionCallerContext,
  action: SessionAction,
  signal?: AbortSignal,
): Promise<unknown> {
  signal?.throwIfAborted();
  if (isActivityAction(action)) return runActivityAction(action);
  const caller = await callerRow(context);
  signal?.throwIfAborted();
  if (action.action === 'session_search') return searchSessions(caller.id, action);

  if (needsCallerActivitySource(action, caller)) {
    const source = await readCurrentActivitySource(caller.id);
    signal?.throwIfAborted();
    if (source) action = { ...action, source_link: source };
  }

  if (action.action === 'list_harnesses') return listCallerHarnesses(caller);

  if (action.action === 'list_models') return listCallerModels(caller, action);

  if (action.action === 'spawn') return spawnSession(context, action, caller, signal);
  if (action.action === 'ask_user') return askCallerUser(caller, action, signal);

  if (isSessionScheduleAction(action)) return runLocalScheduleAction(caller, action, signal);
  if (action.action === 'list_tabs' || action.action === 'close_tab') return manageCallerTabs(context, action, signal);
  if (action.action === 'open_in_tab') return openCallerTab(context, action, signal);

  return runLocalTargetAction(caller, action, context.executionSelf !== false, signal);
}

/**
 * What was said in this machine's sessions, newest first: the search the panel runs (search-service), so an agent finds
 * what its owner finds there — only when its owner asked (session-search-gate.ts). Only this machine's sessions are
 * indexed here; the local project id stays on this machine.
 */
async function searchSessions(callerId: string, action: Extract<SessionAction, { action: 'session_search' }>) {
  const { assertOwnerAsked, liveOwnerAskedReads } = await import('./session-search-gate');
  await assertOwnerAsked(callerId, liveOwnerAskedReads);
  const { searchService } = await import('@main/core/search/search-service');
  const hits = await searchService.searchSessionTurns(action.query, action.limit);
  return { hits: hits.map(({ sessionId, title, archived, role, excerpt, at }) => ({ session_id: sessionId, title, archived, role, excerpt, at })) };
}

/** 本机发起方在跨机器请求里的自述;机器与 Agent ID 由宿主补。 */
export async function sessionCallerFacts(
  context: SessionCallerContext,
): Promise<Pick<RemoteSessionCaller, 'sessionId' | 'name' | 'harness' | 'childHarness' | 'transport' | 'model' | 'platformModel'>> {
  const caller = await callerRow(context);
  const sender = await localEnvelopeSender(caller);
  const platform = await sessionPlatformModel(caller.id);
  return {
    sessionId: caller.id,
    name: sender.title,
    harness: caller.provider ?? null,
    childHarness: (await callerChildHarnessDefault(caller.id, caller.provider ?? null)) ?? null,
    transport: transportOf(caller),
    model: caller.config?.model ?? null,
    platformModel: platform ? platformOptionId(platform.modelId) : null,
  };
}

async function listRemoteHarnesses(caller: RemoteSessionCaller) {
  return {
    current_harness: caller.harness ?? 'unknown',
    spawn_default_harness: caller.childHarness || caller.harness || 'unknown',
    harnesses: await listLocalHarnesses(),
  };
}

function listRemoteModels(caller: RemoteSessionCaller, action: Extract<SessionAction, { action: 'list_models' }>) {
  return listModelsByModality(action, () => {
    const harness = action.harness?.trim() || caller.harness;
    if (!harness) throw new Error('the calling session has no harness; pass harness from session_list_harnesses');
    return listLocalModels(harness, { force: action.force === true, transport: action.transport ?? caller.transport });
  });
}

function assertRemoteActionAllowed(action: SessionAction): asserts action is Exclude<
  SessionAction,
  { action: 'ask_user' | 'list_tabs' | 'close_tab' | 'open_in_tab' }
> {
  if (action.action === 'ask_user') throw new Error('session_ask_user asks in the calling agent conversation; it cannot target another machine');

  if (action.action === 'list_tabs' || action.action === 'close_tab') {
    throw new Error('Tab tools only operate on the calling session’s own task; they cannot target another machine.');
  }
  if (action.action === 'open_in_tab') {
    throw new Error('session_open_in_tab opens a tab in the calling session\'s own pane; it has no meaning on another machine');
  }
}

async function runRemoteScheduleAction(action: AgentScheduleAction, signal?: AbortSignal) {
  // 别的机器上的 agent 指名这台机器上的一条会话,看它的或取消它的「已安排」(宿主按 session_id 路由到这里)。
  if ((action.action === 'schedule_list' || action.action === 'schedule_cancel') && action.session_id !== undefined) {
    const target = resolveSessionRow(await allSessionRows(), action.session_id);
    return runScheduleForTarget(target, action, signal);
  }
  throw new Error(`${action.action} without session_id works on the machine the calling session runs on; it has no meaning on another machine`);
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
  if (isActivityAction(action)) return runActivityAction(action);
  // The caller's own machine answers it from its own index; this one is never asked for it.
  if (action.action === 'session_search') throw new Error('session_search reads the sessions of the caller\'s own machine');
  if (action.action === 'get_many') return readSessionDetails(action.session_ids, signal);
  if (action.action === 'children' && action.metadata_only) return childMetadata(action.session_id ?? caller.sessionId, signal);
  if (action.action === 'locate') return { session_ids: await localSessionIds(action.session_ids) };

  if (action.action === 'list_harnesses') return listRemoteHarnesses(caller);

  if (action.action === 'list_models') return listRemoteModels(caller, action);

  if (action.action === 'spawn') return spawnForRemoteCaller(caller, action, signal);
  assertRemoteActionAllowed(action);
  if (isSessionScheduleAction(action)) return runRemoteScheduleAction(action, signal);

  const rows = await allSessionRows();
  signal?.throwIfAborted();
  if (action.action === 'message') {
    const sender = remoteEnvelopeSender(caller);
    return sendSessionMessage(null, (id, said) => sessionDirectEnvelope(sender, id, said, action), action, `session:${caller.sessionId}`, rows, signal);
  }
  return runTargetAction(caller, action, rows, signal);
}
