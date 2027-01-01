import { timelineFailure as fail } from './timeline-failure';
import { resourceLimitMessage } from '@gugu/core/cloud/resourceLimit';
import { platformModelIdFromOption } from '@shared/platform-model-id';
import { buildSessionPermissionOptions } from '@shared/session-permission-options';
import { customModelEffortCapability, customModelEfforts, customModelRefFromOption, customModelServedEntry, runtimeModelId } from '@gugu/session-core/models/custom-model';
import { createFailureLogFields } from './create-failure-log-fields';
import { catalogAllowsAutoReview } from '@gugu/session-core/acp/client';
import { readFileLinkLines } from '@gugu/core/shared/ui/fileLinkLines';
import { withLegacyTurnFiles } from './input-admission';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { canonicalPath } from '@gugu/session-core/files';
import { desc, eq, isNull, sql } from 'drizzle-orm';
import type { AgentProviderId } from '@gugu/session-plugins/agents';
import { DEFAULT_SESSION_VIEW } from '@shared/core/sessions/new-session-defaults';
import {
  NEW_SESSION_PERMISSION_MODE,
  PERMISSION_TIERS,
  type GuguPermissionMode,
} from '@gugu/session-core/acp';
import {
  type SessionpageAgentAuthState,
  type SessionpageHarnessOption,
  type SessionpagePermissionMode,
  type SessionpageSessionCreateLastUsed,
  type SessionpageSessionCreateModels,
  type SessionpageSessionCreateModelsRequest,
  type SessionpageSessionCreateOptions,
  type SessionpageSessionCreateRequest,
  type SessionpageSessionCreateResult,
  type SessionpageSessionView,
} from '@gugu/session-core/session-record/contract';
import { db } from '@main/db/client';
import { readProjects } from '@main/core/projects/operations/getProjects';
import { sessions, projects } from '@main/db/schema';
import {
  agentOffersSessionView,
  agentSupportsPermissionMode,
  type AgentPayload,
} from '@shared/core/agents/agent-payload';
import { creationFastGroup } from '@shared/core/agents/create-fast-mode';
import { platformCreationFastGroup } from '../agents/platform-fast-mode';
import { platformEffortFacts, resolveCreateEfforts } from '@shared/core/agents/create-efforts';
import { SESSION_VIEWS, sessionRuntimeOfView, sessionpageLegOfView } from '@shared/core/sessions/sessions';
import { buildInitialSessionDocument } from '@shared/core/sessions/initial-session-document';
import type { CreateSessionParams } from '@shared/core/sessions/create-session';
import {
  AgentInstallFailedError,
  describeAgentInstallFailure,
  describeHarnessRuntimeMissing,
  ensureAgentInstalled,
  HARNESS_RUNTIME_MISSING_CODE,
} from '@main/core/agents/ensure-agent-installed';
import { sessionPlatformModel } from '../sessions/platform-model-selection';
import { lastUsedFromSession } from './create-session-last-used';
import { classifyCreateFailure } from './create-failure';
import { launchCreatedSession } from './launch-created-session';
import { sessionRecordHarnessForProvider } from './locate';
import { clearStartFailure, recordStartFailure } from './start-failures';

/**
 * 手机在**这台机器上**开一条新会话。
 *
 * ⚠️ 这是手机端第一条会真正拉起进程的通道。在它之前,手机只能读、只能往已存在的会话里说话;
 * 从这里开始,一次点击会在 owner 的机器上建仓外目录之外的东西、起一个 agent 进程。所以:
 *
 *   · **一个定义,两个入口**(owner 2026-09-15:「手机端和电脑端要两套维护,没必要」)。
 *     一次创建有哪几维(展示 / 权限档 / 模型 / 推理档 / 第一句话)只在
 *     `@shared/core/sessions/initial-session-document` 那一份输入类型里;桌面 composer 与
 *     这里都把各自的选择交给同一个 `buildInitialSessionDocument`,产出的文档走同一条
 *     `prepareCreateSession → commitCreateSession → finalizeCreateSession → provisionWorkspace` 管线落成会话行。
 *     可选项也用桌面同一组判定:展示看 `agentOffersSessionView`,权限档看 `agentSupportsPermissionMode`,
 *     模型/推理档走 `listLocalModels`(与 session_list_models 同一份目录)。
 *     ❌ 不在这里另拼一条会话行(以前用 attachAgentToSession 手拼过一份 —— 那就是第二个创建器,
 *     权限档/推理档/展示三维在那份里根本没有位置,手机端于是「只能选 harness」)。
 *   · **工作区不让手机选**:任务就跑在项目自己的工作树里(`workspace-config.ts` 的注释写着
 *     产品从不开 worktree、也不建任务分支)。
 *   · **空提示词不建**:一条没有开场白的会话建出来就是个空壳,而它已经占了一个 agent 进程。
 */

type CreateSessionFailure = { code: string; message: string };
type CreateSessionResult<T> = { ok: true; value: T } | { ok: false; error: CreateSessionFailure };

/**
 * 起这家 agent 的路上失败。原文是「模块解析不到」时(这台机器上的咕咕缺适配器,#6264),
 * 发起方拿到的是一句能照做的人话和它自己的错误码,❌ 不是 `Cannot find module …` 加一整段 require 栈;
 * 日志仅保留固定原因码。其余原因照旧逐字回传。
 */
function failStart(code: string, detail: string, provider: string, platformModel = false): CreateSessionResult<never> {
  const classified = classifyCreateFailure(code, detail, { platformModel });
  if (classified === HARNESS_RUNTIME_MISSING_CODE) {
    return fail(HARNESS_RUNTIME_MISSING_CODE, describeHarnessRuntimeMissing(provider));
  }
  return fail(classified, detail);
}

/** Keep host prose and request data out of the common creation log boundary. */
function logCreateFailure(code: string, retry = false): void {
  void import('@main/lib/logger').then(({ log }) =>
    log.warn(createFailureLogFields(code, retry), '在这台机器上建会话/起会话失败'),
  );
}

/*
 * ⚠️ **用时再取**,❌ 不在模块顶层 import。
 * `agents/controller` 会把 secrets / electron 那一整片依赖图一起拖进来,而这个文件挂在
 * 设备 RPC 上 —— 顶层 import 的后果是:凡是加载设备 RPC 的地方(包括它自己的单测)都得先
 * 把 electron 的 safeStorage 备齐,否则模块加载期就炸(实测 `No "safeStorage" export is
 * defined on the "electron" mock`,报的是加载失败,看着像测试写错了)。
 * 这些函数都只在人点开新建页之后才跑,晚一点点取毫无代价。
 */
async function agentPayloads(): Promise<AgentPayload[]> {
  const { agentsController } = await import('@main/core/agents/controller');
  return agentsController.list();
}

/** 这家给哪几种展示 —— 桌面新建面同一份判定;通用在前(手机看会话看的正是聊天腿的结构化记录)。 */
function offeredSessionViews(agent: AgentPayload): SessionpageSessionView[] {
  return (['general', 'code'] as const).filter((view) => agentOffersSessionView(agent.capabilities, view));
}

/**
 * 这家声明过的咕咕权限档,从严到松 —— 桌面新建面同一份判定(按腿);没声明就空,界面不摆。
 * 手机这一格按 harness 列、不分展示 ⇒ 只列它给的**每一种**展示都兑现得了的档(antigravity 的只读只在聊天面板腿,
 * 两种展示都给 ⇒ 不列),选了也不会在建会话时被那一腿拒掉。
 */
function declaredPermissionModes(agent: AgentPayload): SessionpagePermissionMode[] {
  const legs = offeredSessionViews(agent).map(sessionpageLegOfView);
  // 规划由 `/plan` 进出,不在新建时的档位里。
  return PERMISSION_TIERS.filter((mode) => mode !== 'ai-review' && (mode !== 'plan' || agent.id === 'mimocode') && (
    legs.length === 0
      ? agentSupportsPermissionMode(agent.capabilities, mode)
      : legs.every((leg) => agentSupportsPermissionMode(agent.capabilities, mode, leg))));
}

/**
 * 那台机器上可选的 harness。
 *
 * 走的是桌面 composer 用的**同一个** `agents.list` —— ❌ 不在这里另算一份「装没装」:
 * 两处各算一次,手机和桌面迟早会对同一台机器给出不同答案。
 * 状态**原样带过去**(`available` / `missing` / `error`);不能用的也照报,❌ 不静默过滤。
 */
export async function harnessOptions(): Promise<SessionpageHarnessOption[]> {
  const payloads = await agentPayloads();
  return payloads.map((agent) => {
    const sessionViews = offeredSessionViews(agent);
    return {
      id: agent.id,
      name: agent.name,
      status: agent.status,
      reading: agent.reading,
      // A chat session is read from gugu's own journal when the agent keeps no record gugu reads (`opensOnJournal`).
      watchable: sessionRecordHarnessForProvider(agent.id) !== null || sessionViews.includes('general'),
      sessionViews,
      permissionModes: declaredPermissionModes(agent),
      sandbox: agent.capabilities.sandbox === true,
    };
  });
}

export async function createOptions(): Promise<CreateSessionResult<SessionpageSessionCreateOptions>> {
  try {
    const projects = readProjects().map(({ id, name, path }) => ({ id, name, path }));
    /*
     * 最近用过的项目排最前 —— 手机端默认选第一个,而人多半是想接着刚才那个项目干。
     * 真机实测按建表顺序排时,第一个永远是内置的「任务工作区」(id 固定、最早建),
     * 于是默认落进一个空目录;人得先点开胶囊换项目,而他上一条会话明明就在「验收工作区」。
     * 「最近」= 该项目下会话最后一次交互(没有就取更新时间);一条会话都没有的排最后。
     */
    const recent = await db
      .select({
        projectId: sessions.projectId,
        last: sql<string | null>`max(coalesce(${sessions.lastInteractedAt}, ${sessions.updatedAt}))`,
      })
      .from(sessions)
      .groupBy(sessions.projectId)
      .all();
    const lastUsed = new Map(recent.map((r) => [r.projectId, r.last ?? '']));
    projects.sort((a, b) => (lastUsed.get(b.id) ?? '').localeCompare(lastUsed.get(a.id) ?? ''));
    return {
      ok: true,
      value: { projects, harnesses: await harnessOptions(), supportsExpert: true, lastUsed: await lastUsedCreateSelection() },
    };
  } catch (error) {
    return fail('create_options_failed', (error as Error)?.message ?? String(error));
  }
}

/**
 * 这台机器上最近一次**新建**的会话用的那一套(按建立时间从新往旧找第一条算数的,见 `lastUsedFromSession`)。
 * 桌面开的、手机开的都在这张表里,所以两端沿用的是同一份「上次」。
 */
async function lastUsedCreateSelection(): Promise<SessionpageSessionCreateLastUsed | null> {
  const rows = await db
    .select({
      id: sessions.id,
      projectId: sessions.projectId,
      provider: sessions.provider,
      config: sessions.config,
      parentSessionId: sessions.parentSessionId,
    })
    .from(sessions)
    .where(isNull(sessions.parentSessionId))
    .orderBy(desc(sessions.createdAt))
    .all();
  for (const row of rows) {
    if (!lastUsedFromSession(row, undefined)) continue;
    return lastUsedFromSession(row, await sessionPlatformModel(row.id));
  }
  return null;
}

async function findAgent(harness: string): Promise<AgentPayload | null> {
  return (await agentPayloads()).find((agent) => agent.id === harness) ?? null;
}

/**
 * 请求没说展示就走通用(这家不给通用就取它给的第一种);说了就必须在它给的里面。
 * 「终端」开关只管终端入口显不显示,❌ 决定新任务的展示(owner 10-28:开着也默认通用,终端是会话里多一个页签)。
 */
async function resolveSessionView(
  agent: AgentPayload,
  requested: SessionpageSessionView | undefined,
): Promise<{ ok: true; view: SessionpageSessionView } | { ok: false; message: string }> {
  const offered = offeredSessionViews(agent);
  if (offered.length === 0) return { ok: false, message: `${agent.id} 在这台机器上一种展示都接不通` };
  if (!requested) return { ok: true, view: offered.includes(DEFAULT_SESSION_VIEW) ? DEFAULT_SESSION_VIEW : offered[0]! };
  if (!SESSION_VIEWS.includes(requested) || !offered.includes(requested)) {
    return { ok: false, message: `${agent.id} 不提供「${requested}」这种展示` };
  }
  return { ok: true, view: requested };
}

/**
 * 选定 harness × 展示 在这台机器上能跑哪些模型 —— 走 `session_list_models` **同一条**目录路
 * (`listLocalModels`),两组并一份、同一套 `platform:` 编码。❌ 不另算:桌面下拉、agent 的
 * session_list_models、手机新建页三处对同一台机器必须给出同一份清单。
 */
/** 读不出来一律 `unknown`(维持这家自家默认),与渲染层 useHarnessModelCredential 同一条退化。 */
async function readSelectedCredential(
  providerId: string,
  modelId: string,
): Promise<'credentialed' | 'uncredentialed' | 'unknown'> {
  try {
    const { getAgentConfigRuntimeClient } = await import('@main/core/agent-config/runtime-process/host');
    const runtime = await getAgentConfigRuntimeClient();
    const result = await runtime.modelCredential({ providerId, modelId });
    return result.success ? result.data : 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * 这家在这台机器上登没登(#6264)—— 与桌面「账号」那一行同一个读数(worker 的 refreshAuthStatus,
 * 跑会话会用的那份 CLI 与配置根)。模型目录探针答不了这件事:codex 经 app-server 没登录也列得出自家目录。
 * 读不出一律 `unknown`(界面维持原判断)。
 */
async function readHarnessAuth(
  providerId: string,
  readAuth: CreateModelsDeps['readAuth']
): Promise<{ state: SessionpageAgentAuthState; expired: boolean }> {
  try {
    const reading = await readAuth(providerId);
    if (!reading) return { state: 'unknown', expired: false };
    const state: SessionpageAgentAuthState =
      reading.kind === 'authenticated' ? 'signed-in' : reading.kind === 'unauthenticated' ? 'signed-out' : 'unknown';
    // #6264 登录已失效:凭据文件还在,但这家最近一次真用时被拒了 —— 界面说「重新登录」。
    return { state, expired: reading.kind === 'unauthenticated' && reading.reason === 'expired' };
  } catch {
    return { state: 'unknown', expired: false };
  }
}

interface CreateModelsDeps {
  /** 这家在这台机器上的登录读数(worker 的 refreshAuthStatus);读不出返回 null 或抛。 */
  readAuth: (
    providerId: string
  ) => Promise<{ kind: 'authenticated' | 'unauthenticated' | 'unknown'; reason?: 'expired' } | null>;
}

const defaultCreateModelsDeps: CreateModelsDeps = {
  readAuth: async (providerId) => (await import('@main/core/agent-config/runtime-process/host')).readAgentAuthStatus(providerId),
};

/**
 * Why Auto mode is off on the create menu (a message key). A gateway session's reviewer is the host's verdict: the native
 * login (signed out on a machine that only uses Gugu models) and the native reviewer say nothing about it, so only the
 * CLI version comes before the host's reason (#3940).
 *
 * An unknown CLI version is a reason only for a harness that declares a minimum version for Auto (`versionFloor`).
 * The host reads the version only for those; for any other harness it is never known, and "cannot confirm" would hide
 * the real answer (a Codex that does not offer `auto-review` reads as "eligibility could not be confirmed" forever).
 */
export function autoReviewOffReason(input: { cliVersion: string | undefined; versionFloor: boolean; versionTooOld: boolean;
  hostVerdict: boolean; hostReason: string | undefined; nativeReady: boolean; nativeReviewer: boolean }): string {
  if (input.versionFloor && !input.cliVersion) return 'taskConfig.reviewEligibilityUnknown';
  if (input.versionTooOld) return 'taskConfig.reviewVersionUnsupported';
  if (input.hostVerdict) return input.hostReason ?? 'taskConfig.reviewUnavailable';
  if (!input.nativeReady) return 'taskConfig.reviewEligibilityUnknown';
  return input.nativeReviewer ? 'taskConfig.reviewUnavailable' : 'taskConfig.reviewNativeUnavailable';
}

export async function createModels(
  request: SessionpageSessionCreateModelsRequest,
  deps: CreateModelsDeps = defaultCreateModelsDeps
): Promise<CreateSessionResult<SessionpageSessionCreateModels>> {
  try {
    const agent = await findAgent(request.harness);
    if (!agent) return fail('harness_not_found', `这台机器上没有 ${request.harness}`);
    const view = await resolveSessionView(agent, request.sessionView);
    if (!view.ok) return fail('session_view_rejected', view.message);
    const { listLocalModels, probeHarnessCatalogState } = await import('@main/core/agents/session-discovery');
    const requestedModel = request.model?.trim() || null;
    const platformId = requestedModel && platformModelIdFromOption(requestedModel);
    const customRef = customModelRefFromOption(requestedModel);
    const useRoutedCatalog = agent.capabilities?.effort?.kind === 'model-catalog' && Boolean(platformId || customRef);
    const [catalog, state] = await Promise.all([
      listLocalModels(request.harness, { transport: sessionRuntimeOfView(view.view) }),
      probeHarnessCatalogState(request.harness, sessionRuntimeOfView(view.view),
        useRoutedCatalog ? requestedModel ?? undefined : !platformId && !customRef ? runtimeModelId(requestedModel) : undefined),
    ]);
    // 表单上这个自家模型(点名的那个,否则这家的默认)在这台机器上跑不跑得动(#6264),与桌面同一个读数。
    const ownModel = !platformId && !customRef && requestedModel ? requestedModel : catalog.selected;
    const [selectedCredential, harnessAuth] = await Promise.all([
      ownModel ? readSelectedCredential(request.harness, ownModel) : Promise.resolve('unknown' as const),
      readHarnessAuth(request.harness, deps.readAuth),
    ]);
    // 推理档与桌面 composer 同一个 resolver:活目录 → 插件声明 → 按模型查静态表;平台模型再与该模型
    // 在目录里认的档取交集(#6447)。
    const platformModel = !!platformId;
    const customRecords = await (await import('@main/core/agents/custom-models')).listCustomModels();
    const reviewConnection = customRef ? customRecords.find(record => record.id === customRef.connectionId) : undefined;
    // Claude on a gateway (a Gugu model or a connection): the host's reviewer decides, the one the session launches with.
    const reviewRoute = platformModel ? 'platform' as const : customRef ? 'custom' as const : 'own' as const;
    const reviewer = await import('@main/core/agents/claude-reviewer');
    const customFacts = customRef && reviewConnection
      ? (await import('@main/core/agents/custom-models')).claudeReviewSessionFacts(reviewConnection, customRef.modelId) : undefined;
    const hostReview = request.harness === 'claude' && reviewRoute !== 'own'
      ? await reviewer.resolveHostClaudeReviewer({
        route: reviewRoute,
        mainModel: platformModel ? requestedModel!.replace(/^platform:/, '') : customRef?.modelId,
        platformModels: reviewer.platformReviewCandidates(catalog.models),
        connections: customRecords,
        ...(customFacts ? { session: customFacts } : {}),
      })
      : null;
    const customEntry = customRef && customModelServedEntry(reviewConnection?.models.find(({ id }) => id === customRef.modelId), reviewConnection, agent);
    const customEfforts = customRef ? customModelEfforts(customEntry ?? undefined, agent.capabilities?.effort) : null;
    const resolvedEfforts = customRef && !customEfforts ? null : resolveCreateEfforts({
      state,
      effortCapability: customModelEffortCapability(agent.capabilities?.effort, customEfforts),
      staticModelsCapability: agent.capabilities?.models,
      model: useRoutedCatalog ? requestedModel : (runtimeModelId(requestedModel) ?? catalog.selected),
      platformModel: customEfforts ? { reasoningEfforts: customEfforts } : platformEffortFacts(
        platformModel ? requestedModel : null,
        catalog.models.map((m) => ({ id: m.id, reasoningEfforts: m.reasoning_efforts ?? null })),
      ),
      leg: sessionpageLegOfView(view.view),
    });
    const fast = customRef ? null : platformModel
      ? await platformCreationFastGroup(request.harness, requestedModel!)
      : creationFastGroup(agent.capabilities, requestedModel ?? catalog.selected, state);
    // The CLI facts decide whether Auto mode is shown at all; the host's reviewer whether it can be picked.
    const reviewQualified = catalogAllowsAutoReview(agent.capabilities?.autoApprove?.modes, state, reviewRoute,
      runtimeModelId(requestedModel) ?? (state.kind === 'ready' ? state.selected : null), hostReview ? { ok: true } : undefined);
    const reviewAllowed = reviewQualified && hostReview?.ok !== false;
    const hostReviewer = hostReview?.ok ? hostReview.reviewer : undefined;
    const reviewByHaiku = hostReviewer?.kind === 'connection' && hostReviewer.byHaiku === true;
    const reviewReason = hostReview && !hostReview.ok ? reviewer.CLAUDE_REVIEW_REASON_KEYS[hostReview.reason] : undefined;
    const { cliVersion, permissionModes: native } = state.kind === 'ready' || state.kind === 'auth-required' ? state : {};
    const floor = agent.capabilities?.autoApprove?.modes?.['ai-review']?.reviewRequirements?.minimumCliVersion;
    const versionTooOld = cliVersion && floor && cliVersion.split('.').reduce((n, part) => n * 10000 + Number(part), 0) < floor.split('.').reduce((n, part) => n * 10000 + Number(part), 0);
    const permissionOptions = buildSessionPermissionOptions({
      modeMap: agent.capabilities?.autoApprove?.modes,
      native,
      structuralFullAccess: request.harness === 'grok',
      leg: sessionpageLegOfView(view.view),
      review: { allowed: reviewAllowed, byHaiku: reviewByHaiku,
        ...(hostReviewer ? { reviewer: { label: hostReviewer.label, kind: hostReviewer.kind } } : {}),
        reason: autoReviewOffReason({ cliVersion, versionFloor: !!floor, versionTooOld: !!versionTooOld, hostVerdict: hostReview !== null, hostReason: reviewReason,
          nativeReady: state.kind === 'ready', nativeReviewer: state.kind === 'ready' && state.reviewerAvailable === true }) },
    });
    return {
      ok: true,
      value: {
        ...(fast ? { fast } : {}),
        permissionOptions,
        customModels: customRecords,
        modelProtocols: agent.capabilities?.modelProtocols,
        customModel: agent.capabilities?.customModel,
        harness: catalog.harness_id,
        transport: catalog.transport,
        models: catalog.models.map((m) => ({
          id: m.id,
          name: m.name,
          ...(m.description ? { description: m.description } : {}),
          source: m.source,
          ...(m.subscription ? { subscription: true } : {}),
          ...(m.credit_multiplier !== undefined ? { credit_multiplier: m.credit_multiplier } : {}),
          ...(m.requires_membership ? { requires_membership: true } : {}),
          ...(m.hidden ? { hidden: true } : {}),
        })),
        selected: catalog.selected,
        ...(reviewQualified ? { autoReview: {
          model: requestedModel ?? (state.kind === 'ready' ? state.selected! : ''),
          ...(reviewReason ? { disabled: true, reason: reviewReason } : {}),
          ...(reviewByHaiku ? { reviewByHaiku: true } : {}),
          ...(hostReviewer ? { reviewer: { label: hostReviewer.label, kind: hostReviewer.kind } } : {}),
        } } : {}),
        efforts: Object.entries(resolvedEfforts?.options ?? {}).map(([id, option]) => ({
          id,
          name: option.name,
          ...(option.description ? { description: option.description } : {}),
        })),
        selectedEffort: resolvedEfforts?.defaultId ?? null,
        harnessState: catalog.harness_catalog.state,
        harnessReason: catalog.harness_catalog.reason ?? null,
        guguReason: catalog.gugu_catalog.available ? null : (catalog.gugu_catalog.reason ?? 'unavailable'),
        selectedCredential,
        harnessAuth: harnessAuth.state,
        ...(harnessAuth.expired ? { harnessAuthExpired: true } : {}),
      },
    };
  } catch (error) {
    return failStart('create_models_failed', (error as Error)?.message ?? String(error), request.harness);
  }
}

interface CreateSessionDeps {
  /** 这台机器上还没装所选 harness 时先装上;默认是云端 agent.create 用的**同一个** ensureAgentInstalled。 */
  ensureAgentInstalled: (provider: string, codexLeg?: ReturnType<typeof sessionpageLegOfView>) => Promise<void>;
}

/** Validate against the same harness/model effort catalog as the creation picker. */
export async function resolveCreateEffort(
  request: SessionpageSessionCreateModelsRequest & { effort?: string }
): Promise<CreateSessionResult<string | null>> {
  if (request.effort === undefined) return { ok: true, value: null };
  const effort = request.effort.trim();
  if (!effort) return fail('effort_rejected', 'Reasoning effort must not be empty');
  let options: { id: string }[];
  if (request.model?.trim().startsWith('platform:') || customModelRefFromOption(request.model?.trim())) {
    const catalog = await createModels(request);
    if (!catalog.ok) return catalog;
    options = catalog.value.efforts;
  } else {
    const { probeHarnessCatalogState } = await import('@main/core/agents/session-discovery');
    const view = request.sessionView ?? DEFAULT_SESSION_VIEW;
    const state = await probeHarnessCatalogState(request.harness, sessionRuntimeOfView(view), request.model?.trim() || undefined);
    if (state.kind !== 'ready') {
      return fail('effort_rejected', `Cannot verify ${request.harness} reasoning levels: ${state.kind}${state.kind === 'unavailable' ? `: ${state.reason}` : ''}`);
    }
    // The picker's list, not the probe's alone: a model the engine reports no levels for is offered the declared ones.
    const capabilities = (await findAgent(request.harness))?.capabilities;
    const resolved = resolveCreateEfforts({
      state,
      effortCapability: capabilities?.effort,
      staticModelsCapability: capabilities?.models,
      model: runtimeModelId(request.model?.trim()) ?? state.selected,
      platformModel: null,
      leg: sessionpageLegOfView(view),
    });
    options = Object.keys(resolved?.options ?? {}).map((id) => ({ id }));
  }
  if (!options.some((option) => option.id === effort)) {
    return fail('effort_rejected', `${request.harness} does not offer reasoning effort '${effort}' for ${runtimeModelId(request.model?.trim()) ?? 'its default model'}; available: ${options.map((option) => option.id).join(', ')}`);
  }
  return { ok: true, value: effort };
}

// 这个模块顶层只有类型 import,真依赖在它里面也是用时再取 —— 静态 import 不会把 electron 拖进单测。
/** The creation itself; the caller puts the new session's list row on it before answering. */
type CreatedSession = Omit<SessionpageSessionCreateResult, 'session'>;

const defaultCreateSessionDeps: CreateSessionDeps = { ensureAgentInstalled: async (provider, codexLeg) => {
  if (!codexLeg) return ensureAgentInstalled(provider);
  const { resolveLocalAgentRunContext } = await import('../agents/agent-run-context');
  await resolveLocalAgentRunContext(provider, { role: codexLeg, startRuntime: { preflightOnly: true } });
} };

export async function createSession(
  request: SessionpageSessionCreateRequest,
  deps: CreateSessionDeps = defaultCreateSessionDeps
): Promise<CreateSessionResult<CreatedSession>> {
  const result = await createSessionSteps(request, deps);
  if (!result.ok) logCreateFailure(result.error.code);
  return result;
}

async function rejectUndeclaredFast({ harness, sessionView, model }: SessionpageSessionCreateModelsRequest) {
  const modelId = model?.trim();
  if (!modelId) return fail('fast_rejected', 'Fast requires an explicit model');
  const fastCustom = customModelRefFromOption(modelId);
  if (fastCustom) {
    const { customModelFastAllowed } = await import('@main/core/agents/custom-models');
    if (!await customModelFastAllowed(harness, fastCustom)) {
      return fail('fast_rejected', 'This custom model does not declare Fast over an OpenAI Chat or Responses address');
    }
    return;
  }
  const catalog = await createModels({ harness, sessionView, model });
  if (!catalog.ok || catalog.value.fast?.model !== modelId) {
    return fail('fast_rejected', 'Cannot verify Fast for the selected model');
  }
}

function rejectedCreationPermission(request: SessionpageSessionCreateRequest, agent: AgentPayload, provider: AgentProviderId,
  runtime: ReturnType<typeof sessionRuntimeOfView>): CreateSessionResult<never> | undefined {
  if (
    request.permissionMode
    && !agentSupportsPermissionMode(agent.capabilities, request.permissionMode, runtime === 'pty' ? 'tui' : 'acp')
  ) {
    return fail('permission_mode_rejected', `${provider} 的${runtime === 'pty' ? '编程' : '通用'}展示没有「${request.permissionMode}」这一档`);
  }
}

function creationInstallFailure(provider: AgentProviderId, error: unknown): CreateSessionResult<never> {
  // 装法那边已经翻成人话(AgentInstallFailedError);别的异常(探测失败之类)也套同一句开头,
  // 发起方看到的永远是「在那台机器上装 X 失败:原因」,❌ 不是一个裸错误码。
  const message = error instanceof AgentInstallFailedError
    ? error.message
    : describeAgentInstallFailure(provider, error instanceof Error ? error : new Error(String(error)));
  return fail('harness_install_failed', message);
}

/**
 * The first turn the request names: its words with the links of its files (`fileLinkLines`), and what titles the session
 * (the words, else its files' names).
 */
function requestedFirstTurn(request: SessionpageSessionCreateRequest): CreateSessionResult<{ prompt: string; words: string; fileNames: string[]; titleSource: string }> {
  const prompt = withLegacyTurnFiles(request.prompt, (request as { files?: unknown }).files).trim();
  if (request.fileNames !== undefined && (!Array.isArray(request.fileNames)
    || request.fileNames.some(name => typeof name !== 'string' || !name.trim()))) return fail('invalid_request', 'Invalid first-turn file names');
  const linked = readFileLinkLines(prompt);
  const fileNames = request.fileNames ?? linked.files.map(file => file.name);
  if (request.resident === true) {
    if (prompt || fileNames.length || request.initialMessageId || request.taskChatId || typeof request.title !== 'string' || !request.title.trim()) {
      return fail('invalid_request', 'A resident requires a name and no first turn');
    }
  } else if (!prompt && !fileNames.length) return fail('prompt_empty', '要开一条会话,总得先有一句话');
  return { ok: true, value: { prompt, words: linked.text, fileNames, titleSource: linked.text || fileNames.join(' ') } };
}

async function createSessionSteps(
  request: SessionpageSessionCreateRequest,
  deps: CreateSessionDeps
): Promise<CreateSessionResult<CreatedSession>> {
  if (request.expertId !== undefined && (typeof request.expertId !== 'string' || !request.expertId.trim() || request.expertId.startsWith('market:'))) {
    return fail('invalid_request', 'An expert must be installed on the account before creating an agent');
  }
  const firstTurn = requestedFirstTurn(request);
  if (!firstTurn.ok) return firstTurn;
  const { prompt, words, fileNames, titleSource } = firstTurn.value;
  // The first turn is sent by the caller once the session and its agent's DM exist (`fileNames`).
  const firstTurnLater = !!request.fileNames?.length;

  // Only a folder (the phone's new task: the folder decides the computer, #4475): its project is the one that folder is in.
  const folderProject = !request.projectId?.trim() && !request.projectPath?.trim() && request.cwd?.trim()
    ? await projectOfFolder(request.cwd) : null;
  if (folderProject && !folderProject.ok) return folderProject;
  const resolved = await resolveProjectWorkspace({ projectId: folderProject?.value ?? request.projectId, projectPath: request.projectPath });
  if (!resolved.ok) return resolved;
  const { projectId } = resolved.value;
  const folder = request.cwd?.trim() ? await resolveProjectFolderWorkspace(projectId, request.cwd) : null;
  if (folder && !folder.ok) return folder;
  const workspaceId = folder ? folder.value : resolved.value.repositoryWorkspaceId;

  // ── 先把四维选择全部解析完,一维不对就在这里拒 —— 此时什么都还没建,❌ 不留空壳会话 ──
  const agent = await findAgent(request.harness);
  if (!agent) return fail('harness_not_found', `这台机器上没有 ${request.harness}`);
  const provider = agent.id as AgentProviderId;
  const view = await resolveSessionView(agent, request.sessionView);
  if (!view.ok) return fail('session_view_rejected', view.message);
  return configure(agent, view.view);

  async function configure(agent: AgentPayload, sessionView: SessionpageSessionView): Promise<CreateSessionResult<CreatedSession>> {
    const runtime = sessionRuntimeOfView(sessionView);

    const permissionError = rejectedCreationPermission(request, agent, provider, runtime);
    if (permissionError) return permissionError;
    // 桌面 composer 的默认档由它的状态 hook 定(上次用过的 / 该面的默认);手机不给就按「可改文件」——
    // 与 permissionModeFromAutoApprove(false) 同一个答案:那是「改之前问我」,不是只读。
    const permissionMode: GuguPermissionMode = request.permissionMode ?? NEW_SESSION_PERMISSION_MODE;

    /*
     * 这台机器上还没装这家:当场装上再往下走(#6264 product spec 第 6 条 —— 刚装好的咕咕 server
     * 上一个 agent 都没有,发起方看不到、也替不了那台机器点「安装」)。两种展示都要:下面建任务那一步
     * (prepareCreateSession 的引擎闸)对聊天腿和终端腿一视同仁,没装就报 harness-unavailable。
     * 放在建任务之前:装失败时库里一行都还没写,❌ 不留一条起不来的空壳会话。
     */
    if (provider === 'codex' || agent.status !== 'available') {
      try {
        await deps.ensureAgentInstalled(provider, provider === 'codex' ? sessionpageLegOfView(sessionView) : undefined);
      } catch (error) {
        return creationInstallFailure(provider, error);
      }
    }

    // Validate the selected model against the spawn catalog for this runtime.
    let model: string | null = null;
    let platformModel: { modelId: string } | null | undefined;
    const requestedPlatform = request.model?.trim().startsWith('platform:') === true;
    if (request.model?.trim()) {
      try {
        const { resolveCreateModelChoice } = await import('@main/core/sessions/spawn-model-selection');
        // 手机是从 createModels 给的两组里**点**出来的,解释规则见 resolveCreateModelChoice。
        const choice = await resolveCreateModelChoice(provider, runtime, request.model);
        if (choice) ({ model, platformModel } = choice);
      } catch (error) {
        return failStart('model_rejected', (error as Error)?.message ?? String(error), provider, requestedPlatform);
      }
    }
    const selected = { ...request, sessionView, model: model ?? request.model };
    const resolvedEffort = await resolveCreateEffort(selected);
    if (!resolvedEffort.ok) return resolvedEffort;
    const effort = resolvedEffort.value;
    if (request.fastMode !== undefined && typeof request.fastMode !== 'boolean') return fail('fast_rejected', 'Fast mode must be a boolean');
    if (request.fastMode) {
      const fastError = await rejectUndeclaredFast(selected);
      if (fastError) return fastError;
    }

    return commit();

    async function commit(): Promise<CreateSessionResult<CreatedSession>> {
      // Keep creation dependencies lazy for the session page's option and model queries.
      const [{ randomSessionName }, createSessionOps, { sessionService }] = await Promise.all([
        import('@shared/core/sessions/random-session-name'),
        import('@main/core/sessions/operations/createSession'),
        import('@main/core/sessions/session-service'),
      ]);

      // 派任务(gugu-dev#181):第一句是一条真的咕咕消息(那张卡),要稳定 id —— 与桌面 use-create-session-callback 同。
      // 不派任务时首句用发起方铸的 id(#2296):手机画的乐观首句与待发行、原生消息是同一个身份。
      const agentCardChatId = request.taskChatId?.trim() || undefined;
      const title = request.title?.trim();
      const agentCardMessageId = agentCardChatId && !firstTurnLater ? randomUUID() : undefined;
      const sessionId = randomUUID();
      // 与桌面 composer 同一个翻译点。首轮内容的投递方式跟着腿走:聊天腿把第一句放进 ACP 启动队列,
      // 终端腿放进 initialPrompt(与 use-create-session-callback 对 startup-capable provider 的做法同)。
      const initialSession = {
        ...buildInitialSessionDocument({
          id: sessionId,
          provider,
          sessionView,
          prompt: words,
          attachmentNames: fileNames,
          permissionMode,
          model,
          effort,
          ...(request.fastMode !== undefined ? { fastMode: request.fastMode } : {}),
          sandbox: request.sandbox,
          ...(platformModel !== undefined ? { platformModel } : {}),
          startupOrigin: 'session-page',
        }),
        ...(title ? { title } : {}),
        ...initialDelivery(request.resident === true, firstTurnLater, runtime, prompt),
        ...(agentCardChatId ? { taskChatId: agentCardChatId, ...(agentCardMessageId ? { initialMessageId: agentCardMessageId } : {}) } : request.initialMessageId ? { initialMessageId: request.initialMessageId } : {}),
      };
      const params: CreateSessionParams = {
        projectId,
        sessionConfig: { version: '1', name: randomSessionName(), initialSession },
        workspaceConfig: { version: '2', workspace: { kind: 'repository-instance', workspaceId } },
        ...(request.expertId ? { birthExpert: { expertId: request.expertId } } : {}),
        // 派的任务进群坐任务座位(不发入群提示),与桌面派任务同一口径。
        ...(request.chatId ? { birthGroup: { chatId: request.chatId, asTask: Boolean(agentCardChatId) } } : {}),
      };

      const prepared = await createSessionOps.prepareCreateSession(params, provider === 'codex');
      if (!prepared.success) return failStart('create_task_failed', resourceLimitMessage(prepared.error) ?? JSON.stringify(prepared.error), provider, requestedPlatform);

      const convRow = db.transaction(tx => createSessionOps.commitCreateSession(prepared.data, tx));
      createSessionOps.finalizeCreateSession(prepared.data, convRow);

      const value: CreatedSession = {
        conversationId: sessionId,
        projectId,
        title: initialSession.title ?? titleSource.slice(0, 60),
        ...(agentCardMessageId ? { taskMessageId: agentCardMessageId } : {}),
      };

      // ── 从这里起会话行已经写下了:再失败也 ❌ 回一个错误让发起方留在新建页 —— 那会留下一条点不开的死行
      //    (#6264 走查实测:侧栏一行灰字、红点,点不动)。改为照常进这条会话:第一句话在转录里,
      //    失败原因是其后的一行、可以再试一次(spec session-always-openable)。原因码记在这台机器上,
      //    另一台桌面、另一天打开它也看得到;日志只记固定原因码。
      const [launched, admitted] = await Promise.all([
        launchCreatedSession({
          sessionId, projectId, runtime, launchWorkspace: () => sessionService.provisionWorkspace(sessionId),
        }),
        // Created in a chat: the engine starts while the chat answers; a refusal takes the creation back whole.
        createSessionOps.creationAdmitted(prepared.data),
      ]);
      function creationRefusal() {
        if (!admitted.success) return resourceLimitMessage(admitted.error) ?? JSON.stringify(admitted.error);
        if (!launched.ok && launched.code === 'session_start_failed') return resourceLimitMessage(launched.detail);
        return null;
      }
      const refusal = creationRefusal();
      if (refusal) {
        const { withdrawRefusedCreation } = await import('@main/core/sessions/session-birth-identity');
        await withdrawRefusedCreation(projectId, sessionId);
        return failStart('create_task_failed', refusal, provider, requestedPlatform);
      }
      if (!launched.ok) {
        const code = classifyCreateFailure(launched.code, launched.detail, { platformModel: requestedPlatform });
        logCreateFailure(code);
        recordStartFailure(sessionId, code);
        return { ok: true, value: { ...value, startFailure: code } };
      }
      return { ok: true, value };
    }
  }
}

/**
 * 「再试一次」:把一条还没真正开起来的会话再起一次,第一句话照常投递。
 * 已经起过的(有 provider 会话 id)什么都不做 —— 重复点、两端同时点都无害。
 */
export async function startSession(sessionId: string): Promise<CreateSessionResult<{ started: true }>> {
  const [row] = await db.select().from(sessions).where(eq(sessions.id, sessionId)).limit(1);
  if (!row) return fail('session_not_found', `这台机器上没有会话 ${sessionId}`);
  if (row.providerSessionId?.trim()) {
    clearStartFailure(sessionId);
    return { ok: true, value: { started: true } };
  }
  const [{ mapSessionRowToSession }, { sessionService }] = await Promise.all([
    import('@main/core/sessions/utils'),
    import('@main/core/sessions/session-service'),
  ]);
  const session = mapSessionRowToSession(row);
  // ACP: the creation turns are already pending rows; retrying is session-life's explicit start (its LifeView
  // carries the outcome and any failure).
  if (session.runtime === 'acp') {
    const { sessionLife } = await import('@main/core/sessions/session-life');
    sessionLife().start(sessionId, 'retry');
    clearStartFailure(sessionId);
    return { ok: true, value: { started: true } };
  }
  const runtime = 'pty';
  const platformModel = (await sessionPlatformModel(sessionId).catch(() => null)) != null;
  const launched = await launchCreatedSession({
    sessionId,
    projectId: row.projectId,
    runtime,
    launchWorkspace: async () => ({ success: true, data: await sessionService.ensureSessionMounted(row.id) }),
  });
  if (!launched.ok) {
    const code = classifyCreateFailure(launched.code, launched.detail, { platformModel });
    logCreateFailure(code, true);
    recordStartFailure(sessionId, code);
    return fail(code, launched.detail);
  }
  clearStartFailure(sessionId);
  return { ok: true, value: { started: true } };
}

/**
 * 发起方给的项目(id 或这台机器上的目录)→ 这台机器上的项目 id 与它的根工作区。
 * 远端建会话与远端建「已安排」(#6264)共用这一步:只给了目录就按远端建 agent 同一条规则找 / 登记项目,
 * 没打开过就先打开一次(与桌面上「选了文件夹就开项目」同一步)。
 */
export async function resolveProjectWorkspace(input: {
  projectId?: string | null;
  projectPath?: string | null;
}): Promise<CreateSessionResult<{ projectId: string; repositoryWorkspaceId: string }>> {
  let projectId = input.projectId?.trim() || null;
  if (!projectId) {
    try {
      const { resolveAgentSessionProject } = await import(
        '@main/core/projects/operations/resolve-agent-session-project'
      );
      projectId = (await resolveAgentSessionProject(expandHome(input.projectPath ?? ''))).id;
    } catch (error) {
      return fail('project_not_found', (error as Error)?.message ?? String(error));
    }
  }
  const { openProject } = await import('@main/core/projects/operations/openProject');
  const opened = await openProject(projectId);
  if (!opened.success) {
    return fail('project_open_failed', `无法打开项目:${JSON.stringify(opened.error)}`);
  }
  const [project] = await db
    .select({ id: projects.id, repositoryWorkspaceId: projects.repositoryWorkspaceId })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!project) return fail('project_not_found', `这台机器上没有项目 ${projectId}`);
  // 项目根工作区就是任务要跑的地方(刚打开的项目以打开的回执为准)。取不到就如实报,
  // ❌ 不替它编一个工作区:编出来的路径会让 agent 跑在一个谁都没想到的目录里。
  const repositoryWorkspaceId = opened.data.repositoryWorkspaceId ?? project.repositoryWorkspaceId;
  if (!repositoryWorkspaceId) {
    return fail('project_not_open', '该项目尚未在该设备上打开过,请先在该设备上打开一次');
  }
  return { ok: true, value: { projectId, repositoryWorkspaceId } };
}

/**
 * The project a folder of this machine is in: the one it is the root of, or the one it is attached to. None ⇒ said, ❌ the
 * task workspace in its place (the session would start somewhere the person did not pick).
 */
async function projectOfFolder(cwd: string): Promise<CreateSessionResult<string>> {
  const target = expandHome(cwd);
  if (!isAbsolute(target)) return fail('folder_not_in_project', `文件夹要给绝对路径:${cwd}`);
  const { getLocalProjectByPath } = await import('@main/core/projects/operations/getProjects');
  const { getProjectOwningAttachedFolder } = await import('@main/core/projects/operations/project-folders');
  const project = (await getLocalProjectByPath(target)) ?? (await getProjectOwningAttachedFolder(target));
  if (!project) return fail('folder_not_in_project', `${cwd} 不在这台机器的任何项目里`);
  return { ok: true, value: project.id };
}

/**
 * 「在项目的哪个文件夹里开工」(手机新任务:点项目文件夹卡开工)→ 那个文件夹的工作区。只认这个项目的文件夹
 * (根目录或挂上的),❌ 不替它登记一个新文件夹:不是的就说出来,会话一行都不写。
 */
async function resolveProjectFolderWorkspace(projectId: string, cwd: string): Promise<CreateSessionResult<string>> {
  const target = expandHome(cwd);
  if (!isAbsolute(target)) return fail('folder_not_in_project', `文件夹要给绝对路径:${cwd}`);
  const { listProjectFolderRefs } = await import('@main/core/projects/operations/project-folders');
  const folders = await listProjectFolderRefs(projectId);
  if (!folders) return fail('project_not_found', `这台机器上没有项目 ${projectId}`);
  const canonical = canonicalPath(target);
  const folder = folders.find((candidate) => candidate.path === canonical);
  if (!folder) return fail('folder_not_in_project', `${cwd} 不是这个项目的文件夹`);
  return { ok: true, value: folder.workspaceId };
}

/** `~` / `~/x` → 这台机器上的家目录(远端传来的路径按那台机器解释)。 */
function expandHome(path: string): string {
  const trimmed = path.trim();
  if (trimmed === '~') return homedir();
  if (trimmed.startsWith('~/')) return join(homedir(), trimmed.slice(2));
  return trimmed;
}

function initialDelivery(resident: boolean, later: boolean, runtime: ReturnType<typeof sessionRuntimeOfView>, prompt: string) {
  if (resident) return { origin: { kind: 'resident' as const } };
  if (later) return {};
  return runtime === 'acp' ? { initialQueue: [{ text: prompt, origin: 'manual' as const }] } : { initialPrompt: prompt };
}
