import { platformOptionId } from '@shared/platform-model-id';
import { resolveInitialEffort } from '@shared/core/agents/create-efforts';
import { rememberPickedEffort } from './last-live-effort';
import { usePermissionMenu } from './use-permission-menu';
import {
  draftPermissionMode,
  effortKeyOf,
  resolveInitialModel,
  resolvePlatformModel,
  sessionpageLegForCreation,
  sessionViewLockOf,
  terminalLegUnstartableForCreation,
} from './initial-session-derive';
import type { ProviderPermissionModeMap } from '@gugu/session-core/acp/client';
import type { SessionOptionGroup } from '@gugu/session-core/session-record/contract';
import { type ReviewCostSource } from '../acp/auto-review-permission-hint';
import {
  customModelAcceptsImages,
  customModelDefaultEffort,
  customModelEfforts,
  customModelRefFromOption,
  runtimeModelId,
} from '@gugu/session-core/models/custom-model';
import { useReplica } from '@/lib/replica';
import { customModels } from './custom-models';
import { customComposerOptions } from './custom-model-options';
import { agentOffersConnections, agentSignsInOnly } from '@renderer/features/settings/agents-page/agent-account';
import { useConnectionPanel } from '@renderer/features/settings/subscriptions/use-connection-panel';
import { type GuguPermissionMode } from '@gugu/session-core/acp/client';
import type { AgentProviderId } from '@gugu/session-plugins/agents';
import type { ComposerAttachment, ComposerEffortOption } from '@gugu/session-ui/react/components';
import { useCallback, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { canPrepareCodex } from '../codex-preflight';
import { useEffectiveProvider } from '@renderer/features/sessions/use-effective-provider';
import { rememberedProviderOf } from '@shared/core/sessions/provider-selection';
import { useAppSettingsKey } from '@renderer/features/settings/use-app-settings-key';
import { useShowModal } from '@renderer/lib/modal/modal-provider';
import { resolveVendorLoginGate } from './vendor-login-prompt';
import { sessionViewOfLeg, sessionpageLegOfView, type SessionView } from '@shared/core/sessions/sessions';
import type { SessionViewLockState } from './session-view-lock';
import { terminalShown, useTerminalEnabled } from '@renderer/features/settings/use-terminal-enabled';
import { DEFAULT_SESSION_VIEW } from '@shared/core/sessions/new-session-defaults';
import { harnessCatalogNotice, harnessCatalogToModelsCapability, harnessCatalogToOptions } from './harness-model-field';
import { agentOffersFastMode, customModelFastSupported, draftFastMode, fastTokenMultiplier } from './fast-mode';
import { useHarnessModelCatalog } from '@renderer/lib/stores/use-harness-model-catalog';
import { useTargetModelCatalog } from '@renderer/lib/stores/use-target-model-catalog';
import { useLibraryHost } from '@renderer/features/library/library-host';
import { useHarnessModelCredential } from '@renderer/lib/stores/use-harness-model-credential';
import { resolveSignInMethod } from '@renderer/features/settings/agents-page/agent-account';
import { useAgentAuthStatus } from '@renderer/lib/stores/use-agent-auth-status';
import { useAgents } from '@renderer/lib/stores/use-agents';
import { useNavigate } from '@renderer/lib/layout/navigation-provider';
import { agentOffersSessionView, agentSupportsAcp, type AgentCapabilities, type AgentPayload } from '@shared/core/agents/agent-payload';
import type { PlatformModelOption } from '@shared/core/agents/platform-model';
import { DEFAULT_SESSION_AUTO_APPROVE } from '@shared/core/sessions/default-session-autonomy';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import type { FolderFileTarget } from '@/lib/attachmentsEndpoint';
import type { LinkedFolderFile } from '@gugu/core/shared/ui/fileLinkLines';
import type { ComposerDraft, DraftContextSelection, SubmittedComposerDraft } from '../composer-drafts';
import type { SessionContextChoice } from '@shared/core/sessions/session-config';
import { usePlatformModelCatalog } from './platform-model-catalog';
import { composerModelSelection, composerSelectedOptionId, composerOwnTierAgentName } from './use-composer-model-options';
import { useRemoteInstallBeforeCreate } from '../remote-install-before-create';
import { resolveComposerTargetEfforts, localizeEffortOptions } from './effort-options';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import type { SessionTranslate } from '@renderer/localization/use-session-messages';
import { useInitialDraftAttachments } from './use-initial-draft-attachments';
import {
  initialSessionPlatformNotice,
  useInitialSessionHarnessNotice,
  useInitialSessionReadNotices,
  useInitialSessionVendorLoginNotice,
} from './initial-session-notices';

export type InitialSessionState = {
  /** While false `provider` (`modelKnown`: the model) means nothing and its trigger holds its place. */
  providerKnown: boolean;
  modelKnown: boolean;
  /** What picks this box's agent and model and is known without asking the other computer (@@@last-shown-controls). Null until read. */
  controlsFrom: string | null;
  provider: AgentProviderId | null;
  setProvider: (provider: AgentProviderId | null) => void;
  providerError: string | null;
  sessionpage?: AgentCapabilities['sessionpage'] | null;
  /** Full prompt capability used to select the provider's startup transport. */
  promptCapability?: AgentCapabilities['prompt'] | null;
  projectId?: string;
  prompt: string;
  setPrompt: Dispatch<SetStateAction<string>>;
  /** Facts for local-session @ mentions, carried by the ACP startup queue. */
  mentionContext?: string;
  setMentionContext: (context: string | undefined) => void;
  /** 三档权限的选中值;下游只认它。 */
  permissionMode: GuguPermissionMode;
  setPermissionMode: (mode: GuguPermissionMode) => void;
  /** This chat runs in the sandbox. */
  sandbox: boolean;
  setSandbox: (on: boolean) => void;
  /** There is a sandbox to pick: a new chat of an agent tried in it, on this computer. */
  sandboxOffered: boolean;
  /**
   * 这一刻选中的档能不能无人值守地跑:完全访问,且这家声明了自动批准。
   * 只给「已安排」编辑器判「到点能不能自己开」用;会话记录与启动入参只认 `permissionMode`。
   */
  autoApprove: boolean;
  /**
   * Selected harness model id, or null to use the agent CLI default.
   * Always null while a platform model is selected — the platform choice is recorded on its own
   * (per-conversation platform record) and asserted from there; a harness-side model id here
   * would be a second, contradicting declaration.
   */
  model: string | null;
  acceptsImageAttachments?: boolean;
  setModel: (model: string | null, effort?: string, effortPicked?: boolean) => void;
  /**
   * 「咕咕提供的模型」目录;取不到就是空数组 —— 分组缺席而 harness 模型照常。
   * Chat UI 开关与这份目录无关:两种会话类型都能选平台模型。
   */
  platformModels: PlatformModelOption[];
  /**
   * 分组不在的原因,给用户看的一行话;null = 没什么可说的(分组在,或者本来就不该有分组)。
   * ❌ 它不是错误状态,不阻断创建,也不弹 toast。
   */
  platformNotice: string | null;
  /**
   * Re-read the platform catalog. Present only while the notice is a reason that may clear by itself
   * (the reason table's `retry` action, `gugu-reason.ts`: host not ready / service unavailable / unreachable); the other
   * reasons are configuration facts a retry cannot change.
   */
  retryPlatformCatalog?: () => void;
  /** harness 模型目录拿不到时的那句话（没装 / 没登录 / 坏了）。 */
  harnessNotice: string | null;
  remoteInstall: ReturnType<typeof useRemoteInstallBeforeCreate>;
  /**
   * 本机这份 harness 低于这条腿的版本下限:建了也起不来,所以不让建,由 harnessNotice 给出去升级的路。
   * 目录探针核对的是 ACP 那一面的下限,所以只挡「通用」;终端那一面的下限可以不同(Codex)。
   */
  engineOutdated: boolean;
  connectionPanel: ReactNode;
  /**
   * 选中的平台模型 id,null = 用 harness 自家模型(纯 BYOK)。
   * composer 是会话的唯一决策点:这里为 null 就不注入平台环境,即使 agent 级 model_access
   * 配了平台模型也一样。
   */
  platformModel: string | null;
  setPlatformModel: (modelId: string | null, effort?: string, effortPicked?: boolean) => void;
  /**
   * Reasoning-effort levels the *selected model* accepts, or null when it takes none
   * (codex gpt-5.3-codex-spark, Claude Code haiku) — the composer then hides the control
   * rather than offering a level the CLI would reject.
   */
  effortOptions: Record<string, ComposerEffortOption> | null;
  effortOptionsForModel: (optionId: string) => Record<string, ComposerEffortOption> | null;
  /** Selected effort id, or null when nothing is armed (the CLI then resolves it itself). */
  effort: string | null;
  setEffort: (effort: string | null) => void;
  permissionOptions?: SessionOptionGroup | null;
  permissionModeMap?: ProviderPermissionModeMap;
  autoReviewCostSource?: ReviewCostSource;
  fastMode?: boolean;
  setFastMode?: (enabled: boolean) => void;
  contextChoice?: SessionContextChoice;
  setContextChoice?: (choice: SessionContextChoice) => void;
  clearSubmittedContextChoice?: () => void;
  /** Fast's published token multiple for this draft (`fastTokenMultiplier`); undefined = billed higher, no multiple. */
  fastTokenMultiplier?: number;
  /** What the CLI would pick on its own for this model — shown in the 「默认」 row. */
  defaultEffort: string | null;
  /** The level the person picked by hand (gugu-dev#1579); only it follows a model switch. Absent = the app's level. */
  pickedEffort?: string;
  /** Persist the complete launch configuration only after a session has actually been created. */
  /** Saves what was started into the new-session memory; rejects when it cannot be saved (fail loud). */
  rememberStartedConfiguration: (sessionId?: string) => Promise<void>;
  /**
   * 这条会话以哪一种**展示**开:`'code'` 编程视角(harness 自己的原生 TUI 跑在终端里),
   * `'general'` 通用视角(咕咕渲染的结构化聊天面板)。这是**生效值**:用户的持久偏好经这一家的
   * 能力与入口解析之后的结果,可能与偏好不同(见 `generalForcedHere`、只有通用视角的 agent)。
   * ⚠️ 运行时起哪种进程(pty / acp)是另一层事实,只在构造载荷那一刻翻译一次。
   */
  sessionView: SessionView;
  /** 人在框里选展示,或一条已存记录(自动化)自己的展示:只覆盖这一个框,生效值随之重算。 */
  setSessionView: (next: SessionView) => void;
  /**
   * 框里给不给「终端 | 通用」那个选择。两个条件都要:本机设置开着「允许以终端（TUI）模式启动 agent」
   * (`terminal.enabled`),且这一家有第二种展示(只有一种展示的 harness 没什么可切)。
   */
  sessionViewOffered: boolean;
  /**
   * 这一家在这个入口下被钉在某一种展示上。`view` 与 `sessionView` 一定相等 —— 控件显示的
   * 就是这条会话真实的展示,另一头灰掉并说明原因(reason 由控件翻成人话)。
   */
  sessionViewLock: SessionViewLockState | null;
  /** Session mode currently used to filter the session-page provider selector. */
  providerSelectionSurface?: 'acp' | 'tui';
  /**
   * 这一轮收不了附件(#6264:会话页在别的机器上开会话 —— 那条设备接口只收文字)。
   * 输入框据此把「+」键压成不可用、拖进来的文件当场说明,❌ 等到发送才失败。
   */
  /** #6264 会话建在别的机器上(本机文件夹的路径在那边不存在)。本机 = null。 */
  machine: string | null;
  /** Task attachment chips. */
  attachments: ComposerAttachment[];
  /**
   * 用户自己增删附件的次数。谁要判断「屏幕上这一轮还是不是失败原因描述的那一轮」,读这个。
   */
  attachmentEditSeq: number;
  /** 把文件收进待发队列。异步:入列时要读一份文本预览(#5269)。 */
  enqueueAttachments: (files: File[]) => Promise<void>;
  /**
   * 把待发的那几件放进 `to` 那个会话的文件夹(进度在 chip 上,P3),交回这一轮要带的文件;有一件没放成 → null
   * (那一件的 chip 上写着,能重试)。`placed` 是已经放进那个会话的(按文件本身,❌ 按 chip id:改过的图还是那枚
   * chip,却是另一份文件):里面有的不再放第二遍,新放进去的一件一件记进去。
   */
  placeAttachments: (to: () => Promise<FolderFileTarget>, placed: Map<File, LinkedFolderFile>) => Promise<LinkedFolderFile[] | null>;
  pendingAttachmentFiles: () => Array<{ id: string; file: File }>;
  dropAttachment: (id: string) => void;
  /** 点了失败 chip 上的「重试」。 */
  retryAttachment: (id: string) => void;
  /** 用户在 composer 上增删附件后的同步入口(chip 的 × 走它)。 */
  setAttachments: (next: ComposerAttachment[]) => void;
  draft?: ComposerDraft;
  takeDraft?: () => SubmittedComposerDraft;
};

interface InitialSessionStateOptions {
  remoteInstall?: { machine: Parameters<typeof useRemoteInstallBeforeCreate>[0]; showNote: boolean };
  /** Guided one-off tasks must not replace the user's usual configuration. */
  rememberConfiguration?: boolean;
  preferredProvider?: AgentProviderId;
  draft?: ComposerDraft;
  resetPromptOnProjectChange?: boolean;
  /**
   * 这条会话开出来时**没人守着**(「已安排」到点自己跑)。默认档因此是无人值守那一档,且❌ 不继承会话页
   * 那份「上次启动记住的档」(见 `unattendedDefault`)。
   * 它只改权限档的默认值,不改首轮与附件怎么投递。
   */
  unattended?: boolean;
  /**
   * 挂上时输入框里已经有的内容。新建页换机器会整棵重挂(上一台的 agent / 模型不带到下一台),
   * 但用户已经写好的话要跟着走 —— ❌ 换一台机器就把草稿清空。
   */
  initialPrompt?: string;
  /** 这个框把首句派成群里的一张 Agent 卡(`agentCardChatId`):首句是一条真的咕咕消息,见 `terminalLegUnstartableForCreation`。 */
  dispatchesToChat?: boolean;
}


function useInitialSessionProjectReset(projectId: string | undefined, reset: () => void): void {
  const [prevProjectId, setPrevProjectId] = useState(projectId);
  if (projectId === prevProjectId) return;
  setPrevProjectId(projectId);
  reset();
}

function initialSessionView(
  capabilities: AgentCapabilities | null | undefined,
  preferredSessionpageLeg: Parameters<typeof sessionpageLegForCreation>[0]['preferred'],
  dispatchesToChat: boolean,
  remoteGeneralOnly: boolean,
  terminalEnabled: boolean,
) {
  /**
   * **只有聊天腿的引擎** —— 聊天不是偏好，是这一家唯一的形态，所以锁死在聊天。
   *
   * ⚠️ 这不是「界面上好看一点」，不锁就**用不了**。一条根因两个症状（owner 2026-08-28 实测，
   * kimi）：下面 `sessionpageSurface` 由偏好推出，而平台模型目录是**按腿**取的 ——
   *  · 偏好为终端 ⇒ 按 `tui` 取目录 ⇒ 这家没有那条腿 ⇒ 目录空 ⇒ `guguModelsAvailable`
   *    为假 ⇒ 模型选择器被「需要先登录」那条提示整个顶掉，用户连咕咕自己的模型都挑不到；
   *  · 真发送时又走终端腿 ⇒ `resolveSessionTuiHostAdapter` 抛
   *    「does not declare a session-TUI host adapter」，会话根本起不来。
   *
   * ⇒ 判据用 `sessionpage['tui']` 而不是 `surfaces`：前者才是「会话页给不给这条腿」，
   *   而 `resolveSessionTuiHostAdapter` 抛不抛正是看它。
   */
  // 压根没声明通用视角的 harness(如 Pi:surfaces 只有 tui)没有第二种展示,控件不出现。
  const sessionViewOffered = agentSupportsAcp(capabilities);
  const generalOnlyAgent = sessionViewOffered && !agentOffersSessionView(capabilities, 'code');
  // owner 2026-08-21:**声明没闭合 ≠ 不支持**。harness 自己说了 `acp: supported`,却因为 acp
  // 面的 identity / messageTransport 仍是 none 而接不通时,这条会话只能用编程视角 —— 偏好里存着
  // 「通用」也不算数,否则控件显示编程、载荷却是 acp,两边说的不是同一条会话。
  //
  // 判据与主进程建会话(create-session.ts)共用同一份(`agentOffersSessionView`),❌ 两处各写一份组合就会漂。
  const generalWired = agentOffersSessionView(capabilities, 'general');
  const resolvablePreferredSurface =
    sessionViewOffered && !generalOnlyAgent && !generalWired ? 'tui' : preferredSessionpageLeg;
  const terminalUnstartable = terminalLegUnstartableForCreation({
    sessionpage: capabilities?.sessionpage,
    prompt: capabilities?.prompt,
    dispatchesToChat,
  });
  const sessionpageSurface = sessionpageLegForCreation({
    sessionpage: capabilities?.sessionpage,
    preferred: resolvablePreferredSurface,
    terminalUnstartable,
  });
  // 从这里建终端起不来 ⇒ 不管偏好是哪头都锁在通用(❌ 等人点了终端才变灰);只在通用那条腿真能落时锁,
  // 锁显示的才等于这条会话真实的展示。
  const generalForcedHere = terminalUnstartable && sessionpageSurface === 'acp';
  const sessionView = sessionViewOfLeg(sessionpageSurface);
  // 展示控件的锁:三种「选不了」各有各的含义,控件显示的必须等于这条会话真实的展示(上面那个
  // `sessionView`),❌ 不是偏好。owner 2026-08-28 实测过反例:「这里写死了,没法切换,没法测」。
  const sessionViewLock = sessionViewLockOf({
    sessionViewOffered,
    remoteGeneralOnly,
    generalOnlyAgent,
    generalForcedHere,
    generalWired,
  });
  return {
    sessionViewOffered: sessionViewOffered && terminalEnabled,
    sessionpageSurface,
    sessionView,
    sessionViewLock,
  };
}

function useInitialSessionHarnessCatalog(
  providerId: AgentProviderId | null,
  sessionpageSurface: ReturnType<typeof sessionpageLegForCreation>,
  capabilities: AgentCapabilities | null | undefined,
  lastStartedConfiguration: Parameters<typeof resolveInitialModel>[2],
) {
  // 目录按这条会话会落的那条腿取(#6246):两条腿的配置根可能不同(pi:终端腿读用户自己的根,
  // ACP 腿读咕咕自有的根),拿另一条腿的清单当菜单,就会列出这条腿跑不了的、或漏掉跑得了的。
  const harnessCatalog = useHarnessModelCatalog(providerId, sessionpageSurface);
  const harnessCatalogState = harnessCatalog.state;
  const liveModelsCapability = harnessCatalogToModelsCapability(
    harnessCatalogState,
    capabilities?.effort?.kind === 'selectable' ? Object.keys(capabilities.effort.effortOptions) : []
  );
  // 不说 ACP 的 agent（amp / antigravity 等 15 家）永远拿不到活目录 —— 对它们，插件静态表
  // 就是原来那个唯一来源，照旧用。这不是「兜底」：那些 agent 从来没有第二个来源可退。
  const staticModelsCapability =
    capabilities?.models.kind === 'selectable' ? capabilities.models : undefined;
  const effectiveModelsCapability =
    harnessCatalogState.kind === 'unsupported' ? staticModelsCapability : liveModelsCapability;
  // 默认值也走活目录 —— 这是 owner 最初那个 bug 的另一条命：静态表的 `claude-opus-4-8`
  // 在 claude 2.1.229 里根本不被识别（原样透传、窗口回落 200K）。只换下拉不换默认值的话，
  // 界面显示「Not selected」，载荷里却仍旧带着那个死 id 发出去 —— 用户既看不见也改不掉。
  // 目录拿不到时默认就是 null：没有清单就没有模型，交给 harness 用它自己的默认。
  const codex = providerId === 'codex';
  const modelOptions = harnessCatalogToOptions(
    harnessCatalogState,
    staticModelsCapability?.modelOptions,
    providerId,
  );
  const resolvedDefaultModel = codex
    ? codexModelDefault(harnessCatalogState, modelOptions, lastStartedConfiguration)
    : resolveInitialModel(providerId, effectiveModelsCapability ?? undefined, lastStartedConfiguration);
  return { harnessCatalog, harnessCatalogState, modelOptions, staticModelsCapability, resolvedDefaultModel };
}

function codexModelDefault(
  state: ReturnType<typeof useHarnessModelCatalog>['state'],
  options: ReturnType<typeof harnessCatalogToOptions>,
  lastStarted: Parameters<typeof resolveInitialModel>[2],
): string | null {
  const remembered = lastStarted?.provider === 'codex' ? lastStarted.model : undefined;
  if (remembered && options?.[remembered]) return remembered;
  const account = state.subscriptionGroups?.find(group => group.current);
  if (!account?.models.length) return null;
  const reported = state.kind === 'ready' ? state.selected : null;
  const model = account.models.find(model => model.id === reported) ?? account.models[0];
  return model.id;
}

function useInitialSessionCustomSelection({
  machine,
  providerId,
  lastStartedConfiguration,
  modelOverride,
  platformModelOverrides,
}: {
  machine: InitialSessionState['machine'];
  providerId: AgentProviderId | null;
  lastStartedConfiguration: Parameters<typeof resolveInitialModel>[2];
  modelOverride: string | undefined;
  platformModelOverrides: Record<string, string | null>;
}) {
  const customReading = useReplica(customModels, [machine]);
  const rememberedModel = lastStartedConfiguration?.provider === providerId ? lastStartedConfiguration?.model : undefined;
  const rememberedCustom = customModelRefFromOption(rememberedModel);
  const availableRememberedModel = rememberedCustom && customReading.state === 'value' &&
    customReading.value.some((record) => record.id === rememberedCustom.connectionId && record.keySaved)
    ? rememberedModel : undefined;
  const requestedModel = modelOverride ?? availableRememberedModel;
  const customSelection = !(providerId && platformModelOverrides[providerId]) && customModelRefFromOption(requestedModel)
    ? requestedModel : undefined;
  return { customReading, customSelection };
}

function useInitialSessionHarnessLogin({
  providerId,
  capabilities,
  agents,
  harnessCatalogState,
  resolvedDefaultModel,
}: {
  providerId: AgentProviderId | null;
  capabilities: AgentCapabilities | null | undefined;
  agents: AgentPayload[] | undefined;
  harnessCatalogState: ReturnType<typeof useHarnessModelCatalog>['state'];
  resolvedDefaultModel: string | null;
}) {
  // #4956 —— 凭据读数问的是**将要预选的那个自家模型**(`resolvedDefaultModel`:上次记录里
  // 恢复的,或 harness 自家现行默认),❌ 不是裸的 catalog.selected:上次记录可能指向另一个
  // provider 的模型(如带 OPENAI key 的用户选过 openai/…),只判 selected 会把一条明明有凭据
  // 的恢复路误改到平台。只对活目录 ready 的家问;其余家 modelId 为 null,hook 不发请求、恒 'unknown'。
  // ⚠️ 只取读数:登完之后的作废由抽屉那一行按 provider 前缀做(#6100),❌ 别在这里再留一把
  //    没人调的 refresh —— 上一版留着它,是因为登录终端曾经就在本文件里弹。
  const scopedCodexModel = providerId === 'codex' && harnessCatalogState.subscriptionGroups?.some(group =>
    group.current && group.models.some(model => model.id === resolvedDefaultModel));
  const nativeCredential = useHarnessModelCredential(
    providerId,
    harnessCatalogState.kind === 'ready' && !scopedCodexModel ? resolvedDefaultModel : null,
  );
  const harnessDefaultCredential = scopedCodexModel ? 'credentialed' : nativeCredential;
  /**
   * 这家是不是**强制登录**（spec: harness-vendor-account）—— 两个信号缺一不可，各管一半：
   *  · `vendorAccount === 'required'` 是**关于这家的固定事实**（给足三方 key 也跑不起来），
   *    与用户此刻装了什么无关；
   *  · catalog 的 `auth-required` 是**这位用户此刻的状态**（真起了一次会话、被它拒了）。
   *
   * ❌ 只看后者会误伤：那个探针起进程时**不带**咕咕的注入（只有 buildAgentEnv 白名单 + 插件自己
   *    的 spawn env），于是像 copilot 这种「注入之后就能跑」的家，在平台额度会话里也会报
   *    auth-required —— 用户其实能用，弹窗却拦着他。
   * ❌ 只看前者会烦人：已经登好的用户每切一次都要被打断一次。
   */
  const signInMethod = resolveSignInMethod(agents?.find((agent) => agent.id === providerId)?.capabilities);
  const vendorLoginGate = resolveVendorLoginGate({ capabilities, catalogState: harnessCatalogState, signInMethod });
  const needsVendorLogin = vendorLoginGate.prompt;
  return { harnessDefaultCredential, signInMethod, vendorLoginGate, needsVendorLogin };
}

function initialSessionPlatformSelection({
  needsVendorLogin,
  harnessCatalogState,
  harnessDefaultCredential,
  customSelection,
  platformCatalog,
  providerId,
  platformModelOverrides,
  lastStartedConfiguration,
}: {
  needsVendorLogin: boolean;
  harnessCatalogState: ReturnType<typeof useHarnessModelCatalog>['state'];
  harnessDefaultCredential: ReturnType<typeof useHarnessModelCredential>;
  customSelection: string | undefined;
  platformCatalog: ReturnType<typeof usePlatformModelCatalog>;
  providerId: AgentProviderId | null;
  platformModelOverrides: Record<string, string | null>;
  lastStartedConfiguration: Parameters<typeof resolveInitialModel>[2];
}) {
  /**
   * **将要预选的自家模型**这条路判得出没有可用凭据(product spec 默认预选规则):
   *  · `auth-required` —— harness 自己拒了会话(这位用户此刻没登录),自家模型清单本来就是空的;
   *  · `ready` 但将要预选的模型(恢复的或自家默认)其 provider 判为 `'uncredentialed'`
   *    (opencode 家族:auth.json / 引擎自缓存的 env 名单 / 全局配置三关都寻不到,
   *    #4956 的 Zen / Xiaomi 正是这形状)。
   * `'unknown'`(含读数在途、这家没实现判读)一律不算 —— 维持自家默认,与改动前一致。
   *
   * ⚠️ 「探针不带咕咕注入,copilot 类会误报 auth-required」那条警告(vendor-login-prompt.ts)
   *    对**这个**判据不构成假阳性:探针环境与 BYOK 会话环境同构(同一 buildAgentEnv 白名单 +
   *    插件 spawn env),探针被拒 ⇒ 这条自家默认路的会话同样会被拒。它误报的是**平台**会话的
   *    可用性 —— 而平台恰是兜底指向的那条路(copilot「注入之后就能跑」说的就是它)。
   *
   * ⚠️ `!needsVendorLogin` 挡的是另一句假话(见 byokLoginOptional 抬头):强制登录那一家
   *    没有厂商账号**什么都跑不起来**,咕咕的模型也一样 —— 把默认挪到平台模型不但救不了首句,
   *    还会经下面 `harnessNoticeMessage` 的「选了平台模型就闭嘴」把「需要先登录」那句顶掉。
   *    强制登录走弹窗那条路,❌ 不走凭据兜底。
   */
  const harnessDefaultUncredentialed =
    !needsVendorLogin &&
    (harnessCatalogState.kind === 'auth-required' ||
      harnessDefaultCredential === 'uncredentialed');
  // 聊天(ACP)与终端(pty)在这件事上没有分别:composer 是会话的唯一决策点,两种会话都
  // 照它跑。所以这里不看 sessionView —— 切展示既不撤走分组,也不动用户已经选好的模型。
  const platformModel = customSelection ? null : resolvePlatformModel(
    platformCatalog,
    providerId,
    providerId ? platformModelOverrides[providerId] : undefined,
    lastStartedConfiguration,
    harnessDefaultUncredentialed
  );
  return platformModel;
}

function initialSessionCatalogStatus({
  providerKnown,
  providerId,
  providerError,
  platformCatalog,
  remoteHost,
  needsVendorLogin,
  platformModel,
  customSelection,
  customModelsAvailable,
  harnessCatalogState,
  harnessDefaultCredential,
  agentDisplayName,
  translate,
}: {
  providerKnown: boolean;
  providerId: AgentProviderId | null;
  providerError: ReturnType<typeof useEffectiveProvider>['error'];
  platformCatalog: ReturnType<typeof usePlatformModelCatalog>;
  remoteHost: ReturnType<typeof useLibraryHost>['remote'];
  needsVendorLogin: boolean;
  platformModel: string | null;
  customSelection: string | undefined;
  /** 用户自己的 API key 模型里有这家能跑的(清单里没置灰的那几条)。 */
  customModelsAvailable: boolean;
  harnessCatalogState: ReturnType<typeof useHarnessModelCatalog>['state'];
  harnessDefaultCredential: ReturnType<typeof useHarnessModelCredential>;
  agentDisplayName: string;
  translate: SessionTranslate;
}) {
  /**
   * 这家没登录,但**咕咕自己的模型现在就能用**。
   *
   * owner 2026-08-26 实测读数:切到 Qwen 之后工具栏常驻一句「Qwen Code 需要先登录
   * (Use OpenAI API key)」—— 而那时咕咕的模型其实已经可选了。那句话是**误导**:
   * 它把一条可选路径说成了前置条件,读上去像「不登录就用不了」。
   *
   * 真实关系是二选一:登录 Qwen Code ⇒ 能用它自家(BYOK)的模型;不登录 ⇒ 直接用咕咕的模型。
   * ⇒ 这时**不占工具栏那一格**,改成一次短时提示(下面的 toast),而且措辞只陈述选择,
   *   ❌ 不催人去登录。
   *
   * ⚠️ 判据是「有没有不走厂商账号的模型给这家」,❌ 不是「用户挑没挑」:挑之前 `platformModel` 恒为 null,
   *    照那个判就等于这句误导永远都在 —— 那正是实测到的现象。
   * 用户自己的 API key 模型同样不走厂商账号(Antigravity 没登 Google 照样经它的网关跑完一轮),算进来。
   */
  const guguModelsAvailable = platformCatalog.models.length > 0 || customModelsAvailable;
  /**
   * ⚠️ `!needsVendorLogin` 这一项不是防御性写法,它挡的是一句**假话**:
   *    强制登录那一家(qoder)没有厂商账号**什么都跑不起来**,咕咕的模型也一样 ——
   *    那时还说「咕咕自己的模型现在就能用」是在骗人。
   *    有了它,两条路互斥:强制登录 ⇒ 弹窗给指引;登录可选 ⇒ 一句短时提示 + 一条去登录的路。
   */
  const byokLoginOptional =
    harnessCatalogState.kind === 'auth-required' && guguModelsAvailable && !needsVendorLogin;
  // 真机验收抓到的缺口：这个 composer 原先只显示「Model — Not selected」，一句解释都没有。
  // 没装 / 没登录 / 坏了是三件不同的事，用户得知道下一步该干什么。
  // ⚠️ `!providerId` 这一项挡的是一句**假话**:还没选 agent 时根本没有目录要读,
  //    `harnessCatalogState` 恒停在 `'unknown'`,这一格就会永远显示「正在读取可用模型…」——
  //    一个不会结束的进度。从前它被 providerError 顺带挡住了(那时「没选」是一条错误);
  //    #5740 把「没选」改成合法空态之后,这一项必须自己写出来。
  // 选的是别的机器、此刻没连上:为什么连不上由右下角那台机器的提示说(重连中 / 离线 / 要先登录 / 版本太旧,
  // 见 remote-hosts/machine-notice.ts),❌ 这里再报一句「读取 X 的模型失败」—— 那不是 X 的问题,是机器的。
  const machineUnreachable = Boolean(remoteHost && !remoteHost.online);
  const modelKnown = providerKnown && (!providerId || machineUnreachable || (
    harnessCatalogState.kind !== 'unknown' && platformCatalog.known && harnessDefaultCredential !== null
  ));
  /**
   * Whether this session runs on a Gugu model at all is answered by the Gugu catalog
   * (`platformModel`, `byokLoginOptional`). Until it answers, the harness's own install/login
   * state says nothing about this session: each mount starts from an empty catalog, so judging
   * it then raised the harness sign-in notice and retracted it when the catalog arrived (owner
   * 11-10: on every New task with Claude + a Gugu model).
   */
  const guguRouteUnknown = Boolean(providerId) && !machineUnreachable
    && !platformCatalog.settled && platformCatalog.catalogError === null;
  const engineOutdated = harnessCatalogState.kind === 'unavailable' && Boolean(harnessCatalogState.upgrade);
  const quiet = !providerId || providerError || machineUnreachable || guguRouteUnknown
    || quietForGuguModel(engineOutdated, platformModel, customSelection, byokLoginOptional);
  const harnessNoticeMessage = quiet ? null : harnessCatalogNotice(harnessCatalogState, agentDisplayName, translate);
  return { machineUnreachable, modelKnown, guguRouteUnknown, harnessNoticeMessage, engineOutdated };
}

/**
 * 选了平台模型或自己的 API key 模型就不说「读不到 X 的模型 / 要先登录 X」:模型不由 X 的账号给,这两件不挡路。
 * 版本低于下限例外:平台模型照样由本机这份 harness 跑,太旧照样起不来(owner 12-06,Kilo 7.5.6)。
 */
function quietForGuguModel(
  engineOutdated: boolean, platformModel: string | null, customSelection: string | undefined, byokLoginOptional: boolean,
): boolean {
  return !engineOutdated && (Boolean(platformModel || customSelection) || byokLoginOptional);
}

/** 用户自己的 API key 模型里有没有这家能跑的(清单里没置灰的那几条)。 */
function customModelsUsableBy(
  reading: ReturnType<typeof useInitialSessionCustomSelection>['customReading'],
  agent: Parameters<typeof customComposerOptions>[1],
  translate: SessionTranslate,
): boolean {
  if (reading.state !== 'value') return false;
  return Object.values(customComposerOptions(reading.value, agent, translate)).some((option) => !option.disabled);
}

function useInitialSessionAccountPanel(
  signInMethod: ReturnType<typeof resolveSignInMethod>,
  providerId: AgentProviderId | null,
  agents: AgentPayload[] | undefined,
  machine: InitialSessionState['machine'],
) {
  /**
   * 这家的**命令行登录**方式 —— 「把用户带到能登录的地方」的那个「地方」就靠它。
   *
   * 咕咕本来就有那个地方:`agentSignInModal` 起一个内嵌终端,跑厂商自己的 `<cli> login`
   * (`agent-config/runtime/auth.ts` 的 `startLogin`),并把它印出来的验证链接接成「打开浏览器」。
   * 缺的一直是**从这里过去的路**:composer 只把「需要先登录」说出口,再无下一步 ——
   * owner 2026-08-26 实测点的就是这一下。
   *
   * ⚠️ 查不到就传 null,弹窗那边据此退回「知道了」。❌ 不摆一个点了没反应的「去登录」。
   *    只有**显式声明**了登录方式的家才有这条(spec: harness-auth-surface):没声明的家
   *    (pi 等,payload 直通 `{kind:'none'}`)登录是用户自己终端里的事,这里恒为 null,
   *    于是解锁组、登录终端、弹窗的「去登录」对它们一概不出现。
   */
  /**
   * 「去登录」= 打开这一家的连接面板(#2507,与订阅页、资源库详情同一块),留在当前草稿:完成或取消后回到这里,
   * 输入、附件、任务选择都在。一个连接都没有时面板直接是「添加连接」表单。登哪台机器由面板按 `machine` 定。
   * 能走到这里的家都有一种能在咕咕里发起的登录(`signInMethod`),所以都有这个面板(`agentOffersConnections`)。
   */
  const connections = useConnectionPanel();
  const openAgentAccount = useCallback((anchor?: HTMLElement) => {
    if (!providerId || !signInMethod) return;
    const selectedAgent = agents?.find(item => item.id === providerId);
    if (agentSignsInOnly(selectedAgent)) connections.signIn(selectedAgent!, machine);
    else if (selectedAgent && agentOffersConnections(selectedAgent)) connections.show(selectedAgent, machine, anchor);
  }, [providerId, signInMethod, connections.show, connections.signIn, agents, machine]);
  return { connections, openAgentAccount };
}


function useInitialSessionOrigin(
  initialProvider: AgentProviderId | undefined,
  options: InitialSessionStateOptions,
  draft: InitialSessionStateOptions['draft'],
) {
  // 新建会话的记忆 —— 应用设置 `newSessionMemory`,这台设备一份;主进程的 spawnAgent 读的是同一份(L11 复核 58)。
  const { settings: memorySettings, update: updateMemory, updateAsync: updateMemoryAsync } = useAppSettingsKey('newSessionMemory');
  const memory = memorySettings.state === 'value' ? memorySettings.value.value : undefined;
  const lastStartedConfiguration = memory?.lastStarted ?? null;
  /** 正在编辑一条已存记录(自动化)—— 它的 agent 是那条记录的属性,❌ 不写进全局的「我上次选的」。 */
  const editingStoredRecord = initialProvider !== undefined;
  // 新会话默认通用。设置里开着「允许以终端（TUI）模式启动 agent」时,框里给「终端 | 通用」由人选(owner 10-30);
  // 编辑一条已存的自动化时,先由那条记录自己的展示播种。两者都只覆盖这一个框(`setSessionView`,❌ 写回任何全局设置)。
  const terminalEnabled = terminalShown(useTerminalEnabled());
  // #2569 a draft handed over from another box (an expert team handoff) opens with what was picked there.
  const handed = draft?.handoff?.picked;
  const [localContextSelection, setLocalContextSelection] = useState<DraftContextSelection>();
  const contextSelection = draft ? draft.contextSelection : localContextSelection;
  // The box's draft holds the pick (it outlives the page); only a box without one (an automation form) keeps it here.
  const [localSessionView, setLocalSessionView] = useState<SessionView | null>(null);
  const sessionViewOverride = (draft ? draft.sessionView : localSessionView) ?? handed?.sessionView ?? null;
  const setSessionViewOverride = draft ? draft.setSessionView : setLocalSessionView;
  const sessionViewPreference = sessionViewOverride ?? DEFAULT_SESSION_VIEW;
  // #6264 远端创建框:只经云端连着的机器只有聊天界面那条腿(终端画面走不了云端消息通道),
  // 所以钉在它上面 —— 显示「编程」却建出「通用」就是界面说假话。
  // 在这台桌面上用 SSH 装上的机器和本机一样两种都给(behavior「别的机器上的编程只给用 SSH 装上的机器」)。
  const remoteHost = useLibraryHost().remote;
  const machine = remoteHost?.deviceId ?? null;
  const machineDevice = machine ? remoteHostsStore.device(machine) : null;
  const remoteGeneralOnly = machine !== null && machineDevice?.directTerminal !== true;
  const preferredSessionpageLeg = remoteGeneralOnly ? 'acp' : sessionpageLegOfView(sessionViewPreference);
  const {
    providerId,
    providerOverride,
    setProviderOverride,
    error: providerError,
    chosenByUser: providerChosenByUser,
    known: providerKnown,
  } = useEffectiveProvider(
    initialProvider ?? options.preferredProvider,
    preferredSessionpageLeg,
    // 记忆单独一格传进去 —— 并进上面那个初值,换项目时的重置会连它一起抹掉(#5973)。
    // 亲手点过的那一家 > 上次真启动过的那家;出厂偏好猜出来的那家不算记忆,否则它排到「设置里的默认 Agent」
    // 前面,用户后来在设置里选的那家永远不生效。一个函数,主进程同用(`rememberedProviderOf`)。
    memorySettings.state === 'value' ? rememberedProviderOf(memory) : undefined
  );
  const agentsReading = useAgents();
  const agents = agentsReading.state === 'value' ? agentsReading.value : undefined;
  return {
    memory, updateMemory, updateMemoryAsync, lastStartedConfiguration, editingStoredRecord,
    terminalEnabled, handed, setLocalContextSelection, contextSelection, setSessionViewOverride,
    remoteHost, machine, remoteGeneralOnly, preferredSessionpageLeg, providerId, providerOverride, setProviderOverride,
    providerError, providerChosenByUser, providerKnown, agentsReading, agents,
  };
}

function useInitialSessionDraftSettings(
  draft: InitialSessionStateOptions['draft'],
  initialPrompt: string,
  handed: ReturnType<typeof useInitialSessionOrigin>['handed'],
) {
  const [localPrompt, setLocalPrompt] = useState(initialPrompt);
  const prompt = draft ? draft.prompt : localPrompt;
  const setPrompt: Dispatch<SetStateAction<string>> = useCallback((next) => {
    if (draft) draft.setPrompt(typeof next === 'function' ? next(draft.prompt) : next);
    else setLocalPrompt(next);
  }, [draft]);
  const [mentionContext, setMentionContext] = useState<string | undefined>();
  // Kept where the session view is, for the same reason: a new folder, another computer or a visit elsewhere keeps the pick.
  const [localPermissionMode, setLocalPermissionMode] = useState<GuguPermissionMode | null>(null);
  const permissionModeOverride = (draft ? draft.permissionMode : localPermissionMode) ?? handed?.permissionMode ?? null;
  const setPermissionModeOverride = draft ? draft.setPermissionMode : setLocalPermissionMode;
  const [modelOverrides, setModelOverrides] = useState<Record<string, string>>(
    () => (handed?.model ? { [handed.provider]: handed.model } : {})
  );
  const [fastModeDraft, setFastModeDraft] = useState(false);
  // 每个 provider 一格三态:平台模型 id / null(明确选了 harness)/ 缺席(还没表过态)。
  // 缺席与 null 必须分得开 —— 前者才轮得到 agent 级默认值说话。
  const [platformModelOverrides, setPlatformModelOverrides] = useState<
    Record<string, string | null>
  >(() => (handed ? { [handed.provider]: handed.platformModel } : {}));
  // Keyed by `${provider}:${model}` — see resolveInitialEffort for why effort is per-model.
  const [effortOverrides, setEffortOverrides] = useState<Record<string, string | null>>(() => {
    const key = handed ? effortKeyOf(handed.provider, handed.model, handed.platformModel) : null;
    return key ? { [key]: handed!.effort } : {};
  });
  // gugu-dev#1579 The level picked by hand on this box: undefined = not touched here (the start memory speaks), null = reset.
  const [pickedEffortOverride, setPickedEffortOverride] = useState<string | null | undefined>(undefined);
  return {
    prompt, setPrompt, mentionContext, setMentionContext,
    permissionModeOverride, setPermissionModeOverride,
    modelOverrides, setModelOverrides, fastModeDraft, setFastModeDraft, platformModelOverrides, setPlatformModelOverrides,
    effortOverrides, setEffortOverrides, pickedEffortOverride, setPickedEffortOverride,
  };
}

function initialSessionModelSelection({
  platformModel,
  customSelection,
  modelOverride,
  modelOptions,
  resolvedDefaultModel,
  customReading,
  agents,
  providerId,
}: {
  platformModel: string | null;
  customSelection: string | undefined;
  modelOverride: string | undefined;
  modelOptions: ReturnType<typeof useInitialSessionHarnessCatalog>['modelOptions'];
  resolvedDefaultModel: string | null;
  customReading: ReturnType<typeof useInitialSessionCustomSelection>['customReading'];
  agents: AgentPayload[] | undefined;
  providerId: AgentProviderId | null;
}) {
  // 选了平台模型就没有 harness 模型可言:模型由网关签发的 token 钉死,这里再报一个只会打架。
  const model = platformModel
    ? null
    : customSelection ? customSelection
    : modelOverride && modelOptions?.[modelOverride]
      ? modelOverride
      : resolvedDefaultModel;
  const selectedCustom = customModelRefFromOption(customSelection);
  const customConnection = selectedCustom && customReading.state === 'value' ? customReading.value.find(record => record.id === selectedCustom.connectionId) : undefined;
  const customFeatures = customConnection?.models.find(({ id }) => id === selectedCustom?.modelId);
  const customFastSupported = selectedCustom
    ? customModelFastSupported(customConnection, selectedCustom.modelId ?? undefined, agents?.find((agent) => agent.id === providerId)) : undefined;
  const runtimeModel = runtimeModelId(model) ?? null;
  return { model, selectedCustom, customFeatures, customFastSupported, runtimeModel };
}

function useInitialSessionFastMode({
  selectedCustom,
  unattended,
  platformModel,
  capabilities,
  providerId,
  sessionpageSurface,
  harnessCatalogState,
  runtimeModel,
  model,
  fastModeDraft,
  customFastSupported,
}: {
  selectedCustom: ReturnType<typeof customModelRefFromOption>;
  unattended: boolean;
  platformModel: string | null;
  capabilities: AgentCapabilities | null | undefined;
  providerId: AgentProviderId | null;
  sessionpageSurface: ReturnType<typeof sessionpageLegForCreation>;
  harnessCatalogState: ReturnType<typeof useHarnessModelCatalog>['state'];
  runtimeModel: string | null;
  model: string | null;
  fastModeDraft: boolean;
  customFastSupported: ReturnType<typeof initialSessionModelSelection>['customFastSupported'];
}) {
  // The default catalog's Fast option and thinking levels are facts about the model it was read on (`selected`): another
  // own model gets its own read, for Fast and for the levels the harness reports for it.
  const fastWanted = !unattended && agentOffersFastMode(capabilities);
  const levelsWanted = capabilities?.effort?.kind === 'model-catalog' || (harnessCatalogState.kind === 'ready' && harnessCatalogState.efforts.length > 0);
  const routedTarget = capabilities?.effort?.kind === 'model-catalog'
    ? (platformModel ? platformOptionId(platformModel) : selectedCustom ? model : null) : null;
  const targetCatalog = useTargetModelCatalog(
    routedTarget || (!selectedCustom && !platformModel && (fastWanted || levelsWanted)) ? providerId : null,
    sessionpageSurface,
    routedTarget ?? (harnessCatalogState.kind === 'ready' && harnessCatalogState.selected !== runtimeModel ? runtimeModel : null),
  );
  return {
    fastMode: unattended ? undefined : draftFastMode({ enabled: fastModeDraft, capabilities, modelId: model, platformModel, customSupported: customFastSupported, catalog: targetCatalog ?? harnessCatalogState }),
    tokenMultiplier: fastTokenMultiplier(capabilities, customFastSupported !== undefined),
    targetCatalog,
  };
}

function initialSessionEffortOptions({
  harnessCatalogState,
  targetCatalog,
  capabilities,
  staticModelsCapability,
  platformCatalog,
  customReading,
  sessionpageSurface,
  model,
  platformModel,
  providerId,
  setEffortOverrides,
}: {
  harnessCatalogState: ReturnType<typeof useHarnessModelCatalog>['state'];
  /** The chosen own model's own read, when it is not the default catalog's `selected`. */
  targetCatalog: ReturnType<typeof useHarnessModelCatalog>['state'] | undefined;
  capabilities: AgentCapabilities | null | undefined;
  staticModelsCapability: ReturnType<typeof useInitialSessionHarnessCatalog>['staticModelsCapability'];
  platformCatalog: ReturnType<typeof usePlatformModelCatalog>;
  customReading: ReturnType<typeof useInitialSessionCustomSelection>['customReading'];
  sessionpageSurface: ReturnType<typeof sessionpageLegForCreation>;
  model: string | null;
  platformModel: string | null;
  providerId: AgentProviderId | null;
  setEffortOverrides: Dispatch<SetStateAction<Record<string, string | null>>>;
}) {
  // 活目录 → 插件声明 → 静态表三级合成,与手机新建页共用同一个 resolveCreateEfforts(shared),
  // ❌ 别在这里再展开一遍那三步 —— 两处各写一份就会漂。
  const effortsFor = (targetModel: string | null, targetPlatform: string | null) => resolveComposerTargetEfforts({
    state: (targetPlatform || customModelRefFromOption(targetModel)) && capabilities?.effort?.kind === 'model-catalog' ? targetCatalog ?? { kind: 'unknown' }
      : targetCatalog?.kind === 'ready' && targetModel && targetCatalog.selected === runtimeModelId(targetModel) ? targetCatalog : harnessCatalogState,
    effortCapability: capabilities?.effort,
    agent: providerId && capabilities ? { id: providerId, capabilities } : undefined,
    staticModelsCapability,
    model: targetModel,
    platformModel: targetPlatform,
    platformModels: platformCatalog.models,
    customModels: customReading.state === 'value' ? customReading.value : undefined,
    leg: sessionpageSurface,
  });
  const modelEfforts = effortsFor(model, platformModel);
  const writeEffort = (targetModel: string | null, targetPlatform: string | null, nextEffort: string | null) => {
    const key = effortKeyOf(providerId, targetModel, targetPlatform);
    if (!key) return;
    // null is an explicit reset; absence alone may inherit a remembered choice.
    setEffortOverrides(current => ({ ...current, [key]: nextEffort || null }));
  };
  const effortKey = effortKeyOf(providerId, model, platformModel);
  return { effortsFor, modelEfforts, writeEffort, effortKey };
}

function initialSessionRememberedEffort(
  lastStartedConfiguration: Parameters<typeof resolveInitialModel>[2],
  providerId: AgentProviderId | null,
  model: string | null,
  platformModel: string | null,
  customDefaultEffort: string | null | undefined,
) {
  // 上次启动的档位只在**同一个模型**上继承。平台模型时 harness `model` 两边都空,只比它
  // 会让所有付费模型共用一格(换个平台模型就继承了另一个的档),所以另比平台模型 id。
  // `?? null` 不能省:记录里缺省是 `undefined`,而这里的 model/platformModel 是 `null`,
  // 不归一的话 `undefined === null` 恒 false —— 平台模型那一支永远不命中,上次选的档记不住。
  return lastStartedConfiguration?.provider === providerId &&
    (lastStartedConfiguration.model ?? null) === model &&
    (lastStartedConfiguration.platformModel ?? null) === platformModel
    ? lastStartedConfiguration.effort
    : customDefaultEffort;
}

function initialSessionEffortSelection({
  selectedCustom,
  customFeatures,
  capabilities,
  platformModel,
  runtimeModel,
  modelEfforts,
  effortKey,
  effortOverrides,
  lastStartedConfiguration,
  providerId,
  model,
  pickedEffortOverride,
}: {
  selectedCustom: ReturnType<typeof customModelRefFromOption>;
  customFeatures: ReturnType<typeof initialSessionModelSelection>['customFeatures'];
  capabilities: AgentCapabilities | null | undefined;
  platformModel: string | null;
  runtimeModel: string | null;
  modelEfforts: ReturnType<typeof initialSessionEffortOptions>['modelEfforts'];
  effortKey: ReturnType<typeof effortKeyOf>;
  effortOverrides: Record<string, string | null>;
  lastStartedConfiguration: Parameters<typeof resolveInitialModel>[2];
  providerId: AgentProviderId | null;
  model: string | null;
  pickedEffortOverride: string | null | undefined;
}) {
  const customEfforts = selectedCustom ? customModelEfforts(customFeatures, capabilities?.effort) : null;
  // A custom model whose levels the person set starts on the default they chose; "Automatic" starts on none.
  const customDefaultEffort = selectedCustom && customFeatures?.efforts
    ? customModelDefaultEffort(customFeatures, customEfforts) ?? null : undefined;
  const effort = resolveInitialEffort(
    selectedCustom || platformModel || runtimeModel ? modelEfforts : null,
    effortKey
      ? (effortOverrides[effortKey] !== undefined ? effortOverrides[effortKey] :
        initialSessionRememberedEffort(lastStartedConfiguration, providerId, model, platformModel, customDefaultEffort))
      : customDefaultEffort,
    platformModel ? modelEfforts?.defaultId : undefined,
  );
  // gugu-dev#1579 (owner 2026-11-27 「B」) Only a level the person picked follows a model switch; the start memory keeps it
  // across restarts, as `providerChosenByUser` keeps whether the engine was theirs.
  const pickedEffort = pickedEffortOverride !== undefined
    ? pickedEffortOverride ?? undefined
    : lastStartedConfiguration?.provider === providerId ? lastStartedConfiguration.pickedEffort : undefined;
  return { effort, pickedEffort };
}

function useInitialSessionPermissions({
  platformModel,
  selectedCustom,
  providerId,
  machine,
  capabilities,
  sessionpageSurface,
  model,
  unattended,
  autoApproveByDefault,
  lastStartedConfiguration,
  permissionModeOverride,
}: {
  platformModel: string | null;
  selectedCustom: ReturnType<typeof customModelRefFromOption>;
  providerId: AgentProviderId | null;
  machine: InitialSessionState['machine'];
  capabilities: AgentCapabilities | null | undefined;
  sessionpageSurface: ReturnType<typeof sessionpageLegForCreation>;
  model: string | null;
  unattended: boolean;
  autoApproveByDefault: boolean;
  lastStartedConfiguration: Parameters<typeof resolveInitialModel>[2];
  permissionModeOverride: GuguPermissionMode | null;
}) {
  const { auth: reviewAuth } = useAgentAuthStatus(!platformModel && !selectedCustom ? providerId : null, { machine, probe: false });
  const autoReviewCostSource: ReviewCostSource = platformModel ? 'platform' : selectedCustom ? 'api-key'
    : reviewAuth?.status.kind === 'authenticated' ? reviewAuth.status.credentialKind ?? 'unknown' : 'unknown';
  const permissionModeMap = capabilities?.autoApprove.modes;
  const permissionOptions = usePermissionMenu({ provider: providerId, leg: sessionpageSurface, modeMap: permissionModeMap, machine,
    model: platformModel ? (platformModel.startsWith('platform:') ? platformModel : 'platform:' + platformModel) : model });
  const { permissionMode, autoApprove } = draftPermissionMode({
    capabilities,
    providerId,
    unattended,
    autoApproveByDefault,
    lastStartedConfiguration,
    permissionModeOverride,
    sessionpageSurface,
  });
  return { permissionOptions, permissionModeMap, autoReviewCostSource, permissionMode, autoApprove };
}

function initialSessionProviderActions({
  setFastModeDraft,
  setProviderOverride,
  updateMemory,
  updateMemoryAsync,
  editingStoredRecord,
  rememberConfiguration,
  providerId,
  providerChosenByUser,
  memory,
  model,
  effort,
  pickedEffort,
  platformModel,
  permissionMode,
}: {
  setFastModeDraft: Dispatch<SetStateAction<boolean>>;
  setProviderOverride: ReturnType<typeof useEffectiveProvider>['setProviderOverride'];
  updateMemory: ReturnType<typeof useInitialSessionOrigin>['updateMemory'];
  updateMemoryAsync: ReturnType<typeof useInitialSessionOrigin>['updateMemoryAsync'];
  editingStoredRecord: boolean;
  rememberConfiguration: boolean;
  providerId: AgentProviderId | null;
  providerChosenByUser: boolean;
  memory: ReturnType<typeof useInitialSessionOrigin>['memory'];
  model: string | null;
  effort: string | null;
  pickedEffort: string | undefined;
  platformModel: string | null;
  permissionMode: GuguPermissionMode;
}): Pick<InitialSessionState, 'setProvider' | 'rememberStartedConfiguration'> {
  return {
    setProvider: (next) => {
      setFastModeDraft(false);
      setProviderOverride(next);
      // 点一下就记住 —— ❌ 不等到「发送成功」:用户点完换个页面是常态,而那时还没有会话可记。
      if (next && !editingStoredRecord && rememberConfiguration) updateMemory({ lastPicked: next });
    },
    rememberStartedConfiguration: async (sessionId) => {
      if (sessionId && pickedEffort) rememberPickedEffort(sessionId, pickedEffort);
      if (!providerId || !rememberConfiguration) return;
      // 真启动过的那一家同样算「用户选的」(除非它是出厂偏好猜出来的),同步进上面那一格,
      // 两份记忆就不会一新一旧地分叉。
      await updateMemoryAsync({
        lastPicked: providerChosenByUser && !editingStoredRecord ? providerId : memory?.lastPicked ?? null,
        lastStarted: {
          provider: providerId,
          ...(model && { model }),
          ...(effort && { effort }),
          ...(pickedEffort && { pickedEffort }),
          ...(platformModel && { platformModel }),
          providerChosenByUser,
          permissionMode,
        },
      });
    },
  };
}

function initialSessionModelActions({
  setFastModeDraft,
  providerId,
  setPlatformModelOverrides,
  writeEffort,
  setPickedEffortOverride,
  setModelOverrides,
  modelEfforts,
  effortsFor,
  model,
  platformModel,
  translate,
}: {
  setFastModeDraft: Dispatch<SetStateAction<boolean>>;
  providerId: AgentProviderId | null;
  setPlatformModelOverrides: Dispatch<SetStateAction<Record<string, string | null>>>;
  writeEffort: ReturnType<typeof initialSessionEffortOptions>['writeEffort'];
  setPickedEffortOverride: Dispatch<SetStateAction<string | null | undefined>>;
  setModelOverrides: Dispatch<SetStateAction<Record<string, string>>>;
  modelEfforts: ReturnType<typeof initialSessionEffortOptions>['modelEfforts'];
  effortsFor: ReturnType<typeof initialSessionEffortOptions>['effortsFor'];
  model: string | null;
  platformModel: string | null;
  translate: SessionTranslate;
}): Pick<InitialSessionState, 'setModel' | 'setPlatformModel' | 'effortOptions' | 'effortOptionsForModel' | 'setEffort'> {
  return {
    setModel: (nextModel, nextEffort, effortPicked) => {
      setFastModeDraft(false);
      if (!providerId) return;
      // 选 harness 模型同时就是「这条会话不上平台」的表态,agent 级默认值不再回来顶掉它。
      setPlatformModelOverrides((current) => ({ ...current, [providerId]: null }));
      if (nextEffort !== undefined) writeEffort(nextModel, null, nextEffort);
      if (effortPicked && nextEffort) setPickedEffortOverride(nextEffort);
      setModelOverrides((current) => {
        if (!nextModel) {
          const next = { ...current };
          delete next[providerId];
          return next;
        }
        return { ...current, [providerId]: nextModel };
      });
    },
    setPlatformModel: (nextModel, nextEffort, effortPicked) => {
      setFastModeDraft(false);
      if (!providerId) return;
      setPlatformModelOverrides((current) => ({ ...current, [providerId]: nextModel }));
      if (nextEffort !== undefined) writeEffort(null, nextModel, nextEffort);
      if (effortPicked && nextEffort) setPickedEffortOverride(nextEffort);
    },
    // 档名走词表 —— 插件那份是硬编码中文,原样摆出来英文壳里就漏中文(见 effort-options.ts)。
    effortOptions: localizeEffortOptions(modelEfforts?.options ?? null, translate, providerId),
    effortOptionsForModel: (optionId) => {
      const selection = composerModelSelection(optionId);
      const resolved = selection.source === 'platform'
        ? effortsFor(null, selection.modelId)
        : effortsFor(selection.modelId, null);
      return localizeEffortOptions(resolved?.options ?? null, translate, providerId);
    },
    setEffort: nextEffort => {
      setPickedEffortOverride(nextEffort || null);
      writeEffort(model, platformModel, nextEffort);
    },
  };
}

function initialSessionContextActions({
  contextSelection,
  providerId,
  platformModel,
  model,
  draft,
  setLocalContextSelection,
}: {
  contextSelection: ReturnType<typeof useInitialSessionOrigin>['contextSelection'];
  providerId: AgentProviderId | null;
  platformModel: string | null;
  model: string | null;
  draft: InitialSessionStateOptions['draft'];
  setLocalContextSelection: ReturnType<typeof useInitialSessionOrigin>['setLocalContextSelection'];
}): Pick<InitialSessionState, 'contextChoice' | 'setContextChoice' | 'clearSubmittedContextChoice'> {
  return {
    contextChoice: contextSelection?.provider === providerId
      && contextSelection.choice.model === composerSelectedOptionId({ platformModel, model })
      ? contextSelection.choice : undefined,
    setContextChoice: (choice) => {
      const selection = { provider: providerId, choice };
      if (draft) draft.setContextSelection(selection);
      else setLocalContextSelection(selection);
    },
    clearSubmittedContextChoice: contextSelection && (() => {
      if (draft) draft.clearSubmittedContextSelection(contextSelection);
      else setLocalContextSelection(current => current === contextSelection ? undefined : current);
    }),
  };
}

function useInitialRemoteInstall(
  option: InitialSessionStateOptions['remoteInstall'],
  providerId: AgentProviderId | null,
  machine: InitialSessionState['machine'],
  notice: ReturnType<typeof harnessCatalogNotice>,
) {
  const remoteInstall = useRemoteInstallBeforeCreate(option?.machine ?? null, providerId);
  const replacesNotice = remoteInstall.beforeCreate && remoteInstall.note && option?.showNote
    && (option.machine?.deviceId ?? null) === (machine ?? null) && notice?.key === 'harnessCatalog.notInstalled';
  return { remoteInstall, visibleHarnessNotice: replacesNotice ? null : notice };
}

/**
 * `InitialSessionState.controlsFrom`: the defaults, the start memory, and `box` — what this box itself asks for. The agent
 * is the box's own pick, else the remembered one: two boxes open side by side share the memory, not the pick.
 */
function useInitialSessionControlsFrom(
  memory: ReturnType<typeof useInitialSessionOrigin>['memory'], picked: AgentProviderId | null, box: unknown[],
): string | null {
  const { settings: defaultAgent } = useAppSettingsKey('defaultAgent');
  if (!memory || defaultAgent.state !== 'value') return null;
  const started = memory.lastStarted;
  return JSON.stringify([picked ?? rememberedProviderOf(memory), box, defaultAgent.value.value, memory.lastPicked,
    started && [started.provider, started.providerChosenByUser, started.model, started.platformModel, started.effort]]);
}

/** The sandbox is a choice of a new chat of an agent tried in it, on this computer; off until picked. */
function sandboxChoice(
  draft: ComposerDraft | undefined,
  handed: { sandbox?: boolean } | undefined,
  place: { machine: string | null; view: SessionView; agent: { capabilities: { sandbox?: boolean } } | undefined }
): Pick<InitialSessionState, 'sandbox' | 'setSandbox' | 'sandboxOffered'> {
  const sandboxOffered = !!draft && !place.machine && place.view === 'general' && place.agent?.capabilities.sandbox === true;
  return {
    sandboxOffered,
    sandbox: sandboxOffered && (draft.sandbox ?? handed?.sandbox ?? false),
    setSandbox: (on) => draft?.setSandbox(on),
  };
}

export function useInitialSessionState(
  projectId?: string,
  initialProvider?: AgentProviderId,
  autoApproveByDefault = DEFAULT_SESSION_AUTO_APPROVE,
  options: InitialSessionStateOptions = {}
): InitialSessionState {
  const {
    resetPromptOnProjectChange = true,
    unattended = false,
    initialPrompt = '',
    draft,
    dispatchesToChat = false,
  } = options;
  const { translate } = useSessionMessages();
  const {
    memory, updateMemory, updateMemoryAsync, lastStartedConfiguration, editingStoredRecord,
    terminalEnabled, handed, setLocalContextSelection, contextSelection, setSessionViewOverride,
    remoteHost, machine, remoteGeneralOnly, preferredSessionpageLeg, providerId, providerOverride, setProviderOverride,
    providerError, providerChosenByUser, providerKnown, agentsReading, agents,
  } = useInitialSessionOrigin(initialProvider, options, draft);
  const {
    prompt, setPrompt, mentionContext, setMentionContext,
    permissionModeOverride, setPermissionModeOverride,
    modelOverrides, setModelOverrides, fastModeDraft, setFastModeDraft, platformModelOverrides, setPlatformModelOverrides,
    effortOverrides, setEffortOverrides, pickedEffortOverride, setPickedEffortOverride,
  } = useInitialSessionDraftSettings(draft, initialPrompt, handed);
  const {
    attachments, attachmentEditSeq, enqueueAttachments, pendingAttachmentFiles, dropAttachment,
    placeAttachments, retryAttachment, setAttachments, takeDraft,
  } = useInitialDraftAttachments(draft, translate);
  useInitialSessionProjectReset(projectId, () => {
    if (!resetPromptOnProjectChange) return;
    // ❌ 不清 providerOverride:agent 选的是「谁来干」,不是项目的属性。从前这里连它一起清,
    // 于是「点了 Claude、还没发送、换个项目」就退回出厂偏好(#5973 报票人踩的正是这一类)。
    setPrompt('');
    setModelOverrides({});
    setPlatformModelOverrides({});
    setEffortOverrides({});
    setPickedEffortOverride(undefined);
  });

  const resolvedCapabilities = agents?.find((agent) => agent.id === providerId)?.capabilities;
  // An unavailable provider can be retained for its diagnostic, but its payload may be partial.
  // Treat capabilities as absent so model/permission controls fail closed and the error can render.
  const capabilities = providerError ? null : resolvedCapabilities;
  const modelOverride = providerId ? modelOverrides[providerId] : undefined;
  // 「去登录」要跳资源库的智能体抽屉(#6100),所以这条状态 hook 也需要导航。
  const { navigate } = useNavigate();
  const selectedAgent = providerError ? undefined : agents?.find((agent) => agent.id === providerId);
  const { sessionViewOffered, sessionpageSurface, sessionView, sessionViewLock } = initialSessionView(
    capabilities, preferredSessionpageLeg, dispatchesToChat, remoteGeneralOnly, terminalEnabled,
  );
  const { harnessCatalog, harnessCatalogState, modelOptions, staticModelsCapability, resolvedDefaultModel } =
    useInitialSessionHarnessCatalog(providerId, sessionpageSurface, capabilities, lastStartedConfiguration);
  const { customReading, customSelection } = useInitialSessionCustomSelection({
    machine, providerId, lastStartedConfiguration, modelOverride, platformModelOverrides,
  });
  const platformCatalog = usePlatformModelCatalog(providerId, sessionpageSurface);
  const { harnessDefaultCredential, signInMethod, vendorLoginGate, needsVendorLogin } = useInitialSessionHarnessLogin({
    providerId, capabilities, agents, harnessCatalogState, resolvedDefaultModel,
  });
  const defaultCredential = providerId === 'codex' && !resolvedDefaultModel ? 'uncredentialed' : harnessDefaultCredential;
  const platformModel = initialSessionPlatformSelection({
    needsVendorLogin, harnessCatalogState, harnessDefaultCredential: defaultCredential, customSelection,
    platformCatalog, providerId, platformModelOverrides, lastStartedConfiguration,
  });
  // Named once the list is read (the provider is chosen only then, `providerKnown`); a retired agent keeps its id.
  const agentDisplayName = composerOwnTierAgentName(agents ?? null, providerId);
  const customModelsAvailable = customModelsUsableBy(customReading, selectedAgent, translate);
  const { machineUnreachable, modelKnown, guguRouteUnknown, harnessNoticeMessage, engineOutdated } = initialSessionCatalogStatus({
    providerKnown, providerId, providerError, platformCatalog, remoteHost, needsVendorLogin,
    platformModel, customSelection, customModelsAvailable, harnessCatalogState, harnessDefaultCredential, agentDisplayName, translate,
  });

  // 切到一家**强制登录**的 harness 时,给一次提示并留一条退路(spec: harness-vendor-account)。
  // 判据本体在上面 `needsVendorLogin`。
  const vendorLoginMethods = vendorLoginGate.methodNames;
  const showHarnessLoginRequired = useShowModal('harnessLoginRequiredModal');
  const { connections, openAgentAccount } = useInitialSessionAccountPanel(signInMethod, providerId, agents, machine);
  useInitialSessionVendorLoginNotice({
    providerId, needsVendorLogin, agentDisplayName, agents, setProviderOverride,
    showHarnessLoginRequired, signInMethod, openAgentAccount, vendorLoginMethods,
  });
  const { remoteInstall, visibleHarnessNotice } = useInitialRemoteInstall(options.remoteInstall, providerId, machine, harnessNoticeMessage);
  const harnessNotice = visibleHarnessNotice
    ? translate(visibleHarnessNotice.key, visibleHarnessNotice.values)
    : null;
  /**
   * 「去登录」这条路。判据是**这一家现在没登录、而且它自己声明了命令行登录方式**,
   * ❌ 不是「行内那句说明恰好在喊登录」。
   *
   * ⚠️ **2026-08-28 修:旧判据让这条路几乎永不出现。**
   * 旧写法是 `harnessNoticeMessage?.action === 'login'`,可 `harnessNoticeMessage` 在
   * `byokLoginOptional` 那一支被**刻意闭掉**(咕咕自己的模型能用时不占工具栏)—— 而那
   * 恰恰是最常见的一支(kimi 就是)。于是登录入口跟着一起没了,用户在模型清单里
   * 一个字都看不到。owner 报的「登录解锁那枚标签基本不出现」就是这么来的。
   *
   * 四态里只有 `auth-required` 算「没登录」;「该去装」和「坏了可重试」各有各的去处,
   * ❌ 不共用这一条。
   */
  // 「目录 auth-required 且声明了登录」(`resolveVendorLoginGate`)。
  const harnessSignIn = vendorLoginGate.signIn ? openAgentAccount : null;
  const { platformCatalogNotice, platformNotice } =
    initialSessionPlatformNotice(platformCatalog, harnessCatalogState, machineUnreachable, translate);
  useInitialSessionHarnessNotice({
    harnessCatalogState, harnessNoticeMessage: visibleHarnessNotice, harnessNotice, guguRouteUnknown,
    navigate, providerId, machine, harnessSignIn, agentDisplayName, sessionpageSurface, translate,
  });
  useInitialSessionReadNotices({
    machine, providerId, sessionpageSurface, platformCatalog, platformCatalogNotice,
    platformNotice, providerError, agentsReading, harnessCatalog, translate,
  });

  /**
   * ⚠️ **这里原来有一条右下角 toast:「{name} 未登录」。2026-08-28 去掉了(owner 定)。**
   *
   * 用咕咕自己的模型无需登录，刚进会话时没登录的提示与当前任务无关。
   *
   * ❌ 别把它加回来:`byokLoginOptional` 这个判据还留着,但它现在只用来**闭掉**那句
   * 「尚未安装/未登录」的行内说明(见上面 `harnessNoticeMessage`),不再驱动任何弹出物。
   */
  const { model, selectedCustom, customFeatures, customFastSupported, runtimeModel } = initialSessionModelSelection({
    platformModel, customSelection, modelOverride, modelOptions, resolvedDefaultModel, customReading, agents, providerId,
  });
  const { fastMode, tokenMultiplier, targetCatalog } = useInitialSessionFastMode({
    selectedCustom, unattended, platformModel, capabilities, providerId, sessionpageSurface,
    harnessCatalogState, runtimeModel, model, fastModeDraft, customFastSupported,
  });
  const controlsFrom = useInitialSessionControlsFrom(memory, providerOverride, [
    initialProvider ?? options.preferredProvider, unattended, preferredSessionpageLeg,
    modelOverrides, platformModelOverrides, effortOverrides, pickedEffortOverride,
  ]);
  const { effortsFor, modelEfforts, writeEffort, effortKey } = initialSessionEffortOptions({
    harnessCatalogState, targetCatalog, capabilities, staticModelsCapability, platformCatalog, customReading,
    sessionpageSurface, model, platformModel, providerId, setEffortOverrides,
  });
  const { effort, pickedEffort } = initialSessionEffortSelection({
    selectedCustom, customFeatures, capabilities, platformModel, runtimeModel, modelEfforts, effortKey,
    effortOverrides, lastStartedConfiguration, providerId, model, pickedEffortOverride,
  });
  const { permissionOptions, permissionModeMap, autoReviewCostSource, permissionMode, autoApprove } =
    useInitialSessionPermissions({
      platformModel, selectedCustom, providerId, machine, capabilities, sessionpageSurface, model,
      unattended, autoApproveByDefault, lastStartedConfiguration, permissionModeOverride,
    });

  const { setProvider, rememberStartedConfiguration } = initialSessionProviderActions({
    setFastModeDraft, setProviderOverride, updateMemory, updateMemoryAsync, editingStoredRecord,
    providerId, providerChosenByUser, memory, model, effort, pickedEffort, platformModel, permissionMode,
    rememberConfiguration: options.rememberConfiguration !== false,
  });
  const { setModel, setPlatformModel, effortOptions, effortOptionsForModel, setEffort } = initialSessionModelActions({
    setFastModeDraft, providerId, setPlatformModelOverrides, writeEffort, setPickedEffortOverride, setModelOverrides,
    modelEfforts, effortsFor, model, platformModel, translate,
  });
  const { contextChoice, setContextChoice, clearSubmittedContextChoice } = initialSessionContextActions({
    contextSelection, providerId, platformModel, model, draft, setLocalContextSelection,
  });

  return {
    providerKnown,
    modelKnown,
    controlsFrom,
    acceptsImageAttachments: !selectedCustom || customModelAcceptsImages(customFeatures),
    provider: providerId,
    setProvider,
    projectId,
    prompt,
    setPrompt,
    mentionContext,
    setMentionContext,
    permissionMode,
    setPermissionMode: setPermissionModeOverride,
    autoApprove,
    model,
    setModel,
    platformModels: platformCatalog.models,
    platformModel,
    contextChoice,
    setContextChoice,
    clearSubmittedContextChoice,
    platformNotice,
    // 只有过一会儿可能自己好的原因值得重试;其余原因是配置事实,重试也不会变。
    retryPlatformCatalog: platformCatalogNotice?.retryable ? platformCatalog.retry : undefined,
    providerError,
    sessionpage: capabilities?.sessionpage ?? null,
    promptCapability: capabilities?.prompt ?? null,
    harnessNotice,
    remoteInstall,
    engineOutdated: engineOutdated && sessionpageSurface === 'acp' && !canPrepareCodex(selectedAgent),
    connectionPanel: connections.panel,
    setPlatformModel,
    effortOptions,
    effortOptionsForModel,
    effort,
    permissionOptions,
    permissionModeMap,
    autoReviewCostSource,
    fastMode,
    setFastMode: setFastModeDraft,
    fastTokenMultiplier: tokenMultiplier,
    defaultEffort: modelEfforts?.defaultId ?? null,
    pickedEffort,
    setEffort,
    rememberStartedConfiguration,
    ...sandboxChoice(draft, handed, { machine, view: sessionView, agent: selectedAgent }),
    sessionView,
    setSessionView: setSessionViewOverride,
    sessionViewOffered,
    sessionViewLock,
    providerSelectionSurface: sessionpageSurface,
    machine,
    attachments,
    attachmentEditSeq,
    enqueueAttachments,
    pendingAttachmentFiles,
    dropAttachment,
    placeAttachments,
    retryAttachment,
    setAttachments,
    draft,
    takeDraft: draft ? takeDraft : undefined,
  };
}
