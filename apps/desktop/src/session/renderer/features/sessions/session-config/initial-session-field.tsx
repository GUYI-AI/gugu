import { SessionExpressionButton } from '@/components/chat/SessionExpressionPicker';
import { CreationSetting, type CreationHosts } from '../agent-creation-body';
import { createPortal } from 'react-dom';
import { VoiceChatComposer as ChatComposer } from '@/components/chat/VoiceChatComposer';
import { registerComposerModelCommand } from '@renderer/lib/commands/composer-model-command';
import { composerPermissionModeOptions } from './initial-session-derive';
import { IsolatedRunRow } from './isolated-run-row';
import { withAutoReviewHint } from '../acp/auto-review-permission-hint';
import { isGuguPermissionMode } from '@gugu/session-core/acp/client';
import type { AgentProviderId } from '@gugu/session-plugins/agents';
import { nativeComposerAppearance } from '@renderer/lib/chat/native-chat-appearance.css';
import { AttachmentViewerDialog } from '@gugu/session-ui/react/components';
import type { ComposerAgentOption, ComposerAttachment, ContextMentionProvider, MentionItem, PromptEditorRef } from '@gugu/session-ui/react/components';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { canRepairCodex } from '../codex-preflight';
import { openComposerImage } from '@/lib/imageViewer';
import { sessionpageLegFor } from '@shared/core/sessions/provider-selection';
import { shownControls, useLastShownControls } from './last-shown-controls';
import { IntegrationIcon } from '@renderer/features/integrations/integration-icon';
import { usePromptLibrary } from '@renderer/features/library/prompts/use-prompt-library';
import { promptSlashItems, runPromptCommand } from '@renderer/features/library/prompts/prompt-slash-items';
import { catalogCommandItems, filterSlashCommands, groupSlashItems } from '@renderer/features/sessions/acp/slash-command-matching';
import { useSlashCommandReadNotice } from '@renderer/features/sessions/acp/slash-command-read-notice';
import { AgentIcon } from '@renderer/lib/components/agent-icon';
import { agentGroupLabel, agentRowAction, isAgentSelectable, sortAgentsByAvailability } from '@renderer/lib/components/agent-availability-groups';
import { useInstallingAgents } from '@renderer/lib/stores/use-agent-installation-statuses';
import { sessionpageLegOfView } from '@shared/core/sessions/sessions';
import { SessionViewControl } from './session-view-control';
import { log } from '@renderer/utils/logger';
import { useCodexPreparationNotice } from '@renderer/lib/stores/use-codex-preparation-notice';
import { useHarnessModelOptions } from './use-harness-model-options';
import { fastModeHint } from './fast-mode-hint';
import { useLibraryHost } from '@renderer/features/library/library-host';
import { useAgents } from '@renderer/lib/stores/use-agents';
import { openAgentAppDetail } from '@renderer/features/apps/agent-app-detail-navigation';
import { managedInstallOption } from '@renderer/features/settings/agents-page/agent-source-actions';
import { namedProgram } from '@renderer/features/settings/agents-page/installation-sources';
import { installAgents } from '@/components/firstRun/agent-installer';
import { messageForUser } from '@/lib/userFacingError';
import { useNavigate } from '@renderer/lib/layout/navigation-provider';
import { Field } from '@renderer/lib/ui/field';
import { agentSupportsAutoApprove, type AgentCapabilities, type AgentPayload } from '@shared/core/agents/agent-payload';
import { parseIssueMentionToken } from '@shared/core/issues/issue-context';
import { rpcOn } from '@renderer/lib/ipc';
import { toast } from '@renderer/lib/hooks/use-toast';
import { asMounted, getProjectStore } from '@renderer/features/projects/stores/project-selectors';
import { pushSessionDirectory, usesSshLink } from '@/lib/files/sshFolderDrop';
import { formatBytes } from '@renderer/utils/formatBytes';
import { droppedDirectoryMention, pathMention } from '@renderer/lib/drag-files';
import { createLocalSessionMentionProvider, localSessionMentionHiddenContext } from '@renderer/lib/chat/local-session-mention-provider';
import { useSessionAgentCreationTools } from '@renderer/lib/chat/use-session-agent-creation-tools';
import { useSessionMentionDrop } from '@renderer/lib/chat/use-session-mention-drop';
import { REMOTE_WORKSPACE_MAX_FILE_BYTES } from '@gugu/session-core/session-record/contract';
import {
  composerModelSelection,
  composerSelectedOptionId,
  useComposerModelFooter,
  composerOwnTierAgentName,
  useComposerModelOptions,
} from './use-composer-model-options';
import { useContextThresholds } from './use-context-thresholds';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { registerPastedScreenshot } from '@/lib/pastedScreenshot';
import { sendsCompressed } from '@/lib/files/compressImage';
import type { SessionTranslate } from '@renderer/localization/use-session-messages';
import type { InitialSessionState } from './initial-session-section';

type RenderMentionIcon = NonNullable<Parameters<typeof ChatComposer>[0]['renderMentionIcon']>;



function useAgentCapabilities(providerId: AgentProviderId | null): AgentCapabilities | null {
  const agents = useAgents();
  if (!providerId || agents.state !== 'value') return null;
  return agents.value.find((agent) => agent.id === providerId)?.capabilities ?? null;
}

/** 框此刻是哪件事、标签长什么样(见 ComposerVerbTag);标签上画所选 agent 的标,所以给成 agent 的函数。 */
export interface ComposerVerbLook {
  tone: 'task';
  tag: (agentId: string | undefined) => ReactNode;
}

interface InitialSessionFieldProps {
  selectorHost?: CreationHosts;
  state: InitialSessionState;
  enableMentions?: boolean;
  onPromptBlur?: () => void;
  /** 给成函数 = 随所选 agent 变(「想让 Claude 做点什么？」)。 */
  placeholder?: string | ((agentName: string) => string);
  /** 这一框是一件事(新任务 / 定时任务,gugu-dev#181):框换那件事的色,标签排在输入行最前面。 */
  verb?: ComposerVerbLook;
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


function useInitialSessionAgentOptions(
  agents: AgentPayload[] | null,
  state: Pick<InitialSessionState, 'providerSelectionSurface'>,
  remoteCreateForActions: boolean,
  translate: SessionTranslate,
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

function useInitialSessionPromptEditor(
  state: InitialSessionState,
  editorApiRef: RefObject<PromptEditorRef | null>,
  localMentionItemsRef: RefObject<MentionItem[]>,
) {
  useEffect(() => {
    const editor = editorApiRef.current;
    if (editor && editor.getText() !== state.prompt) editor.setText(state.prompt);
  }, [state.prompt]);

  return useCallback(
    (text: string) => {
      state.setPrompt(text);
      state.setMentionContext(localSessionMentionHiddenContext(text, localMentionItemsRef.current));
    },
    [state]
  );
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
  translate: SessionTranslate;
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
  translate: SessionTranslate,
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
  translate: SessionTranslate,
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
            ? 'composer.attachmentFolderTooLarge'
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
  translate: SessionTranslate,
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

  // 继续使用原有模式可用性和锁定原因。
  const sessionViewControl = state.sessionViewOffered ? (
    <SessionViewControl
      value={state.sessionView}
      onChange={state.setSessionView}
      lock={state.sessionViewLock}
      agentName={selectedAgentName}
      disabled={!state.provider}
    />
  ) : undefined;

  return { sessionViewControl, grokPermissionNotice };
}

function useInitialSessionAttachments(
  state: InitialSessionState,
  remoteMachine: InitialSessionState['machine'],
  editorApiRef: RefObject<PromptEditorRef | null>,
  translate: SessionTranslate,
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
  selectorHost,
  enableMentions = true,
  onPromptBlur,
  placeholder,
  verb,
  showAutoApproveToggle = true,
  enableAttachments = true,
  onSubmit,
  canSubmit = false,
}: InitialSessionFieldProps) {
  const { translate } = useSessionMessages();
  const { navigate } = useNavigate();
  const editorApiRef = useRef<PromptEditorRef | null>(null);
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
  const resolvedCapabilities = useAgentCapabilities(state.provider);
  // An unavailable provider stays in state so the error can name it, but its payload may contain
  // incomplete capability fields (for example autoApprove: null). Capability-driven controls must
  // treat that state as absent instead of dereferencing a partial payload before the error renders.
  const capabilities = state.providerError ? null : resolvedCapabilities;
  const canToggleAutoApprove = agentSupportsAutoApprove(capabilities);

  const handleComposerInputChange = useInitialSessionPromptEditor(state, editorApiRef, localMentionItemsRef);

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
  const { sessionViewControl, grokPermissionNotice } = initialSessionToolbar(state, selectedAgentName, translate);
  const toolbarExtra = selectorHost ? grokPermissionNotice : sessionViewControl || grokPermissionNotice
    ? <>{sessionViewControl}{grokPermissionNotice}</> : undefined;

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
        {/* 单行输入框只为加号预留了左侧宽度。可展开的终端切换器单独占一行。 */}
        {selectorHost && sessionViewControl && <div className="mb-2 flex justify-center">{sessionViewControl}</div>}
        <ChatComposer
          compactDesktop={selectorHost !== undefined}
          inlineImages={selectorHost !== undefined}
          renderSelectors={selectorHost === undefined ? undefined : ({ agent, model, permission }) =>
            <>
              {selectorHost.primary && createPortal(<>
                <CreationSetting field="harness" missing={!state.provider}>{agent}</CreationSetting>
                <CreationSetting field="model" missing={!composerSelectedOptionId(state) && (!state.provider || !state.modelKnown || !modelOptions)}>{model}</CreationSetting>
              </>, selectorHost.primary)}
              {selectorHost.access && createPortal(<CreationSetting field="access">{permission}</CreationSetting>, selectorHost.access)}
            </>}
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
          permissionMenuFooter={state.sandboxOffered ? <IsolatedRunRow on={state.sandbox} onChange={state.setSandbox} /> : undefined}
          {...attachmentProps}
          dataDropTypes={dataDropTypes}
          onDataDropped={onDataDropped}
          toolbarExtra={toolbarExtra}
          beforeSubmit={selectorHost &&
            <SessionExpressionButton editor={editorApiRef} addFiles={handleFiles}
              attachable={enableAttachments && state.acceptsImageAttachments !== false} />}
        />
        <AttachmentViewerDialog {...viewerProps} />

      </div>
    </Field>
  );
}
