import { VoiceChatComposer as ChatComposer } from '@/components/chat/VoiceChatComposer';
import { registerComposerModelCommand } from '@renderer/lib/commands/composer-model-command';
import { platformOptionId } from '@shared/platform-model-id';
import { resolveInitialEffort } from '@shared/core/agents/create-efforts';
import { rememberPickedEffort } from './last-live-effort';
import { usePermissionMenu } from './use-permission-menu';
import {
  composerPermissionModeOptions,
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
import { withAutoReviewHint, type ReviewCostSource } from '../acp/auto-review-permission-hint';
import { customModelAcceptsImages, customModelDefaultEffort, customModelEfforts, customModelRefFromOption, runtimeModelId } from '@gugu/session-core/models/custom-model';
import { useReplica } from '@/lib/replica';
import { customModels } from './custom-models';
import { customComposerOptions } from './custom-model-options';
import { useAttachmentFileSelection } from '@/hooks/useAttachmentFileSelection';
import { agentOffersConnections, agentSignsInOnly } from '@renderer/features/settings/agents-page/agent-account';
import { useConnectionPanel } from '@renderer/features/settings/subscriptions/use-connection-panel';
import {
  isGuguPermissionMode,
  type GuguPermissionMode,
} from '@gugu/session-core/acp/client';
import type { AgentProviderId } from '@gugu/session-plugins/agents';
import { nativeComposerAppearance } from '@renderer/lib/chat/native-chat-appearance.css';
import {
  AttachmentViewerDialog,
  readAttachmentPreviewText,
} from '@gugu/session-ui/react/components';
import type {
  ComposerAgentOption,
  ComposerAttachment,
  ComposerEffortOption,
  ContextMentionProvider,
  MentionItem,
  PromptEditorRef,
} from '@gugu/session-ui/react/components';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from 'react';
import { canPrepareCodex, canRepairCodex } from '../codex-preflight';
import { useEffectiveProvider } from '@renderer/features/sessions/use-effective-provider';
import { openComposerImage } from '@/lib/imageViewer';
import { rememberedProviderOf, sessionpageLegFor } from '@shared/core/sessions/provider-selection';
import { useAppSettingsKey } from '@renderer/features/settings/use-app-settings-key';
import { shownControls, useLastShownControls } from './last-shown-controls';
import { IntegrationIcon } from '@renderer/features/integrations/integration-icon';
import { useShowModal } from '@renderer/lib/modal/modal-provider';
import { resolveVendorLoginGate } from './vendor-login-prompt';
import { usePromptLibrary } from '@renderer/features/library/prompts/use-prompt-library';
import { promptSlashItems, runPromptCommand } from '@renderer/features/library/prompts/prompt-slash-items';
import { catalogCommandItems, filterSlashCommands, groupSlashItems } from '@renderer/features/sessions/acp/slash-command-matching';
import { useSlashCommandReadNotice } from '@renderer/features/sessions/acp/slash-command-read-notice';
import { AgentIcon } from '@renderer/lib/components/agent-icon';
import {
  agentGroupLabel,
  agentRowAction,
  isAgentSelectable,
  sortAgentsByAvailability,
} from '@renderer/lib/components/agent-availability-groups';
import { useInstallingAgents } from '@renderer/lib/stores/use-agent-installation-statuses';
import {
  sessionViewOfLeg,
  sessionpageLegOfView,
  type SessionView,
} from '@shared/core/sessions/sessions';
import type { SessionViewLockState } from './session-view-lock';
import { SessionViewControl } from './session-view-control';
import { terminalShown, useTerminalEnabled } from '@renderer/features/settings/use-terminal-enabled';
import { DEFAULT_SESSION_VIEW } from '@shared/core/sessions/new-session-defaults';
import { codexNeedsUpgrade, isCodexStartupFailure, sessionStartupFailureCopy } from '../session-input-failure-copy';
import { useSessionInputNotice } from '../session-input-notice';
import { log } from '@renderer/utils/logger';
import {
  harnessCatalogNotice,
  harnessCatalogToModelsCapability,
  harnessCatalogToOptions,
} from './harness-model-field';
import { useCodexPreparationNotice } from '@renderer/lib/stores/use-codex-preparation-notice';
import { useHarnessModelOptions } from './use-harness-model-options';
import { agentOffersFastMode, customModelFastSupported, draftFastMode, fastTokenMultiplier } from './fast-mode';
import { fastModeHint } from './fast-mode-hint';
import { useHarnessModelCatalog, forceRefreshHarnessModelCatalog } from '@renderer/lib/stores/use-harness-model-catalog';
import { useTargetModelCatalog } from '@renderer/lib/stores/use-target-model-catalog';
import { useLibraryHost } from '@renderer/features/library/library-host';
import { useHarnessModelCredential } from '@renderer/lib/stores/use-harness-model-credential';
import { resolveSignInMethod } from '@renderer/features/settings/agents-page/agent-account';
import { useAgentAuthStatus } from '@renderer/lib/stores/use-agent-auth-status';
import { useAgents } from '@renderer/lib/stores/use-agents';
import { agentsMetadata, harnessModelCatalog } from '@renderer/lib/stores/agent-replicas';
import { useTranslation } from 'react-i18next';
import { openAgentAppDetail } from '@renderer/features/apps/agent-app-detail-navigation';
import { managedInstallOption } from '@renderer/features/settings/agents-page/agent-source-actions';
import { namedProgram } from '@renderer/features/settings/agents-page/installation-sources';
import { installAgents } from '@/components/firstRun/agent-installer';
import { messageForUser } from '@/lib/userFacingError';
import { useNavigate } from '@renderer/lib/layout/navigation-provider';
import { Field } from '@renderer/lib/ui/field';
import {
  agentOffersSessionView,
  agentSupportsAcp,
  agentSupportsAutoApprove,
  type AgentCapabilities,
  type AgentPayload,
} from '@shared/core/agents/agent-payload';
import type { PlatformModelOption } from '@shared/core/agents/platform-model';
import {
  extractIssueMentionTargets,
  issueMentionToken,
  parseIssueMentionToken,
} from '@shared/core/issues/issue-context';
import type { LinkedIssue } from '@shared/core/linked-issue';
import { DEFAULT_SESSION_AUTO_APPROVE } from '@shared/core/sessions/default-session-autonomy';
import { buildIssueContextText } from '../context-bar/context-actions';
import { rpcOn } from '@renderer/lib/ipc';
import { toast } from '@renderer/lib/hooks/use-toast';
import { asMounted, getProjectStore } from '@renderer/features/projects/stores/project-selectors';
import { pushSessionDirectory, usesSshLink } from '@/lib/files/sshFolderDrop';
import { formatBytes } from '@renderer/utils/formatBytes';
import { droppedDirectoryMention, pathMention } from '@renderer/lib/drag-files';
import {
  createLocalSessionMentionProvider,
  localSessionMentionHiddenContext,
} from '@renderer/lib/chat/local-session-mention-provider';
import { useSessionAgentCreationTools } from '@renderer/lib/chat/use-session-agent-creation-tools';
import { useSessionMentionDrop } from '@renderer/lib/chat/use-session-mention-drop';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { useComposerFileUploads } from '@renderer/features/sessions/acp/use-composer-file-uploads';
import type { FolderFileTarget } from '@/lib/attachmentsEndpoint';
import type { LinkedFolderFile } from '@gugu/core/shared/ui/fileLinkLines';
import { guguReasonInText, REMOTE_WORKSPACE_MAX_FILE_BYTES } from '@gugu/session-core/session-record/contract';
import type { ComposerDraft, DraftContextSelection, SubmittedComposerDraft } from '../composer-drafts';
import type { SessionContextChoice } from '@shared/core/sessions/session-config';
import {
  guguCatalogNotice,
  usePlatformModelCatalog,
} from './platform-model-catalog';
import {
  composerModelSelection,
  composerSelectedOptionId,
  useComposerModelFooter,
  composerOwnTierAgentName,
  useComposerModelOptions,
} from './use-composer-model-options';

import { useRemoteInstallBeforeCreate } from '../remote-install-before-create';

type RenderMentionIcon = NonNullable<Parameters<typeof ChatComposer>[0]['renderMentionIcon']>;

/**
 * 预览用的 blob URL 必须显式回收:图片 chip 的 previewUrl 是 `URL.createObjectURL` 铸的,
 * 不 revoke 就会把这张图的字节钉在 renderer 里直到进程退出(发一次钉一张)。
 * ChatComposer 只在用户点 × 时 revoke,发送成功与队列裁剪这两条路要自己收。
 */
function releaseAttachmentPreview(attachment: { previewUrl?: string }): void {
  if (attachment.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(attachment.previewUrl);
}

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
  issueContext: string | null;
  setIssueContext: (ctx: string | null) => void;
  /** 三档权限的选中值;下游只认它。 */
  permissionMode: GuguPermissionMode;
  setPermissionMode: (mode: GuguPermissionMode) => void;
  /**
   * 这一刻选中的档能不能无人值守地跑:完全访问,且这家声明了自动批准。
   * 只给「已安排」编辑器判「到点能不能自己开」用;会话记录与启动入参只认 `permissionMode`。
   */
  autoApprove: boolean;
  issueContextEditorOpen: boolean;
  setIssueContextEditorOpen: (open: boolean) => void;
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
  /** Diagnostic reason, only passed to the local log. */
  harnessNoticeDetail: string | null;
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
  issueMentionContexts: Record<string, string>;
  setIssueMentionContext: (token: string, context: string | null) => void;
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

export { resolvePlatformModel, terminalLegUnstartableForCreation } from './initial-session-derive';

import { resolveComposerTargetEfforts, localizeEffortOptions } from './effort-options';
import { useContextThresholds } from './use-context-thresholds';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { registerPastedScreenshot } from '@/lib/pastedScreenshot';
import { sendsCompressed } from '@/lib/files/compressImage';
export { resolveInitialEffort } from '@shared/core/agents/create-efforts';

function useInitialDraftAttachmentSelection(draft: InitialSessionStateOptions['draft']) {
  // #4325 —— 待发队列(两条通道共用)。composer 是这些文件的唯一保管者:一件真的送达了才
  // 把它移走,所以「屏幕上还剩什么」逐字等于「重试还要发什么」,不需要第二份快照。
  const [localAttachments, setLocalAttachments] = useState<ComposerAttachment[]>([]);
  const attachments = draft ? draft.attachments : localAttachments;
  const fileSelection = useAttachmentFileSelection(attachments, draft);
  const setAttachmentsState: Dispatch<SetStateAction<ComposerAttachment[]>> = useCallback((next) => {
    if (!draft) { setLocalAttachments(next); return; }
    const chips = typeof next === 'function' ? next(draft.attachments) : next;
    draft.setPending(chips.flatMap(chip => {
      const source = draft.pending.find(entry => entry.chip.id === chip.id);
      return source ? [{ chip, file: source.file }] : [];
    }));
  }, [draft]);
  return { attachments, fileSelection, setAttachmentsState };
}

function useInitialDraftAttachmentPlacement(
  pendingAttachmentFilesRef: RefObject<Map<string, File>>,
  attachmentsRef: RefObject<ComposerAttachment[]>,
  setAttachmentsState: Dispatch<SetStateAction<ComposerAttachment[]>>,
  translate: InitialSessionTranslate,
) {
  const placeTarget = useRef<() => Promise<FolderFileTarget>>(() => Promise.reject(new Error('no task to attach to yet')));
  const placements = useComposerFileUploads({ to: () => placeTarget.current(), setAttachments: setAttachmentsState, translate });
  const placeAttachments = useCallback(async (to: () => Promise<FolderFileTarget>, placed: Map<File, LinkedFolderFile>) => {
    placeTarget.current = to;
    const entries = [...pendingAttachmentFilesRef.current].flatMap(([id, file]) => {
      const chip = attachmentsRef.current.find((attachment) => attachment.id === id);
      return chip ? [{ chip, file }] : [];
    });
    return placements.placeEach(entries, placed);
  }, [placements]);
  return { placements, placeAttachments };
}

function useEnqueueInitialDraftAttachments(
  draft: InitialSessionStateOptions['draft'],
  fileSelection: ReturnType<typeof useAttachmentFileSelection>,
  pendingAttachmentFilesRef: RefObject<Map<string, File>>,
  setAttachmentsState: Dispatch<SetStateAction<ComposerAttachment[]>>,
  setAttachmentEditSeq: Dispatch<SetStateAction<number>>,
) {
  const enqueueAttachments = useCallback(async (files: File[]) => {
    const selected = fileSelection.choose(files);
    if (!selected.length) return;
    draft?.holdCardSend(); // before the preview is read: the send must not leave without the file
    try {
      const queued = await Promise.all(
        selected.map(async ({ file, id }) => {
          if (!draft) pendingAttachmentFilesRef.current.set(id, file);
          const image = file.type.toLowerCase().startsWith('image/');
          // chip 点开看的内容,入列时就得在手上(#5269)。
          const preview = image ? undefined : await readAttachmentPreviewText(file);
          return {
            id,
            name: file.name,
            kind: image ? ('image' as const) : ('file' as const),
            mimeType: file.type,
            previewUrl: image ? URL.createObjectURL(file) : undefined,
            previewText: preview?.text,
            previewTruncated: preview?.truncated,
          };
        })
      );
      if (draft) draft.setPending([...draft.pending, ...queued.map((chip, index) => ({ chip, file: selected[index]!.file }))]);
      else setAttachmentsState((current) => [...current, ...queued]);
      setAttachmentEditSeq((seq) => seq + 1);
    } catch (error) {
      fileSelection.release(selected);
      for (const { id } of selected) pendingAttachmentFilesRef.current.delete(id);
      throw error;
    }
  }, [draft, fileSelection, setAttachmentsState]);
  return enqueueAttachments;
}

function useInitialDraftAttachmentRemoval(
  draft: InitialSessionStateOptions['draft'],
  pendingAttachmentFilesRef: RefObject<Map<string, File>>,
  placements: ReturnType<typeof useComposerFileUploads>,
  setAttachmentsState: Dispatch<SetStateAction<ComposerAttachment[]>>,
  setAttachmentEditSeq: Dispatch<SetStateAction<number>>,
) {
  const setAttachments = useCallback((next: ComposerAttachment[]) => {
    // ChatComposer 是从它手上那份(可能已经过期的)props 算出 next 的。发送中途点掉某个 chip 时,
    // 那份快照里可能还留着刚刚送达、已被 dropAttachment 移走的那一件 —— 原样写回去会把它**复活**成
    // 一个没有 File 撑着的 chip:发不出去、又让 hasTurnContent 恒真。所以只允许做减法:
    // 交集 = 用户还留着的 ∩ 确实还有 File 的。
    const kept = next.filter((attachment) => draft ? draft.pending.some(({ chip }) => chip.id === attachment.id) : pendingAttachmentFilesRef.current.has(attachment.id));
    const live = new Set(kept.map((attachment) => attachment.id));
    placements.keepOnly(live);
    setAttachmentsState((current) => {
      for (const attachment of current) {
        if (!live.has(attachment.id)) releaseAttachmentPreview(attachment);
      }
      return kept;
    });
    if (!draft) for (const id of [...pendingAttachmentFilesRef.current.keys()]) {
      if (!live.has(id)) pendingAttachmentFilesRef.current.delete(id);
    }
    setAttachmentEditSeq((seq) => seq + 1);
  }, [draft, placements, setAttachmentsState]);
  const dropAttachment = useCallback((id: string) => {
    pendingAttachmentFilesRef.current.delete(id);
    placements.forget(id);
    setAttachmentsState((current) => {
      const going = current.find((attachment) => attachment.id === id);
      if (going) releaseAttachmentPreview(going);
      return current.filter((attachment) => attachment.id !== id);
    });
  }, [placements, setAttachmentsState]);
  return { setAttachments, dropAttachment };
}

function useInitialDraftAttachments(
  draft: InitialSessionStateOptions['draft'],
  translate: InitialSessionTranslate,
) {
  const { attachments, fileSelection, setAttachmentsState } = useInitialDraftAttachmentSelection(draft);
  // 用户**自己**动过附件多少次(见 use-create-session-callback 的 deliveryErrorSubject)。
  const [attachmentEditSeq, setAttachmentEditSeq] = useState(0);
  // path-mention 通道:同一个队列,送达时放进首轮所在那个会话的文件夹(派成任务卡:那个群,建任务之前;否则:任务建好后
  // 这个 agent 的私聊,P3),进度在 chip 上,与任务内输入框同一套(use-composer-file-uploads.ts)。
  const pendingAttachmentFilesRef = useRef(new Map<string, File>());
  const attachmentsRef = useRef<ComposerAttachment[]>([]);
  const { placements, placeAttachments } = useInitialDraftAttachmentPlacement(
    pendingAttachmentFilesRef, attachmentsRef, setAttachmentsState, translate,
  );
  const enqueueAttachments = useEnqueueInitialDraftAttachments(
    draft, fileSelection, pendingAttachmentFilesRef, setAttachmentsState, setAttachmentEditSeq,
  );
  const { setAttachments, dropAttachment } = useInitialDraftAttachmentRemoval(
    draft, pendingAttachmentFilesRef, placements, setAttachmentsState, setAttachmentEditSeq,
  );
  const pendingAttachmentFiles = useCallback(
    () => draft ? draft.pending.map(({ chip, file }) => ({ id: chip.id, file })) : [...pendingAttachmentFilesRef.current].map(([id, file]) => ({ id, file })),
    [draft]
  );
  // chip 的 ×、送达都各自 revoke 了;唯独整棵子树被卸走时没人收 —— 那会把每张
  // 排过队的图的字节钉在 renderer 里直到进程退出。
  useEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);
  useEffect(() => () => {
    // Keyed previews belong to the draft or its submitted request, across page lifetimes.
    if (draft) return;
    for (const attachment of attachmentsRef.current) {
      releaseAttachmentPreview(attachment);
    }
  }, [draft]);
  const takeDraft = useCallback(() => {
    if (!draft) throw new Error('No shared creation draft');
    const submitted = draft.take();
    attachmentsRef.current = [];
    return submitted;
  }, [draft]);
  return {
    attachments,
    attachmentEditSeq,
    enqueueAttachments,
    pendingAttachmentFiles,
    dropAttachment,
    placeAttachments,
    retryAttachment: placements.retry,
    setAttachments,
    takeDraft,
  };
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
  translate: InitialSessionTranslate;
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
  translate: InitialSessionTranslate,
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
  const cliLoginMethod = signInMethod;
  /**
   * 「去登录」= 打开这一家的连接面板(#2507,与订阅页、资源库详情同一块),留在当前草稿:完成或取消后回到这里,
   * 输入、附件、任务选择都在。一个连接都没有时面板直接是「添加连接」表单。登哪台机器由面板按 `machine` 定。
   * 能走到这里的家都有一种能在咕咕里发起的登录(`cliLoginMethod`),所以都有这个面板(`agentOffersConnections`)。
   */
  const connections = useConnectionPanel();
  const openAgentAccount = useCallback((anchor?: HTMLElement) => {
    if (!providerId || !cliLoginMethod) return;
    const selectedAgent = agents?.find(item => item.id === providerId);
    if (agentSignsInOnly(selectedAgent)) connections.signIn(selectedAgent!, machine);
    else if (selectedAgent && agentOffersConnections(selectedAgent)) connections.show(selectedAgent, machine, anchor);
  }, [providerId, cliLoginMethod, connections.show, connections.signIn, agents, machine]);
  return { cliLoginMethod, connections, openAgentAccount };
}

function useInitialSessionVendorLoginNotice({
  providerId,
  needsVendorLogin,
  agentDisplayName,
  agents,
  setProviderOverride,
  showHarnessLoginRequired,
  cliLoginMethod,
  openAgentAccount,
  vendorLoginMethods,
}: {
  providerId: AgentProviderId | null;
  needsVendorLogin: boolean;
  agentDisplayName: string;
  agents: AgentPayload[] | undefined;
  setProviderOverride: ReturnType<typeof useEffectiveProvider>['setProviderOverride'];
  showHarnessLoginRequired: ReturnType<typeof useShowModal<'harnessLoginRequiredModal'>>;
  cliLoginMethod: ReturnType<typeof useInitialSessionAccountPanel>['cliLoginMethod'];
  openAgentAccount: ReturnType<typeof useInitialSessionAccountPanel>['openAgentAccount'];
  vendorLoginMethods: ReturnType<typeof resolveVendorLoginGate>['methodNames'];
}): void {
  // 上一家 —— 取消时回到它。用 ref 而不是 state:它只在切换发生时被读,不该驱动重渲染。
  const previousProviderRef = useRef<AgentProviderId | null>(null);
  // 同一家只提示一次,别在 catalog 每次刷新时重弹。
  const promptedProviderRef = useRef<AgentProviderId | null>(null);
  useEffect(() => {
    if (!providerId) return;
    if (!needsVendorLogin) {
      // 这一家现在不需要提示了(登上了 / 换成了别家)——把它从「已提示」里放出来,
      // 否则用户登录后又退出登录,第二次就不会再被提醒。
      if (promptedProviderRef.current === providerId) promptedProviderRef.current = null;
      previousProviderRef.current = providerId;
      return;
    }
    if (promptedProviderRef.current === providerId) return;
    promptedProviderRef.current = providerId;
    const previous = previousProviderRef.current;
    const previousName = previous
      ? agents?.find((agent) => agent.id === previous)?.name ?? previous
      : null;
    showHarnessLoginRequired({
      harnessName: agentDisplayName,
      previousHarnessName: previous && previous !== providerId ? previousName : null,
      authMethods: vendorLoginMethods,
      signInMethod: cliLoginMethod
        ? {
            id: cliLoginMethod.id,
            ...(cliLoginMethod.description ? { description: cliLoginMethod.description } : {}),
          }
        : null,
      onSuccess: (result) => {
        // 「去登录」把人送到抽屉的「账号」那一行(#6100) —— ❌ 不在这里再弹一个登录终端。
        if (result.action === 'sign-in') {
          openAgentAccount();
          return;
        }
        if (result.action !== 'revert') return;
        if (!previous || previous === providerId) return;
        setProviderOverride(previous);
      },
    });
  }, [
    providerId,
    needsVendorLogin,
    agentDisplayName,
    agents,
    setProviderOverride,
    showHarnessLoginRequired,
    cliLoginMethod,
    openAgentAccount,
    // 数组每次渲染都是新对象，进依赖表会每渲染都重跑；join 成一个字符串比的才是内容。
    vendorLoginMethods.join('\u0000'),
  ]);
}

function initialSessionPlatformNotice(
  platformCatalog: ReturnType<typeof usePlatformModelCatalog>,
  harnessCatalogState: ReturnType<typeof useHarnessModelCatalog>['state'],
  machineUnreachable: boolean,
  translate: InitialSessionTranslate,
) {
  // 一行说明,不是弹窗也不是阻断:分组为什么不在,用户有权知道 —— 主进程给原因码,这里翻成人话。
  // ❌ 不再原样转达主进程的原话:mac1 实测它可以是 `net::ERR_PROXY_CONNECTION_FAILED`(#6473 后续)。
  //
  // owner 2026-08-21:平台分组**没给这个引擎**时原先直接返回 null —— 一句解释都没有。可模型本
  // 就分「本地配的」和「咕咕提供的」两类(product spec「模型来源与 UI」),两类都拿
  // 不出来却一声不吭,用户看到的只是「模型选择器不见了」,读上去像界面坏了。所以分组不在时一定有
  // 一句定性 ——「没给这个引擎」也是宿主报的一个原因码(`not-routable`)。
  // ❌ 别再在这里自己编一句「咕咕模型尚未对 X 开通」:原来「已安排」那一面关掉分组时就这么写,
  //    而那时咕咕的模型明明对 X 开着,是界面自己没去读。
  // 宿主报的是原因码,这里按界面语言说成人话;认不出的原文(老版本宿主)❌ 上屏。
  // 机器没连上时同理:咕咕模型的目录也是问那台机器要的,问不到是机器离线的结果,❌ 说成「模型列表尚未就绪」再给个「重试」。
  // The sentence explains an empty picker. A harness with its own models and no Gugu group (Kiro, Antigravity) is not one.
  const ownModelsOnly = guguReasonInText(platformCatalog.catalogError ?? '') === 'not-routable'
    && harnessCatalogState.kind === 'ready' && harnessCatalogState.models.length > 0;
  const platformCatalogNotice = machineUnreachable || ownModelsOnly ? null : guguCatalogNotice(platformCatalog.catalogError, translate);
  const platformNotice = platformCatalogNotice?.text ?? null;
  return { platformCatalogNotice, platformNotice };
}

function initialSessionHarnessNoticeAction({
  navigate,
  providerId,
  machine,
  upgradeCodex,
  harnessNoticeMessage,
  harnessSignIn,
  agentDisplayName,
  sessionpageSurface,
  translate,
}: {
  navigate: ReturnType<typeof useNavigate>['navigate'];
  providerId: AgentProviderId | null;
  machine: InitialSessionState['machine'];
  upgradeCodex: boolean;
  harnessNoticeMessage: ReturnType<typeof harnessCatalogNotice>;
  harnessSignIn: (() => void) | null;
  agentDisplayName: string;
  sessionpageSurface: ReturnType<typeof sessionpageLegForCreation>;
  translate: InitialSessionTranslate;
}) {
  const openInstaller = () => {
    if (!providerId) return;
    openAgentAppDetail(navigate, providerId);
  };
  const harnessAction = upgradeCodex || harnessNoticeMessage?.action === 'install'
    ? (!machine && providerId ? { label: translate('sessionError.runtimeUpgradeOpenInstaller', { harnessName: agentDisplayName }), onClick: openInstaller } : undefined)
    : harnessNoticeMessage?.action === 'login'
      ? (harnessSignIn ? { label: translate('harnessLogin.signIn'), onClick: () => harnessSignIn() } : undefined)
      : harnessNoticeMessage?.action === 'retry' && providerId
        ? { label: translate('harnessCatalog.retry'), onClick: () => { void forceRefreshHarnessModelCatalog(providerId, sessionpageSurface, machine).catch((error: unknown) => log.error('Model catalog retry failed', { error })); } }
        : undefined;
  return harnessAction;
}

function useInitialSessionHarnessNotice({
  harnessCatalogState,
  harnessNoticeMessage,
  harnessNotice,
  guguRouteUnknown,
  navigate,
  providerId,
  machine,
  harnessSignIn,
  agentDisplayName,
  sessionpageSurface,
  translate,
}: {
  harnessCatalogState: ReturnType<typeof useHarnessModelCatalog>['state'];
  harnessNoticeMessage: ReturnType<typeof harnessCatalogNotice>;
  harnessNotice: InitialSessionState['harnessNotice'];
  guguRouteUnknown: boolean;
  navigate: ReturnType<typeof useNavigate>['navigate'];
  providerId: AgentProviderId | null;
  machine: InitialSessionState['machine'];
  harnessSignIn: (() => void) | null;
  agentDisplayName: string;
  sessionpageSurface: ReturnType<typeof sessionpageLegForCreation>;
  translate: InitialSessionTranslate;
}) {
  const harnessNoticeDetail = harnessCatalogState.kind === 'unavailable' ? harnessCatalogState.reason : null;
  // The catalog carries the verified failure fact; provider identity cannot diagnose its cause.
  const catalogStartupFailure = harnessCatalogState.kind === 'unavailable' && isCodexStartupFailure(harnessCatalogState);
  const upgradeCodex = catalogStartupFailure && codexNeedsUpgrade(harnessCatalogState);
  const harnessAction = initialSessionHarnessNoticeAction({
    navigate, providerId, machine, upgradeCodex, harnessNoticeMessage, harnessSignIn,
    agentDisplayName, sessionpageSurface, translate,
  });
  useSessionInputNotice(`session-catalog:${machine ?? 'local'}:${providerId ?? 'none'}:${sessionpageSurface}`, guguRouteUnknown
    ? undefined
    : !harnessNoticeMessage ? null
    : harnessCatalogState.kind === 'unknown' ? undefined : {
      title: catalogStartupFailure ? sessionStartupFailureCopy(harnessCatalogState, translate) : harnessNotice ?? undefined,
      ...(harnessNoticeMessage.cause ? { description: harnessNoticeMessage.cause } : {}),
      ...(harnessNoticeDetail ? { detail: { label: translate('harnessCatalog.causeDetail'), text: harnessNoticeDetail } } : {}),
      tier: 'error', action: harnessAction,
      diagnostic: harnessNoticeDetail ?? undefined,
    });
  return harnessNoticeDetail;
}

function useInitialSessionReadNotices({
  machine,
  providerId,
  sessionpageSurface,
  platformCatalog,
  platformCatalogNotice,
  platformNotice,
  providerError,
  agentsReading,
  harnessCatalog,
  translate,
}: {
  machine: InitialSessionState['machine'];
  providerId: AgentProviderId | null;
  sessionpageSurface: ReturnType<typeof sessionpageLegForCreation>;
  platformCatalog: ReturnType<typeof usePlatformModelCatalog>;
  platformCatalogNotice: ReturnType<typeof guguCatalogNotice>;
  platformNotice: InitialSessionState['platformNotice'];
  providerError: ReturnType<typeof useEffectiveProvider>['error'];
  agentsReading: ReturnType<typeof useAgents>;
  harnessCatalog: ReturnType<typeof useHarnessModelCatalog>;
  translate: InitialSessionTranslate;
}): void {
  useSessionInputNotice(`session-platform-catalog:${machine ?? 'local'}:${providerId ?? 'none'}:${sessionpageSurface}`,
    platformCatalogNotice?.retryable ? {
      title: platformNotice ?? undefined, diagnostic: platformCatalog.catalogError,
      action: { label: translate('harnessCatalog.retry'), onClick: () => platformCatalog.retry() },
    } : null);
  useSessionInputNotice(`session-provider:${machine ?? 'local'}:${providerId ?? 'none'}`, providerError ? {
    title: providerError,
  } : null);
  // The agents offered and this agent's model list stay what was read before when their re-read fails: said with a retry
  // (❌ the old list as current). Not read at all is the provider / catalog notices above.
  const { t: common } = useTranslation('common');
  // A harness re-read failure already raised the Gugu-models retry notice above (its catalog counts the harness): said once.
  const keptReadFailure = (agentsReading.state === 'value' ? agentsReading.error : null)
    ?? (platformCatalogNotice?.retryable ? null : harnessCatalog.refreshFailed);
  useSessionInputNotice(`session-kept-reads:${machine ?? 'local'}:${providerId ?? 'none'}:${sessionpageSurface}`, keptReadFailure ? {
    title: common('staleRead.failed'), tier: 'warning', diagnostic: keptReadFailure.message,
    action: { label: common('staleRead.retry'), onClick: () => {
      void agentsMetadata.refresh(machine);
      if (providerId) void harnessModelCatalog.refresh(machine, providerId, sessionpageSurface);
    } },
  } : null);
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
  const [issueContext, setIssueContext] = useState<string | null>(null);
  // Kept where the session view is, for the same reason: a new folder, another computer or a visit elsewhere keeps the pick.
  const [localPermissionMode, setLocalPermissionMode] = useState<GuguPermissionMode | null>(null);
  const permissionModeOverride = (draft ? draft.permissionMode : localPermissionMode) ?? handed?.permissionMode ?? null;
  const setPermissionModeOverride = draft ? draft.setPermissionMode : setLocalPermissionMode;
  const [issueContextEditorOpen, setIssueContextEditorOpen] = useState(false);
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
  const [issueMentionContexts, setIssueMentionContexts] = useState<Record<string, string>>({});
  const setIssueMentionContext: InitialSessionState['setIssueMentionContext'] = (token, context) =>
    setIssueMentionContexts((current) => {
      if (context === null) {
        const next = { ...current };
        delete next[token];
        return next;
      }
      return { ...current, [token]: context };
    });
  return {
    prompt, setPrompt, mentionContext, setMentionContext, issueContext, setIssueContext,
    permissionModeOverride, setPermissionModeOverride, issueContextEditorOpen, setIssueContextEditorOpen,
    modelOverrides, setModelOverrides, fastModeDraft, setFastModeDraft, platformModelOverrides, setPlatformModelOverrides,
    effortOverrides, setEffortOverrides, pickedEffortOverride, setPickedEffortOverride,
    issueMentionContexts, setIssueMentionContexts, setIssueMentionContext,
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
  translate: InitialSessionTranslate;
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
    prompt, setPrompt, mentionContext, setMentionContext, issueContext, setIssueContext,
    permissionModeOverride, setPermissionModeOverride, issueContextEditorOpen, setIssueContextEditorOpen,
    modelOverrides, setModelOverrides, fastModeDraft, setFastModeDraft, platformModelOverrides, setPlatformModelOverrides,
    effortOverrides, setEffortOverrides, pickedEffortOverride, setPickedEffortOverride,
    issueMentionContexts, setIssueMentionContexts, setIssueMentionContext,
  } = useInitialSessionDraftSettings(draft, initialPrompt, handed);
  const {
    attachments, attachmentEditSeq, enqueueAttachments, pendingAttachmentFiles, dropAttachment,
    placeAttachments, retryAttachment, setAttachments, takeDraft,
  } = useInitialDraftAttachments(draft, translate);
  useInitialSessionProjectReset(projectId, () => {
    if (resetPromptOnProjectChange) {
      // ❌ 不清 providerOverride:agent 选的是「谁来干」,不是项目的属性。从前这里连它一起清,
      // 于是「点了 Claude、还没发送、换个项目」就退回出厂偏好(#5973 报票人踩的正是这一类)。
      setPrompt('');
      setModelOverrides({});
      setPlatformModelOverrides({});
      setEffortOverrides({});
      setPickedEffortOverride(undefined);
    }
    setIssueContext(null);
    setIssueContextEditorOpen(false);
    setIssueMentionContexts({});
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
  const { cliLoginMethod, connections, openAgentAccount } =
    useInitialSessionAccountPanel(signInMethod, providerId, agents, machine);
  useInitialSessionVendorLoginNotice({
    providerId, needsVendorLogin, agentDisplayName, agents, setProviderOverride,
    showHarnessLoginRequired, cliLoginMethod, openAgentAccount, vendorLoginMethods,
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
  const harnessNoticeDetail = useInitialSessionHarnessNotice({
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
    issueContext,
    setIssueContext,
    permissionMode,
    setPermissionMode: setPermissionModeOverride,
    autoApprove,
    issueContextEditorOpen,
    setIssueContextEditorOpen,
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
    harnessNoticeDetail,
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
    issueMentionContexts,
    setIssueMentionContext,
  };
}

function useAgentCapabilities(providerId: AgentProviderId | null): AgentCapabilities | null {
  const agents = useAgents();
  if (!providerId || agents.state !== 'value') return null;
  return agents.value.find((agent) => agent.id === providerId)?.capabilities ?? null;
}

function toLinkedIssueMentionItem(issue: LinkedIssue): MentionItem {
  const token = issueMentionToken(issue.provider, issue.identifier);
  return {
    id: token,
    label: token,
    name: issue.displayIdentifier ?? issue.identifier,
    kind: 'issue',
    description: issue.title,
    icon: <IntegrationIcon provider={issue.provider} size={13} />,
  };
}

function promptHasIssueMention(text: string, token: string): boolean {
  return extractIssueMentionTargets(text).some((target) => target.token === token);
}

/** 框此刻是哪件事、标签长什么样(见 ComposerVerbTag);标签上画所选 agent 的标,所以给成 agent 的函数。 */
export interface ComposerVerbLook {
  tone: 'task';
  tag: (agentId: string | undefined) => ReactNode;
}

interface InitialSessionFieldProps {
  state: InitialSessionState;
  linkedIssue?: LinkedIssue;
  includeIssueContextByDefault: boolean;
  enableMentions?: boolean;
  onPromptBlur?: () => void;
  /** 给成函数 = 随所选 agent 变(「想让 Claude 做点什么？」)。 */
  placeholder?: string | ((agentName: string) => string);
  /** 这一框是一件事(新任务 / 定时任务,gugu-dev#181):框换那件事的色,标签排在输入行最前面。 */
  verb?: ComposerVerbLook;
  textareaClassName?: string;
  showAutoApproveToggle?: boolean;
  /**
   * 这一面收不收附件。「已安排」不收:它存的只是一句话,附件没有地方落 —— 摆着「+」、拖进来照收,
   * 一保存就悄悄没了,是个假控件。false = 不画「+」、拖放与粘贴文件都不接(长文本粘贴照旧是文字)。
   */
  enableAttachments?: boolean;
  /** When provided, renders the send button inline in the composer toolbar. */
  onSubmit?: () => void;
  /** Whether the inline send button is enabled. Ignored when onSubmit is absent. */
  canSubmit?: boolean;
}

type InitialSessionTranslate = ReturnType<typeof useSessionMessages>['translate'];

function useInitialSessionAgentOptions(
  agents: AgentPayload[] | null,
  state: Pick<InitialSessionState, 'providerSelectionSurface'>,
  remoteCreateForActions: boolean,
  translate: InitialSessionTranslate,
) {
  const installingAgents = useInstallingAgents();
  // spec 群页 (owner): provider selector lives in the composer toolbar (下方小按钮), next to
  // Model / 询问 — not as a big full-width row above the input.
  // @@@task-fusion (#2802) — 每个 agent 自带安装读数,从前这里把它扔了:于是列表
  // 扁平一列、全部可选,点中没装的 agent 只会在会话启动时炸(owner 实遇)。口径见
  // `agent-availability-groups`,两个 composer 入口共用一份,免得同一个选择器两处表现不同。
  // #6101:读的是四态 `reading`(去装 / 去修 / 重新选一份是三件不同的事),❌ 不再看 `status`。
  const agentOptions = useMemo<ComposerAgentOption[] | null>(
    () => agents &&
      sortAgentsByAvailability(
        agents.flatMap((a) => {
          // 会话形态按引擎定（见 `sessionpageLegFor` 抬头）：开关只在**两条腿都能跑**时择一，
          // 只有一条腿的引擎跟着自己那条走 —— ❌ 不因为开关拨在另一边就从选择器里消失。
          const leg = sessionpageLegFor(a.capabilities.sessionpage, state.providerSelectionSurface ?? 'tui');
          return leg === null ? [] : [a];
        })
      )
        .map((a) => ({
          id: a.id,
          name: a.name,
          icon: <AgentIcon id={a.id} size={16} className="rounded-sm" />,
          // 没装的 agent 不是 disabled —— 它有动作:点它去装。
          // 别的机器(#6264):分组照那台机器的读数(useAgents 已换成它报的),与本机同一套四态。
          // 那里没装的照样可选 —— 建会话时那台机器当场装(behavior gugu-server 第 6 条);
          // ❌ 给本机的「去装」:那只会装到这台电脑上。自动来源的 Codex 在创建预检时也能修复。
          disabled: remoteCreateForActions && a.reading === 'detected-but-broken' && !canRepairCodex(a),
          groupLabel: agentGroupLabel(a.reading, translate),
          action: isAgentSelectable(a.reading) || remoteCreateForActions || canRepairCodex(a)
            ? undefined
            : agentRowAction(installingAgents.has(a.id), translate),
        })),
    [agents, installingAgents, state.providerSelectionSurface, remoteCreateForActions, translate]
  );
  return agentOptions;
}

function useInitialSessionIssueEditor(
  state: InitialSessionState,
  linkedIssue: LinkedIssue | undefined,
  editorApiRef: RefObject<PromptEditorRef | null>,
  syncingEditorTextRef: RefObject<boolean>,
  localMentionItemsRef: RefObject<MentionItem[]>,
) {
  useEffect(() => {
    const editor = editorApiRef.current;
    if (!editor || editor.getText() === state.prompt) return;
    syncingEditorTextRef.current = true;
    try {
      editor.setText(state.prompt);
    } finally {
      syncingEditorTextRef.current = false;
    }
  }, [state.prompt]);

  const linkedIssueMention = useMemo(
    () => (linkedIssue ? toLinkedIssueMentionItem(linkedIssue) : null),
    [linkedIssue]
  );

  useEffect(() => {
    const editor = editorApiRef.current;
    if (!editor || !linkedIssueMention) return;

    if (!state.issueContext) {
      editor.removeMention(linkedIssueMention.id);
      return;
    }

    if (!promptHasIssueMention(editor.getText(), linkedIssueMention.id)) {
      editor.prependMention(linkedIssueMention);
    }
  }, [linkedIssueMention, state.issueContext, state.prompt]);
  const handleComposerInputChange = useCallback(
    (text: string) => {
      state.setPrompt(text);
      state.setMentionContext(localSessionMentionHiddenContext(text, localMentionItemsRef.current));
      if (syncingEditorTextRef.current || !linkedIssueMention || !state.issueContext) return;

      if (!promptHasIssueMention(text, linkedIssueMention.id)) {
        state.setIssueContext(null);
      }
    },
    [linkedIssueMention, state]
  );
  return handleComposerInputChange;
}

function useInitialSessionMentionActions({
  renderAgentMentionIcon,
  agentCreationToolsByEngine,
  enableMentions,
  editorApiRef,
  localMentionItemsRef,
  remoteMachine,
  translate,
  attachFiles,
}: {
  renderAgentMentionIcon: RenderMentionIcon;
  agentCreationToolsByEngine: ReturnType<typeof useSessionAgentCreationTools>['byEngine'];
  enableMentions: boolean;
  editorApiRef: RefObject<PromptEditorRef | null>;
  localMentionItemsRef: RefObject<MentionItem[]>;
  remoteMachine: InitialSessionState['machine'];
  translate: InitialSessionTranslate;
  attachFiles?: (files: File[]) => void;
}) {
  const renderMentionIcon = useCallback<RenderMentionIcon>((attrs) => {
    const { id, kind } = attrs;
    if (kind === 'custom') return renderAgentMentionIcon(attrs);
    if (kind !== 'issue') return null;
    const target = parseIssueMentionToken(id);
    if (!target) return null;
    return <IntegrationIcon provider={target.provider} size={12} />;
  }, [renderAgentMentionIcon]);

  // Automation prompts use this field as a plain text input. Keep their existing contract while
  // the normal New task composer shares the session mention provider with in-session ACP chat.
  const localSessionMentionProvider = useMemo(
    () =>
      enableMentions
        ? createLocalSessionMentionProvider({
            creationToolsByEngine: agentCreationToolsByEngine,
          })
        : null,
    [agentCreationToolsByEngine, enableMentions]
  );

  // 侧栏会话行拖进来 = 与 @ 弹层同一枚 pill(behavior session-page「把会话拖成 @」)。这里还要**先记账**:
  // 隐藏上下文按 token 回查这枚条目才拿得到 `session_message` 的地址,而拖拽这条路一次 @ 弹层都没开过。
  const { dataDropTypes, onDataDropped } = useSessionMentionDrop({
    provider: localSessionMentionProvider,
    editorApiRef,
    attachFiles,
    dropFolder: (path) => {
      if (remoteMachine) toast({ title: translate('chat.folderDropUnsupportedTitle'), variant: 'destructive' });
      else editorApiRef.current?.insertMention(pathMention(path));
    },
    onMentionResolved: useCallback((item: MentionItem) => {
      const known = new Map(localMentionItemsRef.current.map((entry) => [entry.label, entry]));
      known.set(item.label, item);
      localMentionItemsRef.current = [...known.values()];
    }, []),
  });

  const mentionProvider = useMemo<ContextMentionProvider | undefined>(() => {
    const localProvider = localSessionMentionProvider;
    if (!localProvider) return undefined;
    return {
      // Only local sessions. The linked issue's pill is owned by the effect above, which
      // prepends and removes it as `state.issueContext` attaches and detaches; offering it here
      // too would let the popup insert a duplicate at the caret, or insert one that the effect
      // then deletes because the context is not attached.
      async search(query: string): Promise<MentionItem[]> {
        const localItems = await localProvider.search(query);
        // The popup query narrows, so a peer the user already inserted may be absent from the
        // next result. Remember what we have seen for this composer, so the hidden-context
        // builder can still resolve every token in the text.
        const knownItems = new Map(localMentionItemsRef.current.map((item) => [item.label, item]));
        for (const item of localItems) {
          if (item.role === 'agent') knownItems.set(item.label, item);
        }
        localMentionItemsRef.current = [...knownItems.values()];
        return localItems;
      },
    };
  }, [localSessionMentionProvider]);
  return { renderMentionIcon, mentionProvider, dataDropTypes, onDataDropped };
}

function useInitialSessionContextThresholds(
  state: InitialSessionState,
  remoteMachine: InitialSessionState['machine'],
) {
  const contextThresholds = useContextThresholds(state.provider, remoteMachine, state.contextChoice, state.setContextChoice && (async (choice, effort) => {
    const selection = composerModelSelection(choice.model);
    if (choice.model !== composerSelectedOptionId(state)) {
      if (selection.source === 'platform') state.setPlatformModel(selection.modelId, effort);
      else state.setModel(selection.modelId || null, effort);
    }
    state.setContextChoice?.(choice);
  }));
  return contextThresholds;
}

function useInitialSessionFileActions(
  state: Pick<InitialSessionState, 'acceptsImageAttachments' | 'enqueueAttachments'>,
  translate: InitialSessionTranslate,
) {
  const handleFiles = useCallback((files: File[], source?: 'paste' | 'drop') => {
    const accepted = state.acceptsImageAttachments === false ? files.filter((file) => !file.type.startsWith('image/')) : files;
    if (sendsCompressed('agent', source)) accepted.forEach(registerPastedScreenshot);
    if (accepted.length < files.length) toast({ title: translate('customModels.imagesUnsupported'), variant: 'destructive' });
    if (accepted.length === 0) return;
    // ❌ 不写成裸 `void promise`:这条链里任何一步抛出都会变成一次没人看见的 unhandled rejection,
    // 屏幕上只表现为「文件掉进去了什么都没发生」。
    state.enqueueAttachments(accepted).catch((error: unknown) => {
      log.error('Failed to queue attachments', { error });
    });
  }, [state, translate]);
  const handleAttachPicked = useCallback((e: ChangeEvent<HTMLInputElement>) => {
    handleFiles(Array.from(e.target.files ?? []));
    // 允许连续挑同一个文件:不清空的话第二次 change 不触发。
    e.target.value = '';
  }, [handleFiles]);
  return { handleFiles, handleAttachPicked };
}

function useInitialSessionDirectoryDrop(
  state: Pick<InitialSessionState, 'projectId'>,
  remoteMachine: InitialSessionState['machine'],
  editorApiRef: RefObject<PromptEditorRef | null>,
  translate: InitialSessionTranslate,
) {
  /**
   * 拖进来的是**文件夹**:不进附件通道(它没有可上传的字节,进去只能静默消失),
   * 落成正文里一条路径引用 —— 与终端/文本框拖文件夹写路径同一个意图,只是这里有 pill 可用。
   * 聊天附件通道(IM)与别的机器上的会话都到不了:正文里的本机路径那边没有,私聊文件夹收不下文件夹 ⇒ 响亮报错,❌ 静默丢。
   */
  const handleDirectoriesDropped = useCallback(
    (files: File[], entries: FileSystemDirectoryEntry[]) => {
      if (files.length === 0) return;
      if (remoteMachine) {
        if (!usesSshLink(remoteMachine)) {
          toast({ title: translate('chat.folderDropUnsupportedTitle'), description: translate('chat.folderDropUnsupportedDescription'), variant: 'destructive' });
          return;
        }
        const projectId = state.projectId;
        const workspaceId = projectId ? asMounted(getProjectStore(projectId))?.data.repositoryWorkspaceId : null;
        if (!projectId || !workspaceId) {
          toast({ title: translate('composer.attachmentUploadFailed'), variant: 'destructive' });
          return;
        }
        void (async () => {
          const projects = rpcOn(remoteMachine).projects;
          const acquired = await projects.acquireProjectWorkspace(projectId, workspaceId);
          if (!acquired.success) throw new Error('The task workspace is not available');
          try {
            for (const entry of entries) {
              const path = await pushSessionDirectory({ deviceId: remoteMachine, projectId, workspaceId }, entry);
              editorApiRef.current?.insertMention({ id: path, label: path, kind: 'file', name: entry.name });
            }
          } finally {
            await projects.releaseProjectWorkspace(projectId, workspaceId);
          }
        })().catch((error: unknown) => {
          log.warn('New task folder placement failed', { error: String(error) });
          const code = (error as { code?: string })?.code;
          toast({ title: translate('composer.attachmentUploadFailed'), description: translate(code === 'folder_too_large'
            ? 'composer.attachmentFolderTooLarge' : code === 'host_update_required' ? 'composer.attachmentHostUpdateRequired'
              : 'composer.attachmentUploadFailed', { limit: formatBytes(REMOTE_WORKSPACE_MAX_FILE_BYTES) }), variant: 'destructive' });
        });
        return;
      }
      for (const file of files) {
        const mention = droppedDirectoryMention(file);
        if (mention) editorApiRef.current?.insertMention(mention);
      }
    },
    [remoteMachine, state.projectId, translate]
  );
  return handleDirectoriesDropped;
}

function initialSessionToolbar(
  state: InitialSessionState,
  selectedAgentName: string,
  translate: InitialSessionTranslate,
) {
  const grokPermissionNotice = state.provider === 'grok' ? (
    <span
      role="status"
      title={translate('sessionSettings.grokPermissionWarning')}
      className="min-w-0 max-w-[28rem] truncate px-1 text-xs text-foreground-destructive"
    >
      {translate('sessionSettings.grokPermissionWarning')}
    </span>
  ) : undefined;

  // 「终端 | 通用」经 toolbarExtra 进底排(给不给见 `sessionViewOffered`)。选不了的那一头留在原地、
  // 灰掉并说明原因(`sessionViewLock`),❌ 凭空消失(owner 2026-08-21)。
  const sessionViewControl = state.sessionViewOffered ? (
    <SessionViewControl
      value={state.sessionView}
      onChange={state.setSessionView}
      lock={state.sessionViewLock}
      agentName={selectedAgentName}
      disabled={!state.provider}
    />
  ) : undefined;

  return sessionViewControl || grokPermissionNotice ? (
    <>
      {sessionViewControl}
      {grokPermissionNotice}
    </>
  ) : undefined;
}

function useInitialSessionAttachments(
  state: InitialSessionState,
  remoteMachine: InitialSessionState['machine'],
  editorApiRef: RefObject<PromptEditorRef | null>,
  translate: InitialSessionTranslate,
  enableAttachments: boolean,
) {
  /** Task attachment chips. */
  const attachInputRef = useRef<HTMLInputElement | null>(null);
  const handleAttach = useCallback(() => {
    attachInputRef.current?.click();
  }, []);
  // 掉进 composer 的文件都变成**附件 chip**(#5269,owner 2026-09-08:「你应该把他当作附件处理」)。
  // ❌ 不往正文里插一条路径 pill —— 那是把传输方式摆到用户脸上。
  const { handleFiles, handleAttachPicked } = useInitialSessionFileActions(state, translate);
  const handleDirectoriesDropped = useInitialSessionDirectoryDrop(state, remoteMachine, editorApiRef, translate);

  // 点开一枚 chip 看里面是什么(#5269,owner 2026-09-09:「点击怎么没法展开预览啊,文件也是」)。
  // ⚠️ 这一格从前**根本没接**这个回调 —— 于是新建会话页的 chip 一枚都点不开,而那正是他每天
  // 打开就看见的那一面。
  const [attachmentViewer, setAttachmentViewer] = useState<ComposerAttachment | null>(null);

  return {
    attachInputRef,
    handleAttachPicked,
    handleFiles,
    attachmentProps: {
      onAttach: enableAttachments ? handleAttach : undefined,
      onImageFilesDropped: enableAttachments ? handleFiles : undefined,
      onFilesDropped: enableAttachments ? handleFiles : undefined,
      onDirectoriesDropped: enableAttachments ? handleDirectoriesDropped : undefined,
      onRetryAttachment: state.retryAttachment,
      attachments: state.attachments,
      onAttachmentsChange: enableAttachments ? state.setAttachments : undefined,
      onViewAttachment: (att: ComposerAttachment, cell: HTMLElement) => {
        if (!openComposerImage(att, cell)) setAttachmentViewer(att);
      },
    },
    viewerProps: {
      open: !!attachmentViewer,
      onOpenChange: (open: boolean) => {
        if (!open) setAttachmentViewer(null);
      },
      name: attachmentViewer?.name,
      text: attachmentViewer?.previewText,
      truncated: attachmentViewer?.previewTruncated,
    },
  };
}

function initialSessionModelControls(
  state: InitialSessionState,
  modelOptions: ReturnType<typeof useComposerModelOptions>,
  refreshHarnessModels: ReturnType<typeof useHarnessModelOptions>['refresh'],
  modelPreparationNotice: ReturnType<typeof useCodexPreparationNotice>,
  contextThresholds: ReturnType<typeof useContextThresholds>,
  modelFooter: ReturnType<typeof useComposerModelFooter>,
) {
  return {
    modelOptions: modelOptions === undefined ? null : modelOptions,
    modelUnknown: modelOptions === undefined || !state.modelKnown,
    registerModelMenuCommand: registerComposerModelCommand,
    onModelMenuOpen: refreshHarnessModels,
    modelMenuNotice: modelPreparationNotice,
    // 编解码都在装配那份里(@@@composer-model-assembly)—— 这里只把分好的两路写回
    // **本页自己的**两套 state。❌ 别把 state 也合过去:那两套决定 spawn 走哪条路,
    // 会话页只有一个活会话,合起来只能靠 surface flag 在里面分叉。
    selectedModel: composerSelectedOptionId(state),
    onModelChange: (optionId: string, effortId?: string, effortPicked?: boolean) => {
      const selection = composerModelSelection(optionId);
      if (selection.source === 'platform') state.setPlatformModel(selection.modelId, effortId, effortPicked);
      else state.setModel(selection.modelId || null, effortId, effortPicked);
    },
    effortOptionsForModel: state.effortOptionsForModel,
    // 一个模型都拿不到时,「模型」那一行改放一枚「登录解锁 X」的标签,点了开登录终端。
    // ❌ 不靠左边工具栏那句「需要先登录」代劳:它离模型控件隔了半个底排,
    //    人在模型那里找不到任何交代(owner 2026-08-26 实测)。
    // 底部「管理模型 / 升级解锁更多模型」(#7056),三个模型菜单同一份。
    ...modelFooter,
    contextThresholds,
    effortOptions: state.effortOptions,
    selectedEffort: state.effort ?? undefined,
    onEffortChange: (effortId: string) => state.setEffort(effortId || null),
    fastMode: state.fastMode,
    onFastModeChange: state.setFastMode,
    renderFastModeHint: fastModeHint(state.fastTokenMultiplier),
    defaultEffort: state.defaultEffort ?? undefined,
    pickedEffort: state.pickedEffort,
  };
}

function initialSessionComposerHeading(
  state: InitialSessionState,
  placeholder: InitialSessionFieldProps['placeholder'],
  verb: InitialSessionFieldProps['verb'],
  selectedAgentName: string,
) {
  // Keep the unavailable id in state for the diagnostic below, but do not hand it to
  // ChatComposer as a selected option: its selected agents must have a capabilities payload.
  return {
    placeholder: (typeof placeholder === 'function' ? placeholder(selectedAgentName) : placeholder) ??
      'Describe what the agent should do, or use / to select a prompt...',
    tone: verb?.tone,
    leading: verb?.tag(state.providerError ? undefined : (state.provider ?? undefined)),
    selectedAgent: state.providerError ? undefined : (state.provider ?? undefined),
  };
}

/** The agent and model controls' words, kept once read and drawn while they are read again (@@@last-shown-controls). */
function useInitialSessionLastShown(
  state: InitialSessionState,
  agentsReading: ReturnType<typeof useAgents>,
  modelOptions: ReturnType<typeof useComposerModelOptions>,
  machineOnline: boolean,
) {
  const agents = agentsReading.state === 'value' ? agentsReading.value : undefined;
  const reading = agentsReading.state !== 'error' && machineOnline && !state.providerError;
  const known = state.modelKnown && Boolean(agents && modelOptions);
  const now = reading && known && modelOptions
    ? shownControls({
        agent: agents?.find((agent) => agent.id === state.provider),
        modelOptions, optionId: composerSelectedOptionId(state) || undefined, platformModel: state.platformModel,
        efforts: state.effortOptions, effort: state.effort, defaultEffort: state.defaultEffort,
      })
    : null;
  return useLastShownControls(state.machine, state.controlsFrom, now, reading && !known);
}

export function InitialSessionField({
  state,
  linkedIssue,
  includeIssueContextByDefault,
  enableMentions = true,
  onPromptBlur,
  placeholder,
  verb,
  textareaClassName,
  showAutoApproveToggle = true,
  enableAttachments = true,
  onSubmit,
  canSubmit = false,
}: InitialSessionFieldProps) {
  const { translate } = useSessionMessages();
  const { navigate } = useNavigate();
  const editorApiRef = useRef<PromptEditorRef | null>(null);
  const syncingEditorTextRef = useRef(false);
  const localMentionItemsRef = useRef<MentionItem[]>([]);
  const { value: promptLibrary, overrides } = usePromptLibrary();
  const { options: harnessModelOptions, refresh: refreshHarnessModels, preparation, state: harnessCatalogState } = useHarnessModelOptions(state.provider, sessionpageLegOfView(state.sessionView));
  const modelPreparationNotice = useCodexPreparationNotice(preparation);
  const agentsReading = useAgents();
  const agents = agentsReading.state === 'value' ? agentsReading.value : null;
  const remoteHost = useLibraryHost().remote;
  const remoteCreateForActions = remoteHost !== null;
  // Whether the agent list will answer here (a place is held for it). #6264 a machine not connected is not asked: nothing
  // is held for it (why it is unreachable is the machine's notice).
  const agentOptionsLoading = !state.providerKnown && agentsReading.state !== 'error' && remoteHost?.online !== false;
  const { byEngine: agentCreationToolsByEngine, renderMentionIcon: renderAgentMentionIcon } = useSessionAgentCreationTools();
  const selectedAgentName = composerOwnTierAgentName(agents, state.provider);
  // owner:平台额度这件事在 UI 上的核心标志,就是 composer 的模型下拉里多出咕咕提供的模型。
  // 它们与用户自己那档并列在同一个下拉里(不是另开一个选择器),每条自带积分标注。
  //
  // 一张平的清单(owner 11-25):咕咕的模型不带标签,用户自己配的行带标签(Coding Plan 写家名、按量 key 写域名)。
  // 翻译与图标由装配那边给成品 —— `platform-model-options` 自己不碰 i18n(它同时被黑盒 e2e 引用),
  // 也够不到 React。
  // 装配在 `useComposerModelOptions` 里(@@@composer-model-assembly),两个入口共用一份。
  const modelFooter = useComposerModelFooter(state.platformModels, state.machine);
  const modelOptions = useComposerModelOptions(
    harnessModelOptions,
    state.platformModels,
    state.provider,
    state.machine,
    null,
    composerSelectedOptionId(state)
  );
  const agentOptions = useInitialSessionAgentOptions(agents, state, remoteCreateForActions, translate);
  const lastShown = useInitialSessionLastShown(state, agentsReading, modelOptions, remoteHost?.online !== false);
  const installingAgents = useInstallingAgents();
  // Install starts here, under first run's card; the pick is kept, so the agent is the one in use once it is ready. One
  // Gugu cannot install on this system, or whose program the person named (installing would not change what runs),
  // opens its page, which says how.
  const installAgent = (id: AgentProviderId) => {
    if (installingAgents.has(id)) return;
    const agent = agents?.find((item) => item.id === id);
    if (!agent || !managedInstallOption(agent.installOptions, undefined) || namedProgram(agent.used)) return openAgentAppDetail(navigate, id);
    state.setProvider(id);
    installAgents([id]).catch((error: unknown) => toast({ title: messageForUser(error), variant: 'destructive' }));
  };
  const defaultIssueContext = useMemo(
    () => (linkedIssue ? buildIssueContextText(linkedIssue) : null),
    [linkedIssue]
  );

  // Auto-inject issue context whenever the linked issue changes.
  useEffect(() => {
    state.setIssueContext(includeIssueContextByDefault ? defaultIssueContext : null);
  }, [defaultIssueContext, includeIssueContextByDefault]);

  const resolvedCapabilities = useAgentCapabilities(state.provider);
  // An unavailable provider stays in state so the error can name it, but its payload may contain
  // incomplete capability fields (for example autoApprove: null). Capability-driven controls must
  // treat that state as absent instead of dereferencing a partial payload before the error renders.
  const capabilities = state.providerError ? null : resolvedCapabilities;
  const canToggleAutoApprove = agentSupportsAutoApprove(capabilities);

  const handleComposerInputChange = useInitialSessionIssueEditor(
    state, linkedIssue, editorApiRef, syncingEditorTextRef, localMentionItemsRef,
  );

  const remoteMachine = state.machine;
  const { renderMentionIcon, mentionProvider, dataDropTypes, onDataDropped } = useInitialSessionMentionActions({
    renderAgentMentionIcon,
    agentCreationToolsByEngine,
    enableMentions,
    editorApiRef,
    localMentionItemsRef,
    remoteMachine,
    translate,
    attachFiles: enableAttachments ? (files) => handleFiles(files) : undefined,
  });

  // gugu-dev#1644: the selected harness's own commands (its probed catalog, the same list a running session of it reports),
  // ahead of the prompts as in a session. The new agent takes them from its first message on.
  const noticeReadFailure = useSlashCommandReadNotice();
  const querySlashItems = useCallback(
    async (query: string, requery = false) => {
      const normalized = query.trim().toLowerCase();
      noticeReadFailure(harnessCatalogState, normalized, requery);
      const sections = { commands: translate('chat.commands'), skills: translate('chat.skills'),
        prompts: translate('chat.promptCommandsGroup') };
      const items = groupSlashItems(
        filterSlashCommands(catalogCommandItems(harnessCatalogState), normalized),
        promptSlashItems(promptLibrary, overrides, sections.prompts, normalized, true),
        sections,
      );
      const reported = (harnessCatalogState.kind === 'ready' || harnessCatalogState.kind === 'auth-required')
        && harnessCatalogState.commands !== undefined;
      return { items, emptyLabel: reported && !items.length ? translate('chat.noMatchingCommands') : undefined };
    },
    [harnessCatalogState, promptLibrary, overrides, translate, noticeReadFailure]
  );

  const permissionModeOptions = composerPermissionModeOptions({
    state,
    translate,
    selectedAgentName,
    showAutoApproveToggle,
    canToggleAutoApprove,
  });

  const contextThresholds = useInitialSessionContextThresholds(state, remoteMachine);
  const { attachInputRef, handleAttachPicked, handleFiles, attachmentProps, viewerProps } = useInitialSessionAttachments(
    state, remoteMachine, editorApiRef, translate, enableAttachments,
  );
  const toolbarExtra = initialSessionToolbar(state, selectedAgentName, translate);

  return (
    <Field>
      {state.connectionPanel}
      <input
        ref={attachInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={handleAttachPicked}
      />
      {/* The group page and the New session page use the same composer as a session, so they carry
          the same region marker: ← lands the keyboard in here (behavior session-page「键盘导航」), and
          `session.focusComposer` (⇧Esc) — a no-op on these pages until now — starts working too. */}
      <div
        data-region="composer"
        className={nativeComposerAppearance}
        onBlur={onPromptBlur}
      >
        <ChatComposer
          editorOptions={{ clearOnSubmit: false }}
          canSubmit={canSubmit}
          showSubmitButton={!!onSubmit}
          {...initialSessionComposerHeading(state, placeholder, verb, selectedAgentName)}
          onSubmit={() => onSubmit?.()}
          onInputChange={handleComposerInputChange}
          editorApiRef={editorApiRef}
          mentionProvider={mentionProvider}
          renderMentionIcon={renderMentionIcon}
          queryCommands={querySlashItems}
          onCommand={runPromptCommand}
          agentOptions={agentOptions}
          agentOptionsLoading={agentOptionsLoading}
          lastShown={lastShown}
          onAgentChange={(id) => state.setProvider(id as AgentProviderId)}
          onAgentAction={remoteCreateForActions ? undefined : (id) => installAgent(id as AgentProviderId)}
          {...initialSessionModelControls(state, modelOptions, refreshHarnessModels, modelPreparationNotice, contextThresholds, modelFooter)}
          permissionModeOptions={withAutoReviewHint(permissionModeOptions, state.provider, state.autoReviewCostSource ?? 'unknown')}
          selectedPermissionMode={permissionModeOptions ? state.permissionMode : undefined}
          onPermissionModeChange={(modeId) => {
            if (isGuguPermissionMode(modeId)) state.setPermissionMode(modeId);
          }}
          {...attachmentProps}
          dataDropTypes={dataDropTypes}
          onDataDropped={onDataDropped}
          toolbarExtra={toolbarExtra}
          className={textareaClassName}
        />
        <AttachmentViewerDialog {...viewerProps} />

      </div>
    </Field>
  );
}
