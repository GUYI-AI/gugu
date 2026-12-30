import { isDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { pluginRegistry, type AgentProviderId } from '@gugu/session-plugins/agents';
import type { GuguPermissionMode } from '@gugu/session-core/acp';
import type { sessions } from '@main/db/schema';
import type { LinkedIssue } from '@shared/core/linked-issue';
import type { SessionConfig } from '@shared/core/sessions/session-config';
import { birthExpertConfig, birthGroupConfig, type BirthExpert, type BirthGroup } from '@shared/core/sessions/create-session';
import type {
  SessionOrigin,
  SessionRuntime,
  InitialQueuePrompt,
} from '@shared/core/sessions/sessions';
import {
  firstUtteranceOf,
  initialAgentStatus,
  initialAgentStatusDetail,
  type SessionCreationFacts,
} from '@shared/core/sessions/initial-agent-status';

type SessionInsert = typeof sessions.$inferInsert;

/** Chat-create persists the user's raw text; delivery XML is transient startup input only. */
export function assertNoDeliveryEnvelopeInPersistedText(value: string | undefined, field: string): void {
  if (value !== undefined && isDeliveryEnvelope(value)) {
    throw new Error(`chat-create ${field} must not persist a delivery envelope`);
  }
}

/**
 * Where a session came from, when it did not come from a person: a session here, one on another machine, an App. The host
 * works these out itself; they are not part of what a client can ask for (`CreateSessionParams`), so no page can claim
 * an ancestry. An App is not a session, so it has its own field instead of borrowing a session's id; none set = a person.
 */
export type InternalSessionRelations = Pick<BuildSessionRowInput,
  'parentSessionId' | 'parentRemote' | 'spawnedBySessionId' | 'spawnedByExtensionId' | 'spawnedByRemote' | 'activitySourceLinks'>;

type BuildSessionRowInput = {
  id: string;
  projectId: string;
  /** 这条会话在哪个工作区里干活。 */
  workspaceId: string;
  linkedIssue?: LinkedIssue;
  automationRunId?: string;
  provider: AgentProviderId;
  runtime: SessionRuntime;
  /**
   * 这条会话是怎么来的。**分叉与导入必须显式说**;新建可以不写 —— 见下面 firstUtterance 的口径。
   */
  origin?: SessionOrigin;
  /** Durable session permission mode: every session records one. */
  permissionMode: GuguPermissionMode;
  model?: string;
  effort?: string;
  fastMode?: boolean;
  contextChoice?: SessionConfig['contextChoice'];
  /** 资源库 → MCP:新建时带上的那几台(名字)。 */
  libraryMcp?: readonly string[];
  /**
   * 首轮的**投递载荷**(pty 走 initialPrompt,acp 走 initialQueue)。它带着第一句话时,
   * 那就是这一轮的内容;它是空的(首轮改走普通消息投递)时,首轮由 `origin.firstUtterance` 说出来。
   * 两者都空 = 参数错误(见下面的闸)。
   */
  initialPrompt?: string;
  initialQueue?: InitialQueuePrompt[];
  startupOrigin?: 'chat-page' | 'session-page';
  initialMessageId?: string;
  taskChatId?: string;
  /** #2599 the group it was created in and joins at its identity's first mint: where it lives. */
  birthGroup?: BirthGroup;
  /** The expert its agent is born carrying, put on at its identity's first mint. */
  birthExpert?: BirthExpert;
  /** Required: the task's one name (session-name.ts). ❌ Never derived from the first prompt. */
  agentDisplayName: string;
  /** The identity bound before this row was written (a creation in a chat). */
  agentUserId?: string;
  parentSessionId?: string | null;
  /** 父会话在别的机器上(config `parentRemote`);与 parentConversationId 一起由 `storedParent` 给出。 */
  parentRemote?: { deviceId: string; sessionId: string };
  spawnedBySessionId?: string | null;
  /**
   * 起这条会话的扩展 id（#2374 `agents:control`）。发起者**不是一条会话**,所以它与上面
   * 那个字段并列而不是复用 —— 借一条别的会话 id 去满足类型,就等于往会话图里写了个假发起者,
   * 而这个字段存在的全部意义就是防这件事。两个都空 = 人起的。
   */
  spawnedByExtensionId?: string | null;
  /** 由另一台机器上的会话派出来的(config `spawnedByRemote`);本机的两个外键装不下它。 */
  spawnedByRemote?: { deviceId: string; sessionId: string; agentUserId?: string; name?: string };
  /** The chat messages this session's work answers (`source_link`). */
  activitySourceLinks?: string[];
  /** It runs in the sandbox: decided once, when it is created (`sandboxAtBirth`). */
  sandbox?: true;
  /**
   * 这一行落库时是否**已经认领了首次启动**。
   * 落库后立刻自己 spawn 的路径(attachAgentToSession)认领 = 写下 session_id;
   * 把首启交给 hydrateSession 的路径(createSession)留 null —— `sessionId === null`
   * 正是 hydrate 判定「首次启动」的那把尺子,两条路的取值不同不是漂移。
   */
  claimsFirstSpawn: boolean;
  /**
   * spec session-fork-share:要分叉的来源 provider 会话 id。
   * pty 那条在 spawn 时当场用掉(`--resume <src> --fork-session`),不落库;
   * ACP 那条**必须落库** —— 它的首启是懒的(hydrateSession),创建这一刻还没有连接可用。
   */
  forkFromProviderSessionId?: string;
};

function providerSessionIdAtBirth(input: BuildSessionRowInput): string | null {
  if (input.origin?.kind === 'import') return input.origin.providerSessionId;
  if (input.runtime === 'acp') return null;
  return input.claimsFirstSpawn ? input.id : null;
}

/**
 * 会话行只在这里构造 —— 两条创建路径(任务的第一个会话 / 往已有任务里再放一个 agent)
 * 曾经各抄一份,于是 config、出生状态、session_id 三处各自漂移。
 *
 * 闸也在这里:新建不带首轮 **当场抛**。它是第二道 —— 第一道是「够不着」(这个函数不在
 * RPC 面上,attachAgentToSession 已从 sessionController 摘掉)。够不着的东西不必拦,
 * 但内部调用方还是会写错,所以留一道会响的闸。
 */
export function buildSessionRow(input: BuildSessionRowInput): SessionInsert {
  const initialPrompt = input.initialPrompt?.trim();
  const initialQueue = input.initialQueue?.filter((prompt) => prompt.text.trim());
  const agentDisplayName = input.agentDisplayName.trim();
  if (!agentDisplayName) throw new Error(`Session ${input.id} cannot be created without a name`);

  // 一条规则,两种写法。**创建必须有第一轮内容**:
  // - 载荷里带着它(initialPrompt / initialQueue)⇒ 那就是这一轮的内容,不必再声明一遍
  //   —— 让调用方把同一句话写两遍,只会等来两份不一致。
  // - 载荷是空的(首轮走普通消息投递,见 #3713)⇒ 必须显式 `origin.firstUtterance` 说出来。
  // - 两者都没有 ⇒ **参数错误,当场抛**。这就是那个洞:不带首轮的会话在引擎侧什么都不是,
  //   重开时既恢复不了也重来不了(spec session-resume)。
  //
  // ❌ 反方向不成立、也没在用:「载荷空 ⇒ 没有首轮」是错的 —— 那正是 #3684 那次把正在跑的
  // 会话画成 idle 的成因。这里只用「载荷非空 ⇒ 一定有首轮」这一个方向。
  const facts = { origin: input.origin, initialPrompt, initialQueue };
  const isCreate = (input.origin?.kind ?? 'create') === 'create';
  const firstUtterance = firstUtteranceOf(facts);

  if (isCreate && !firstUtterance) {
    throw new Error(
      `[session-resume] 新建会话必须带首轮:session ${input.id} 既没有 firstUtterance,` +
        `载荷里也没有第一句话。分叉用 forkSession、导入用 import、等第一条消息的常驻 agent 用 resident —— ` +
        `豁免是另一个动词,不是空首轮。`
    );
  }

  const config = configAtBirth(input, { initialQueue, initialPrompt, firstUtterance, agentDisplayName });

  return {
    id: input.id,
    projectId: input.projectId,
    // The creation name, for the previous release only (0043 @@@rollback-title); nothing here reads it.
    legacyTitle: agentDisplayName,
    workspaceId: input.workspaceId,
    linkedIssue: input.linkedIssue ?? null,
    automationRunId: input.automationRunId ?? null,
    provider: input.provider,
    config,
    providerSessionId: providerSessionIdAtBirth(input),
    runtime: input.runtime,
    ...birthStatusColumns(facts, input.runtime, input.provider),
    parentSessionId: input.parentSessionId ?? null,
    spawnedBySessionId: input.spawnedBySessionId ?? null,
    spawnedByExtensionId: input.spawnedByExtensionId ?? null,
    lastInteractedAt: new Date().toISOString(),
  };
}

function importNamingConfig(origin: BuildSessionRowInput['origin']) {
  return origin?.kind === 'import' && origin.importNamingExcerpt
    ? { importNamingExcerpt: origin.importNamingExcerpt }
    : {};
}

function configAtBirth(
  input: BuildSessionRowInput,
  { initialPrompt, initialQueue, firstUtterance, agentDisplayName }: Pick<BuildSessionRowInput,
    'initialPrompt' | 'initialQueue' | 'agentDisplayName'> & { firstUtterance?: string },
): SessionConfig {
  const opening = input.runtime === 'acp'
    ? (initialQueue?.length ? { initialQueue } : {})
    : (initialPrompt ? { initialPrompt } : {});
  return {
    version: '1',
    type: input.runtime,
    permissionMode: input.permissionMode,
    ...(input.model && { model: input.model }),
    ...(input.effort && { effort: input.effort }),
    ...(input.fastMode !== undefined && { fastMode: input.fastMode }),
    ...(input.contextChoice && { contextChoice: input.contextChoice }),
    ...(input.libraryMcp?.length && { libraryMcp: [...input.libraryMcp] }),
    ...opening,
    ...(firstUtterance && { firstUtterance }),
    ...importNamingConfig(input.origin),
    ...(input.startupOrigin && { startupOrigin: input.startupOrigin }),
    ...(input.initialMessageId && { initialMessageId: input.initialMessageId }),
    ...(input.taskChatId && { taskChatId: input.taskChatId }),
    ...birthGroupConfig(input.birthGroup),
    ...birthExpertConfig(input.birthExpert),
    agentDisplayName,
    ...(input.agentUserId && { agentUserId: input.agentUserId }),
    ...(input.spawnedByRemote && { spawnedByRemote: input.spawnedByRemote }),
    sandbox: input.sandbox,
    ...(input.parentRemote && { parentRemote: input.parentRemote }),
    ...(input.activitySourceLinks && { activitySourceLinks: input.activitySourceLinks }),
    ...forkConfigAtBirth(input),
    // An imported session's record stays where it was imported from: its place is known from birth.
    ...(input.origin?.kind === 'import' && input.origin.recordPath
      && { nativeRecord: { providerSessionId: input.origin.providerSessionId, path: input.origin.recordPath } }),
  };
}

// spec session-fork-share: ACP records both its parent and the provider session to fork. The first start uses session/fork to get an independent ID.
function forkConfigAtBirth(input: BuildSessionRowInput) {
  if (input.origin?.kind !== 'fork') return {};
  // Both legs start lazily (Life): the first start reads the source provider ID from the row.
  const source = input.forkFromProviderSessionId;
  return { forkedFrom: input.origin.forkedFrom, ...(source && { forkFromProviderSessionId: source }) };
}

/**
 * 出生状态的列值(spec agent-status-writer):与会话行同一笔事务落库,不比会话晚一拍;写入者随后从同一份读数开日志并发布。
 * 会话行只在 `buildSessionRow` 里构造(外部 fork 捕获也走它),所以这一条只在这里用。
 * 没有状态源的终端会话出生即 `null`(#6206)。
 */
function birthStatusColumns(
  facts: SessionCreationFacts,
  runtime: SessionRuntime,
  provider: AgentProviderId,
): Pick<SessionInsert, 'agentStatus' | 'agentStatusDetail' | 'agentStatusSeen'> {
  const status = initialAgentStatus(facts, { runtime, hooksKind: providerHooksKind(provider) });
  return { agentStatus: status, agentStatusDetail: initialAgentStatusDetail(status), agentStatusSeen: 1 };
}

/** 这一家 hooks descriptor 的 kind —— 状态源判据的输入(#6206)。未注册的 provider 建不出会话,❌ 当成有 hooks。 */
function providerHooksKind(provider: AgentProviderId): string {
  const plugin = pluginRegistry.get(provider);
  if (!plugin) throw new Error(`buildSessionRow: unknown agent provider '${provider}'`);
  return plugin.capabilities.hooks.kind;
}
