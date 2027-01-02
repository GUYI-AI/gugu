import { SessionExpressionButton } from '@/components/chat/SessionExpressionPicker';
import { useSessionIdentityPlace } from '../../sidebar/sidebar-identity-card';
import { TailValue } from '../../sidebar/sidebar-identity-tail';
import { useThisDeviceId } from '@/store/thisDevice';
import { showModal } from '@renderer/lib/modal/modal-provider';
import { VoiceCallControl } from '../voice-call/voice-call-control';
import { registerComposerModelCommand } from '@renderer/lib/commands/composer-model-command';
import type { SessionContextChoice } from '@shared/core/sessions/session-config';
import { useContextThresholds } from '../session-config/use-context-thresholds';
import { usePermissionMenu } from '@renderer/features/sessions/session-config/use-permission-menu';
import { withAutoReviewHint } from './auto-review-permission-hint';
import { customModelAcceptsImages, customModelEffortCapability, customModelEfforts, customModelOptionId, customModelRefFromOption, customModelServedEntry, runtimeModelId } from '@gugu/session-core/models/custom-model';
import { useReplica } from '@/lib/replica';
import { customModels } from '@renderer/features/sessions/session-config/custom-models';
import { AnnotationTray } from '../annotations/annotation-tray';
import { annotatedSend, sessionAnnotations } from '../annotations/session-annotations';
import { annotationImageId, currentAnnotationImages, isAnnotationImage, prepareAnnotationImages } from '../annotations/annotation-images';
import { useSessionInputNotice, type SessionInputNotice } from '../session-input-notice';
import { SessionWakeSteps } from '../session-wake-steps';
import { isCodexStartupFailure, sessionStartupFailureCopy } from '../session-input-failure-copy';
import { codexStartupKind, isCodexProviderStartupKind } from '@gugu/core/local/codex-startup-failure.mjs';
import { keepComposerDraft, takeComposerDraft } from './keep-composer-draft';
import { useSessionInputAccount } from '@/lib/outbox/kinds/sessionInput';
import { appendToDraft } from '@/store/chatContext';
import { registerNativeComposer } from '@/lib/nativeComposerHandoff';
import { canQueueNativeInput } from './queue-native-input';
import { composerCanSubmit } from './composer-can-submit';
import { sendComposerInput } from './send-composer-input';
import { SessionInputQueue } from '@/components/chat/SessionInputQueue';
import { sessionLifeView } from '../stores/session-life-views';
import { useSessionPromptEditor } from './use-session-prompt-editor';
import { consumeSessionQuote, getSessionQuote, quotedSessionPrompt } from './session-quote-draft';
import { composerTurnText } from './inline-image-turn';
import type {
  ComposerAgentOption,
  ComposerAttachment,
  ComposerModelOption,
  PromptEditorRef,
} from '@gugu/session-ui/react/components';
import { observer } from 'mobx-react-lite';
import { dockCreatedComposer } from '../creation-composer-motion';
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { SurfaceShownContext } from '@/lib/retainedSurface';
import { createPortal } from 'react-dom';
import { CodexPreparationStatus } from './codex-preparation-status';
import { sessionRegistry } from '@renderer/features/sessions/stores/session-registry';
import { usePromptLibrary } from '@renderer/features/library/prompts/use-prompt-library';
import { composerLayerHoldsFocus, sessionNavigationFocus } from '@renderer/features/sidebar/session-navigation-focus';
import { useComposerEntryFocus } from '@/lib/composerEntryFocus';
import { usePaneContext } from '@renderer/features/tabs/pane-context';
import { AgentConversationComposer as ChatComposer } from '@renderer/lib/chat/agent-conversation-view';
import { AgentIcon } from '@renderer/lib/components/agent-icon';
import {
  agentGroupLabel,
  sortAgentsByAvailability,
} from '@renderer/lib/components/agent-availability-groups';
import { toast } from '@renderer/lib/hooks/use-toast';
import { rpc } from '@renderer/lib/ipc';
import type { AcpMcpStatus } from '@gugu/session-core/acp';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { wakeCloudOnEdit } from '@renderer/features/remote-hosts/use-wake-cloud-once';
import { isEmbedVisible } from '@renderer/lib/portal-container';
import { platformModelIdFromRuntimeOption, platformOptionId } from '@/session/shared/platform-model-id';
import { openComposerImage } from '@/lib/imageViewer';
import { scheduleSlotShown, SessionScheduleSlot } from '../session-schedule-chip';
import { sessionComposerFrameLiftClassName, sessionComposerTrayClassName, sessionComposerTrayStyle } from '../session-composer-styles';
import { useSessionSchedules } from '@renderer/features/automations/use-session-schedules';
import { toComposerPermission } from './composer-permission';
import { useHostAskBand } from '@renderer/features/apps/use-session-host-ask';
import { SessionHostQuestion } from '@renderer/features/apps/session-host-question';
import { PasswordRequestDock, SessionPasswordRequest, useRunAwaitingAnswer } from '@renderer/features/apps/session-password-request';
import { useComposerAttachActions, useComposerAttachments } from './use-composer-attachments';
import { runPromptCommand } from '@renderer/features/library/prompts/prompt-slash-items';
import { useComposerMentions, useComposerSlashItems } from './use-composer-mentions';
import { useAgents } from '@renderer/lib/stores/use-agents';
import { log } from '@renderer/utils/logger';
import { agentSteersActiveAcpTurn } from '@shared/core/agents/agent-payload';
import type { AcpChatStore } from './acp-chat-store';
import {
  localizePermissionModeOptions,
  PERMISSION_TIER_LABEL_KEYS,
  sessionPermissionModeOptions,
  selectedPermissionModeId,
} from './permission-mode-options';
import { IsolatedRunRow } from '../session-config/isolated-run-row';
import { liveSettingOptions } from '../session-config/live-setting-options';
import {
  effortSourceFor,
  localizeEffortOptions,
  platformEffortFacts,
  resolveComposerTargetEfforts,
  resolveEffortCatalog,
  shownCustomEffort,
} from '@renderer/features/sessions/session-config/effort-options';
import {
  composerModelSelection,
  useComposerModelFooter,
  composerOwnTierAgentName,
  composerSelectedOptionId,
  useComposerModelOptions,
} from '@renderer/features/sessions/session-config/use-composer-model-options';
import { ownModelTierOptions } from '@renderer/features/sessions/session-config/own-model-tier';
import { harnessCatalogNotice, harnessCatalogToOptions } from '@renderer/features/sessions/session-config/harness-model-field';
import {
  usePlatformModelCatalog,
} from '@renderer/features/sessions/session-config/platform-model-catalog';
import { failureText } from '@renderer/features/sessions/gugu-reason';
import { sessionBillingRoute, runningPlatformModelId, unavailablePlatformModelId } from '@renderer/features/sessions/session-config/platform-model-selection';
import { planModelSwitch } from '@renderer/features/sessions/session-config/model-switch-plan';
import { findSessionHostBridge } from '@renderer/lib/electron-api';
import { SessionReloadConfirm } from '@renderer/features/sessions/session-reload-confirm';
import { lastLiveEffort, pickedEffort, rememberLiveEffort, rememberPickedEffort } from '@renderer/features/sessions/session-config/last-live-effort';
import { requestSessionReload } from '@renderer/features/sessions/request-session-reload';
import {
  confirmReasonFor,
  reloadRequestFor,
  type RestartTarget,
} from '@renderer/features/sessions/pending-setting-restart';
import {
  McpSessionPanelAdapter,
  type McpSessionPanelAdapterServer,
  type McpSessionPanelAdapterSkill,
} from '@renderer/features/mcp/components/mcp-session-panel-adapter';
import { CONTEXT_COMMAND, invokesCommand, clientSlashCommand } from '@gugu/session-core/acp/commands';
import { Shield, Sparkles, Terminal, X } from '@/lib/icons';
import { DetailsRow } from '@/components/details/DetailsParts';
import { SessionViewContext } from '../session-view-context';
import { openSessionDetails } from '../open-session-details';
import '../agent-creation.css';
import { Button } from '@renderer/lib/ui/button';
import { classifyProviderPermissionMode, launchPermissionTier, type TurnAnnotation } from '@gugu/session-core/acp/client';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { agentOffersFastMode, customModelFastSupported, fastTokenMultiplier, sessionFastMode } from '../session-config/fast-mode';
import { fastModeHint } from '../session-config/fast-mode-hint';
import { useAgentAuthStatus } from '@renderer/lib/stores/use-agent-auth-status';
import { useCodexPreparationNotice } from '@renderer/lib/stores/use-codex-preparation-notice';
import { useHarnessModelCatalog } from '@renderer/lib/stores/use-harness-model-catalog';
import { startupPlaceholderKey } from './startup-placeholder';
import { declaredMessageKey } from '@renderer/localization/declared-message-key';
import { platformMembershipChangedEvent } from '@shared/core/agents/platform-model';


// ── Composer for a single store ────────────────────────────────────────────────
//
// Keyed by conversationId in the parent so that drafts, focus, and editor state
// reset when switching conversations — the same isolation the old remount gave.

function canChangeModel(capabilities: unknown, options: Record<string, ComposerModelOption> | null, id: string, enableFast?: true): boolean {
  return !!capabilities && (!enableFast || options?.[id]?.modelFeatures?.fastSupported === true);
}

export const ComposerForStore = observer(function ComposerForStore({
  store,
  editorApiRef,
  composerSlot,
  onRevealQuote,
  onViewAttachment,
  onScrollToBottom,
  modelMenuRequest,
  onModelMenuRequest,
  permissionMenuRequest,
  onMembershipLockChange,
}: {
  store: AcpChatStore;
  editorApiRef: RefObject<PromptEditorRef | null>;
  composerSlot: HTMLElement;
  onRevealQuote?: (source: string) => void;
  /** 面板要把模型菜单打开(「这个模型要会员」那一行上的「换模型」):每变一次开一次。 */
  modelMenuRequest: number;
  onModelMenuRequest: () => void;
  /** 面板要把权限档菜单打开(「这个模型不支持 Auto」那一行上的「更换权限」):每变一次开一次。 */
  permissionMenuRequest: number;
  /** 这条会话正在用的咕咕模型要开会员了(#7056):报给面板,由它挂那一行条件。null = 没有。 */
  onMembershipLockChange: (lock: { modelName: string } | null) => void;
  /** 点开一枚附件 chip 看里面是什么(#5269)。图片看图,文本看内容。 */
  onViewAttachment: (att: ComposerAttachment, cell: HTMLElement) => void;
  /** Keep a newly sent prompt or stop result visible in the transcript. */
  onScrollToBottom?: () => void;
}) {
  const { locale, translate } = useSessionMessages();
  const life = sessionLifeView(store.runtimeSessionId);
  const thisDeviceId = useThisDeviceId();
  const callMachine = machineRegistry.machineOf(store.runtimeSessionId);
  // 这个任务给自己排的定时:有就在输入框上沿挂一条托盘放那颗芯片,输入框往上压住它的下沿(与芯片读同一份缓存)。
  const scheduleMachine = machineRegistry.machineOf(store.projectId);
  const schedules = useSessionSchedules(scheduleMachine, store.sessionId);
  const { fileInputRef, attachments, attachmentsRef, setAttachments, fileSelection, fileUploads } = useComposerAttachments(store, translate);
  // #7199 a sleeping cloud computer wakes when you type or attach here. A restored draft is nobody typing.
  const wakeOnEdit = () => wakeCloudOnEdit(scheduleMachine);
  const annotationDraft = sessionAnnotations.forSession(store.sessionId);
  /** 发送时附件还没传完:在等(发送键禁用、输入框上方一句话);有一件没成:不发,说一句。 */
  const [inputFailure, setInputFailure] = useState<SessionInputNotice | null>(null);
  useSessionInputNotice(`session-settings:${store.sessionId}`, inputFailure && { ...inputFailure, attempt: inputFailure });
  const reportInputFailure = useCallback((title: string, diagnostic?: unknown, description?: string) => {
    // 宿主 / harness 回了原话就说原话(与起会话失败那一页同一个 failureText),❌ 换成一句「没能完成」—— 那等于什么都没说。
    setInputFailure({ title, description: description ?? (isCodexStartupFailure(diagnostic)
      ? sessionStartupFailureCopy(diagnostic, translate)
      : typeof diagnostic === 'string' && diagnostic.trim()
        ? failureText(diagnostic, translate)
        : translate('sessionError.settingFailedRetry')), diagnostic });
  }, [translate]);
  const inputAccount = useSessionInputAccount();
  const draftMachine = machineRegistry.sessionOwner(store.runtimeSessionId, store.projectId);
  const sendingRef = useRef(false);
  const promptEditor = useSessionPromptEditor(store, editorApiRef, onRevealQuote);
  const { value: promptLibrary, overrides: promptOverrides } = usePromptLibrary();

  // Autofocus when the slot becomes available — only while the session page is on screen. 宿主把它常驻挂载在
  // 对话页后面(隐藏);启动时恢复会话在后台挂上这里,抢走对话页输入框的焦点,用户打的字进了看不见的这一格。
  const { isFocusedPane } = usePaneContext();
  useComposerEntryFocus('session:' + store.runtimeSessionId, isFocusedPane && isEmbedVisible(), () => {
    sessionNavigationFocus.setFocusLayer('composer');
    editorApiRef.current?.focus();
  });
  const shouldAutoFocus = isFocusedPane && sessionNavigationFocus.focusLayer !== 'nav';
  useEffect(() => {
    if (!shouldAutoFocus || !isEmbedVisible() || composerLayerHoldsFocus()) return;
    editorApiRef.current?.focus();
  }, [shouldAutoFocus]);

  useEffect(() => {
    const editor = editorApiRef.current;
    if (!editor || store.queuedPromptEdit || editor.getText() === store.draftText) return;
    editor.setText(store.draftText);
  }, [store, store.draftText, store.queuedPromptEdit?.id]);

  /**
   * 发出去。附件还在传 ❌ 等:交给这一轮带着走(`handOver`),气泡第一帧就画本机的图;有一件失败就不发,
   * 那一件的 chip 上写着为什么、能重试。
   */
  const sendWhenReady = useCallback(
    async (value: string, deliver: (text: string, annotations: TurnAnnotation[] | undefined, onAccepted: () => void) => Promise<void>) => {
      if (sendingRef.current) return;
      sendingRef.current = true;
      const annotated = annotationDraft.items;
      try {
        const retained = currentAnnotationImages(annotated, attachmentsRef.current);
        fileUploads.keepOnly(new Set(retained.map(item => item.id)));
        setAttachments(retained);
        prepareAnnotationImages(annotated, fileUploads);
        const leaving = { files: [] as ComposerAttachment[], putBack: undefined as ((attach: () => void) => void) | undefined, taken: false };
        await sendComposerInput(annotatedSend(value, annotated, locale), {
          started: onScrollToBottom,
          hasFailedAttachments: () => attachmentsRef.current.some(att => att.state === 'error'),
          attachedFiles: () => attachmentsRef.current.filter(att => fileUploads.has(att.id)).length,
          deliver: async (text, annotations, accepted) => {
            // The send leaves now: the words and their pictures go with it, and the composer is empty for the next draft.
            leaving.files = attachmentsRef.current;
            setAttachments([]);
            leaving.putBack = takeComposerDraft(store, editorApiRef);
            const ids = leaving.files.map(att => att.id);
            const files = await fileUploads.handOver(ids);
            return deliver(composerTurnText(text, ids, id => files.get(id), translate('composer.inlineImage')), annotations, accepted);
          },
          committed: () => {
            leaving.taken = true;
            annotationDraft.submitted(annotated);
            for (const att of leaving.files) fileUploads.forget(att.id);
          },
        });
        // A send that failed hands its pictures and words back, ahead of anything added since.
        if (leaving.putBack && !leaving.taken) leaving.putBack(() => setAttachments(current => [...leaving.files, ...current]));
        // 只在本机发起时选择跟随；等待期间的上翻优先，提交完成不再改阅读位置。
      } finally {
        sendingRef.current = false;
      }
    },
    [fileUploads, store, onScrollToBottom, editorApiRef, setAttachments, annotationDraft, locale, translate]
  );

  const submitProviderPrompt = useCallback(
    // The words and pictures leave the composer as the send goes (a failed send puts them back); the quote stays until
    // the outbox accepts the send.
    (value: string, insert = false) => {
      // A leading quote turns a known command into ordinary text. Leave it for the next message instead.
      const advertised = store.commands;
      const keepQuote = CONTEXT_COMMAND.test(value) || (advertised.length > 0 && invokesCommand(value, advertised));
      const id = store.draftSubmissionId, quote = keepQuote ? null : getSessionQuote(store);
      return sendWhenReady(value, (text, annotations, onAccepted) =>
        store.submitPrompt(quotedSessionPrompt(text, quote), [], id, annotations, insert, () => {
          onAccepted();
          consumeSessionQuote(store, quote);
        })
      );
    },
    [store, sendWhenReady]
  );

  const handleStop = useCallback(() => {
    onScrollToBottom?.();
    store.stop();
  }, [onScrollToBottom, store]);

  // D-31 The host's ask for this agent (an App install) is the session timeline's, not the runtime's: shown first — read off
  // the settlements this page's feed already holds.
  const hostSession = sessionRegistry.get(store.sessionId)?.sessions.get(store.sessionId);
  const sessionRecord = hostSession?.data;

  const runningCustomModel = sessionRecord?.customModel;
  const customReading = useReplica(customModels, [machineRegistry.machineOf(store.projectId) ?? null]);
  const customRecords = customReading.state === 'value' ? customReading.value : undefined;
  const customConnection = customRecords?.find(({ id }) => id === runningCustomModel?.connectionId);
  const customFeatures = customConnection?.models.find(({ id }) => id === runningCustomModel?.modelId);
  const acceptsImages = !runningCustomModel || customModelAcceptsImages(customFeatures);
  const hostBand = useHostAskBand(store.runtimeSessionId, hostSession, store.hostSettlements,
    note => store.setDraftText(appendToDraft(store.draftText, note)));
  const resolveHostAsk = hostBand?.resolve;
  const run = useRunAwaitingAnswer(store.runtimeSessionId, store.hostSettlements);
  const permissionRequest =
    hostBand?.request ?? toComposerPermission(store.permissionQueue[0], translate, (id) => store.hasActiveToolCall(id), sessionRecord?.providerId);
  const permissionRequestId = permissionRequest?.requestId;
  // A tool approval is answered first; a run's card takes the composer once none is waiting.
  const heldRun = permissionRequest ? null : run;
  const handleResolvePermission = useCallback(
    (optionId: string, note?: string) => {
      if (resolveHostAsk) return resolveHostAsk(optionId, note);
      if (!permissionRequestId) return;
      return store.resolvePermission(permissionRequestId, optionId, note);
    },
    [store, permissionRequestId, resolveHostAsk]
  );


  /**
   * 权限档 / 思考档 —— 与模型那一维**不同**:它们不需要事前预判。
   *
   * 模型必须在调用**之前**判出「热不了」(活会话对不在清单里的模型当场拒),所以那一维有
   * `planModelSwitch`。这两维的答案是**运行时自己送回来的**(`restart_required`)——
   * ⇒ 不是它们比模型简单,是**它们的信息到得更早**。所以这里没有、也不该有第二套预判。
   *
   * ## ⚠️ 为什么这里**没有**接一条「确认+重启」
   *
   * #5556 那句「必须先重启会话」出在这两维上,而根因不是缺一条重启线 —— 是 pi 的声明写错了:
   * 那两维**本来就能热改**(2026-09-13 裸 ACP 实测:同一条活会话逐档设、下一轮上游载荷里的
   * `reasoning_effort` 跟着变且可逆)。声明改对之后,`restart_required` 在这两维上**到不了**。
   *
   * 而全仓声明 `reload-session` 的只有**模型**那一维(qwen,#6182 实测;pi 那一格已量成热的),
   * 那一维由 `planModelSwitch` 那条确认+重启接好了。⇒ 给这两维再造一套「确认框 + 把目标值带进新会话」的机制,
   * 今天**没有任何触发得到它的路径**,那是拿复杂度换零行为。
   * 判据 `pi/acp.test.ts` 钉住这件事:哪天有人把这两维声明回 `reload-session`,它会红,
   * 并把人指到这里。
   *
   * 例外是权限一维**声明了** `reload-session` 的家(dsh,活进程经 ACP 改不了档):那条 `restart_required` 是预期的,
   * 走与换模型同一个确认框与同一条宿主重开(见下面 `handleModeChange`)。
   *
   * ⇒ 所以万一它在别处到了(声明漂了),这里**响亮报错并说出是哪一维**,
   * ❌ 不再弹那句「必须先重启会话」—— 那句话点不到任何东西,正是 #5556 本身。
   */
  const reportUnwiredRestart = useCallback(
    (dimension: 'permission' | 'effort', requestedValue: string) => {
      reportInputFailure(translate('chat.settingRestartUnwiredTitle'), undefined, translate('chat.settingRestartUnwiredBody', {
          dimension,
          target: requestedValue,
        }));
    },
    [reportInputFailure, translate]
  );

  const { handleAttach, attachFiles, attachDirectories, handleFileInputChange } = useComposerAttachActions({
    store, translate, acceptsImages, editorApiRef, fileInputRef, fileSelection, fileUploads, setAttachments,
  });

  const composerShown = useContext(SurfaceShownContext);
  useLayoutEffect(() => {
    if (composerShown && !store.isTransient) return dockCreatedComposer(store.sessionId, composerSlot);
  }, [composerShown, composerSlot, store]);
  useEffect(() => keepComposerDraft(store, draftMachine, inputAccount),
    [store, draftMachine, inputAccount]);
  useEffect(() => {
    if (!composerShown) return;
    return registerNativeComposer(store.runtimeSessionId, async draft => {
      await attachFiles(draft.files ?? []);
      store.setDraftText(appendToDraft(store.draftText, draft.text));
    });
  }, [store, composerShown, attachFiles]);

  const handleAttachmentsChange = useCallback(
    (visible: ComposerAttachment[]) => {
      const next = [...visible, ...attachmentsRef.current.filter(item => isAnnotationImage(item.id) && item.state !== 'error' && !visible.some(kept => kept.id === item.id))];
      fileUploads.keepOnly(new Set(next.map((attachment) => attachment.id)));
      setAttachments(next);
    },
    [fileUploads, setAttachments]
  );

  const { mentionProvider, dataDropTypes, onDataDropped, renderMentionIcon } = useComposerMentions({
    store, editorApiRef, composerSlot, attachFiles, translate,
  });

  const agentsReading = useAgents();
  const agents = agentsReading.state === 'value' ? agentsReading.value : undefined;
  // @@@task-fusion (#2802) — 这个面板的选择器是 `agentLocked`(ACP 不允许会话中途换 agent),
  // 只渲染成一个禁用图标按钮、列表根本不展开,所以这里**不**接安装动作 —— 接了也是死代码。
  // 分组口径仍与 initial-session-section 共用,见 `agent-availability-groups`。
  const agentOptions = useMemo<ComposerAgentOption[] | null>(
    () =>
      agents ? sortAgentsByAvailability(agents).map((a) => ({
        id: a.id,
        name: a.name,
        icon: <AgentIcon id={a.id} size={16} className="rounded-sm" />,
        groupLabel: agentGroupLabel(a.reading, translate),
      })) : null,
    [agents, translate]
  );

  const providerId = sessionRecord?.providerId ?? null;
  const agent = agents?.find((candidate) => candidate.id === providerId);
  const agentName = agent?.name ?? providerId ?? '';
  const providerCapabilities = agent?.capabilities;
  const customFast = runningCustomModel
    ? customModelFastSupported(customConnection, runningCustomModel.modelId, agent)
    : false;

  // 这家能不能插话(#6574):插不了的,插入就先停当前这一轮,由宿主按同一份能力声明执行。
  const sendNowSteers = agentSteersActiveAcpTurn(providerCapabilities);
  const queuedPrompts = useMemo(
    () => store.queuedPrompts.map((prompt) => ({ ...prompt, sendNowSteers })),
    [store.queuedPrompts, sendNowSteers]
  );
  const handleSendQueuedPromptNow = useCallback(
    (id: string) => store.sendQueuedPromptNow(id),
    [store]
  );

  // 载入期输入框里那句占位话归谁 —— 判据在 `startup-placeholder.ts`。
  const startupPlaceholder = startupPlaceholderKey({
    historyLoading: store.historyLoading,
    noticeKey: providerCapabilities?.acp.startup?.noticeKey,
  });
  const startupPlaceholderKeyValue = declaredMessageKey(startupPlaceholder, 'ACP startup notice');
  const firstMessageHint = store.awaitingFirstMessage ? translate('composer.messagePlaceholder') : undefined;
  // 会话内的「咕咕提供的模型」目录 —— 与新建任务那侧同一个 hook、同一份真值。
  // 档位下拉与「当前选中哪一行」必须读同一张表 —— 两处各查一次,改一处漏一处就会
  // 出现「摆着三档,却哪一档都没选中」。
  const providerPermissionModeMap = providerCapabilities?.autoApprove.modes;

  // Orca's plan mode: not a tier but a mode over the recorded one — `/plan` enters it, the 「计划」 chip's × returns to the tier.
  // Read live while the session runs (the agent may leave plan itself), from the record while it is stopped.
  const planModeId = providerPermissionModeMap?.['read-only'] ? providerPermissionModeMap.plan?.id : undefined;
  const tierModeId = sessionRecord?.permissionMode ? providerPermissionModeMap?.[sessionRecord.permissionMode]?.id : undefined;
  const planning = !!planModeId && (store.session ? store.permissionMode === planModeId : !!sessionRecord?.planMode);
  const planOffered = !!planModeId && !!tierModeId && !planning && !store.isTransient;
  const enterPlan = useCallback(() => { if (planModeId) void store.setMode(planModeId); }, [store, planModeId]);
  const leavePlan = useCallback(() => { if (tierModeId) void store.setMode(tierModeId); }, [store, tierModeId]);

  // ── 会话内的模型 / 强度:能不能改,按会话自己报得出什么来判 ────────────────────
  //
  // @@@session-options-disabled — 口径:**平台目录里有 = 当场交给 ACP; BYOK 活会话报得出来的 =
  // 当场换;报不出但目录里有 = 重开会话换;目录里也没有 = 才置灰**。判据是
  // `planModelSwitch` 那个纯函数,三态。
  //
  // 为什么不是「凡是平台模型就置灰」:咕咕代付的端点和 token 在 **spawn 那一刻**决定,
  // 但模型 option 是 ACP 会话级状态。平台组内切换直接走 `session/set_config_option`;
  // 只有跨到 BYOK 时才把新模型写进会话记录、确认重开、再按记录起进程并 `session/load`。
  //
  // ⚠️ 仍然 ❌ 无条件 `store.setModel`:跨来源时必须先确认重开并换凭据；同来源平台切换
  // 则由 `planModelSwitch` 把裸 alias 交给 ACP。两条路径都不能把带来源前缀的展示 id
  // 直接发给 adapter,否则会产生“高亮变了但实际仍烧旧凭据”的错账。
  const resetEffortId = providerCapabilities?.effort.kind === 'selectable'
    ? providerCapabilities.effort.resetId
    : undefined;
  const platformCatalog = usePlatformModelCatalog(providerId, 'acp', store.sessionId);
  const route = sessionBillingRoute(platformCatalog.sessionSelection);
  // OpenCode's creation catalog includes a managed Full agent that the running session may not have loaded.
  const [reloading, setReloading] = useState(false);
  const awaitingReport = reloading || store.reconcileAwaitingLink || life?.kind === 'starting' || life?.kind === 'stopping';
  const stoppedOpenCode = providerId === 'opencode' && store.stoppedWithRecord && !awaitingReport
    && (life?.kind === 'dormant' || life?.kind === 'failed');
  const liveOpenCode = providerId === 'opencode' && !stoppedOpenCode;
  const permissionGroup = usePermissionMenu({ provider: liveOpenCode ? null : providerId, leg: 'acp', modeMap: providerPermissionModeMap, connectionKnown: route !== 'unknown',
    machine: machineRegistry.machineOf(store.projectId),
    model: composerSelectedOptionId({ platformModel: platformCatalog.sessionSelection?.modelId, model: store.model, customModel: runningCustomModel }) ?? null });
  // Stopped OpenCode and Kilo sessions can still record legacy Edit, now Ask. Don't select a live row.
  const detachedPermissionTier = stoppedOpenCode || providerId === 'kilocode' ? store.detachedPermissionTier : null;
  const sessionPermissionOptions = sessionPermissionModeOptions(
    liveOpenCode ? (!awaitingReport && store.session?.permissionReady ? store.permissionModeOptions : null)
      : permissionGroup ? Object.fromEntries(permissionGroup.available.map(({ id, ...choice }) => [id, choice])) : null,
    providerCapabilities?.acp.liveSettings?.permission,
    providerCapabilities?.acp.sessionModes,
  );

  /**
   * 这条会话的**计费路**,三态 —— 唯一写者是会话自己记下的那个决定
   * (`platform-model-selection`:`{modelId}` = 咕咕代付,`null` = 明确 BYOK,缺席 = 没做过这个决定)。
   *
   * ⚠️ 目录还没回来时 `sessionSelection` 也是 `undefined` ⇒ 那一刻是 `unknown` 而不是 `own`:
   * 并进 `own` 会让菜单在目录到达前(以及目录取不到时的**永远**)照那份被票裁过的活清单画,
   * #5808 原样复发。理由全文在 @@@own-model-tier。
   */
  // #6264 会话在别的机器上:这条登录读数也问那台机器(一套工作台)。
  const { auth: authStatus } = useAgentAuthStatus(route === 'own' ? providerId : null, {
    machine: machineRegistry.machineOf(store.projectId), probe: false,
  });
  const costSource =
    route === 'platform'
      ? 'platform'
      : route !== 'own'
        ? 'unknown'
        : authStatus?.status.kind === 'authenticated'
          ? authStatus.status.credentialKind ?? 'unknown'
          : 'unknown';

  // 「你的 X 模型」那一档的成员,见 @@@own-model-tier —— 平台会话看不见用户自己那条凭据路,
  // 只有这趟 BYOK 探针看得见。主进程按 provider 缓存,新建页读的是同一份(react-query 同 key)。
  // 活 BYOK 会话先用自己的清单。打开模型菜单才问宿主，以便发现本次启动后新增的模型。
  // #6552 会话还在起(活会话还没报清单)时 BYOK 那一路也问:那段里探针目录就是唯一看得见这份清单的人。
  // #7342 停下了(宿主停掉进程、起不来)同理 —— 没有活会话就没有活清单,触发器连模型名都对不上。
  //   开销:主进程按 provider 缓存、不等 harness(冷缓存在后台探);远端按会话所在那台机器问(hook 自己选线)。
  const [catalogMenuSession, setCatalogMenuSession] = useState<string | null>(null);
  const readOwnCatalog = providerId === 'codex' || route !== 'own' || !store.session || catalogMenuSession === store.sessionId;
  const harnessCatalog = useHarnessModelCatalog(readOwnCatalog ? providerId : null, 'acp', store.sessionId);
  const modelPreparationNotice = useCodexPreparationNotice(harnessCatalog.preparation);
  const onModelMenuOpen = () => {
    platformCatalog.refresh();
    if (readOwnCatalog) harnessCatalog.refresh();
    else setCatalogMenuSession(store.sessionId);
  };

  /**
   * 这条会话是不是跑在咕咕代付的模型上 —— 判据是它**自己记录的模型**在目录里,
   * ❌ 不靠前缀猜:会话记录里存的是裸 id(重开那一跳写进去的就是裸的)。
   * 它同时是高亮的取值与 `planModelSwitch` 的 `runningOn`(既有语义,原样保留)。
   */
  const runningPlatformModel = runningPlatformModelId(
    platformCatalog.sessionSelection,
    store.model,
    platformCatalog.models.map((entry) => entry.id),
  );
  const runningOn = runningPlatformModel ? 'platform' : 'own';
  // The create page's levels for a model: the probed catalog, narrowed to what that model's route takes.
  const targetEfforts = useCallback((optionId: string | undefined) => {
    const selection = optionId === undefined ? null : composerModelSelection(optionId);
    return resolveComposerTargetEfforts({
      state: harnessCatalog.state,
      effortCapability: providerCapabilities?.effort,
      agent,
      staticModelsCapability: providerCapabilities?.models,
      model: selection?.source === 'own' ? selection.modelId : null,
      platformModel: selection?.source === 'platform' ? selection.modelId : null,
      platformModels: platformCatalog.models,
      customModels: customRecords,
      leg: 'acp',
    });
  }, [harnessCatalog.state, agent, providerCapabilities, platformCatalog.models, customRecords]);
  // @@@effort-before-start - Before its agent starts (stopped, or still starting) a chat has no live levels: it offers the
  // create page's for its model, and the start arms the pick. Once the live session reports its own, those take over.
  const detached = store.session === null;
  const beforeStartEfforts = useMemo(() => detached
    ? targetEfforts(composerSelectedOptionId({ platformModel: runningPlatformModel, model: store.model, customModel: runningCustomModel }))?.options ?? null
    : null, [detached, targetEfforts, runningPlatformModel, store.model, runningCustomModel]);
  const handleEffortChange = useCallback(
    (effortId: string) => {
      const settable = store.effortOptions ?? beforeStartEfforts;
      const value = effortId === '' && resetEffortId && settable?.[resetEffortId]
        ? resetEffortId
        : effortId;
      return store.setEffort(value).then((outcome) => {
        if (outcome?.kind !== 'restart-required') return;
        reportUnwiredRestart('effort', outcome.requestedValue);
      });
    },
    [store, reportUnwiredRestart, resetEffortId, beforeStartEfforts]
  );
  const retiredModel = unavailablePlatformModelId({ ...platformCatalog, liveModel: store.model });
  const modelSettingNotice = retiredModel ? translate('composer.modelRetired') : null;

  /**
   * #7056 会员中途到期:正在用的咕咕模型这一档用不了了 ⇒ 下一轮之前就停下(发送键不放行),面板那一行说清原因、
   * 给两条去路(换模型 / 开通会员)。❌ 悄悄换模型接着跑;❌ 发出去才被网关拒。
   * 判据是目录对**这条会话正在跑的那个模型**的 `requiresMembership` —— 会员续上、或换到免费档能用的模型,
   * 这一格自然变回 null。主进程续期时发现被收掉,会广播一次,这里刷新目录。
   */
  const membershipLockedModel = runningPlatformModel
    ? (platformCatalog.models.find((entry) => entry.id === runningPlatformModel && entry.requiresMembership) ?? null)
    : null;
  const membershipLockName = membershipLockedModel?.displayName ?? null;
  useEffect(() => {
    onMembershipLockChange(membershipLockName ? { modelName: membershipLockName } : null);
  }, [membershipLockName, onMembershipLockChange]);
  useEffect(() => () => onMembershipLockChange(null), [onMembershipLockChange]);
  // refresh 每次渲染都是新函数;订阅只跟会话走,所以经 ref 取最新的那个。
  const refreshPlatformCatalogRef = useRef(platformCatalog.refresh);
  refreshPlatformCatalogRef.current = platformCatalog.refresh;
  useEffect(() => {
    const api = findSessionHostBridge();
    if (!api) return;
    return api.eventOn(platformMembershipChangedEvent.name, (value) => {
      if ((value as { sessionId?: unknown } | null)?.sessionId === store.sessionId) refreshPlatformCatalogRef.current();
    });
  }, [store.sessionId]);
  // 挡着的时候人多半去网页续费了:窗口一回到前台,目录自己会重取(usePlatformModelCatalog),
  // 续上了就当场放开发送键 —— ❌ 干等下一次续期(最长七八分钟)才发现会员已经回来了。

  // 与新建页同一份装配(@@@composer-model-assembly)—— 这里只负责"哪几条现在还切不了"。
  //
  // ⚠️ 两档**同名条目并存**是准确的,不是重复:「你的 Codex 模型 / GPT-5.5」走用户自己的订阅
  //    (点下去重开会话换凭据),「咕咕提供的模型 / GPT-5.5」按积分 —— 组头本来就是用来分这两条路的。
  //    ❌ 别再按 id 相同把它们折成一条(#5808)。
  // ⚠️ 自家那一档要 memo 住:`harnessCatalogToOptions` 每次都现造一个对象,而本组件是 observer,
  //    回合里每个 usage / stream tick 都重渲染 ⇒ 不 memo 会让下面两层 useMemo 全部落空。
  // #6552 会话还在起 / #7342 停下了:没有活会话报清单,这一段用与新建页同一份探针目录(选择会在下一次启动设进去)。
  const startupOwnOptions = useMemo(
    () => (detached ? harnessCatalogToOptions(harnessCatalog.state) : null),
    [detached, harnessCatalog.state]
  );
  const ownTier = useMemo(
    () => ownModelTierOptions({
      route: runningCustomModel ? 'platform' : route,
      live: store.modelOptions ?? startupOwnOptions,
      catalog: harnessCatalog.state,
    }),
    [route, runningCustomModel, store.modelOptions, startupOwnOptions, harnessCatalog.state]
  );
  // 目录读取失败仍可主动重读。
  const ownCatalogFailure = !ownTier && harnessCatalog.state.kind === 'unavailable'
    ? harnessCatalogNotice(harnessCatalog.state, composerOwnTierAgentName(agents ?? null, providerId), translate)
    : null;
  const modelCatalogRetry = ownCatalogFailure ? {
    reason: translate(ownCatalogFailure.key, ownCatalogFailure.values),
    label: translate('harnessCatalog.retry'),
    detail: [ownCatalogFailure.cause, ownCatalogFailure.detail].filter(Boolean).join('\n'),
    run: harnessCatalog.retry,
  } : undefined;
  // 「这条会话现在切得动哪些」的清单:活会话报的;还在起的那段是启动那一步会设的那份(同上)。
  const advertisedModels = useMemo(
    () => Object.keys(store.modelOptions ?? startupOwnOptions ?? {}),
    [store.modelOptions, startupOwnOptions]
  );
  const modelFooter = useComposerModelFooter(platformCatalog.models, machineRegistry.machineOf(store.projectId) ?? null);
  const selectedModelOption = composerSelectedOptionId({ platformModel: runningPlatformModel, model: store.model, customModel: runningCustomModel });
  const merged = useComposerModelOptions(ownTier, platformCatalog.models, providerId, machineRegistry.machineOf(store.projectId) ?? null,
    runningPlatformModel, selectedModelOption);

  const planForOption = useCallback((id: string) => planModelSwitch({
    selection: composerModelSelection(id),
    advertised: advertisedModels,
    catalog: platformCatalog.models,
    runningOn,
    runningCustomModel,
    currentModel: store.model,
    liveSetting: providerCapabilities?.acp.liveSettings?.model,
  }), [advertisedModels, platformCatalog.models, runningOn, runningCustomModel, store.model, providerCapabilities]);

  const fastModelIds = store.fastModelIds;
  const canHotSwitchFast = agentOffersFastMode(providerCapabilities) && route !== 'unknown' && !runningCustomModel
    && !store.loadError;
  const sessionModelOptions = useMemo(() => {
    // 能力声明还没到 ⇒ 还答不出「哪些能当场换」:❌ 不拿「未声明」去判(那会把整张菜单暂时置灰)。
    if ((!merged && !retiredModel && !runningCustomModel) || !providerCapabilities) return null;
    const options = Object.fromEntries(
      Object.entries(merged ?? {}).map(([id, option]) => {
        if (option.disabled) return [id, option];
        // 四态见 @@@session-options-disabled。hot / reload 都是"能选",
        // unavailable / unsupported 才置灰 —— ❌ 别按 `platform:` 前缀判,那会把能重开换成的也灰掉。
        const plan = planForOption(id);
        const fastSupported = canHotSwitchFast && plan.kind === 'hot'
          && fastModelIds.has(plan.wireValue);
        if (plan.kind !== 'unavailable' && plan.kind !== 'unsupported') {
          return [id, fastSupported ? { ...option, modelFeatures: { ...option.modelFeatures, fastSupported } } : option];
        }
        return [
          id,
          {
            ...option,
            disabled: true,
            disabledReason: translate(
              plan.kind === 'unsupported'
                ? 'chat.modelSwitchUnsupportedHint'
                : 'composer.modelNotInCatalog'
            ),
          },
        ];
      })
    );
    // 记着的平台模型已不在目录里(下架了):照实摆出来、置灰并说明 —— 触发器才显示得出它的名字(❌ 占位的「Model」)。
    if (runningPlatformModel) {
      const recorded = platformOptionId(runningPlatformModel);
      if (!options[recorded]) options[recorded] = { name: runningPlatformModel, disabled: true, disabledReason: translate('composer.modelNotInCatalog') };
    }
    if (runningCustomModel) {
      const recorded = customModelOptionId(runningCustomModel);
      options[recorded] ??= {
        name: runningCustomModel.modelId ?? translate('customModels.noModel'),
        disabled: true,
        hiddenFromPicker: true,
        disabledReason: translate('composer.modelNotInCatalog'),
      };
    }
    return options;
  }, [merged, retiredModel, planForOption, runningCustomModel, runningPlatformModel,
    providerCapabilities, translate, canHotSwitchFast, fastModelIds]);

  const effortOptionsForModel = (optionId: string) => {
    const plan = planForOption(optionId);
    if (plan.kind !== 'hot' && plan.kind !== 'reload') return null;
    const setting = providerCapabilities?.acp.liveSettings?.effort;
    if (plan.kind === 'hot' && (setting?.channel === 'unsupported' || setting?.reloadRequired)) return null;
    const resolved = targetEfforts(optionId);
    return localizeEffortOptions(resolved?.options ?? null, translate, providerId);
  };

  // ⚠️ 这一整段必须在 `platformCatalog` / `sessionModelOptions` **之后**:下面的 handler 把
  //    `platformCatalog` 列进 deps,而 deps 是渲染时求值的 —— 放到它前面会当场 TDZ 炸掉
  //    整个渲染进程(白屏,而且第一眼看不出是声明顺序)。
  /**
   * 用户碰到了一个「要重开会话才换得成」的设置,等他在确认框里点确认。
   *
   * **三维共用这一个状态** —— 形状与「维度→请求载荷」的翻译都只在 `pending-setting-restart.ts`
   * 里定义一次。⇒ 加一维不需要在这里加第二个 `useState`、第二个确认框、第二个 confirm 函数。
   */
  const [pendingReload, setPendingReload] = useState<RestartTarget | null>(null);

  /**
   * 权限这一维声明 `reload-session` 的家(dsh:档位在 spawn 那刻进进程,活进程经 ACP 改不了),以及有启动参数档
   * (`atLaunch`,agy 的完全访问)的家,回 `restart_required` 是**预期**的,不是声明漂了 —— 走与换模型同一个确认框:
   * 说清会重启谁、几秒后接着来,确认后由宿主先写记录再重开。其余家仍按上面那条 `reportUnwiredRestart` 响亮报错。
   */
  const permissionReloads = providerCapabilities?.acp.liveSettings?.permission?.channel === 'reload-session'
    || launchPermissionTier(providerPermissionModeMap) !== undefined;
  const handleModeChange = useCallback(
    (modeId: string) => {
      void store.setMode(modeId).then((outcome) => {
        if (outcome?.kind !== 'restart-required') return;
        const tier = classifyProviderPermissionMode(outcome.requestedValue, providerPermissionModeMap);
        // A live adapter may need a fresh process for this particular launch config.
        // A side chat borrows its source's record; never restart that record for it.
        if (!permissionReloads && (!outcome.launchPermissions || store.isTransient)) {
          reportUnwiredRestart('permission', outcome.requestedValue);
          return;
        }
        setPendingReload({ dimension: 'permission', value: tier, label: translate(PERMISSION_TIER_LABEL_KEYS[tier]) });
      });
    },
    [store, reportUnwiredRestart, permissionReloads, providerPermissionModeMap, translate]
  );


  /** 用户在 `/mcp` 面板里改完开关、点了应用,等他在确认框里确认重开;值是要关掉的那几台。 */
  const [pendingMcp, setPendingMcp] = useState<string[] | null>(null);
  const [mcpPanel, setMcpPanel] = useState<{
    live?: AcpMcpStatus | { kind: 'loading' };
    servers: McpSessionPanelAdapterServer[];
    skills: McpSessionPanelAdapterSkill[];
    toggleSupported: boolean;
    dialect: string | null;
    granularity: 'per-server' | 'all-or-none';
  } | null>(null);

  /**
   * #7092 从没起来过(首启失败,如会员模型被拒)的会话换模型:没有活会话可热切,也没有这一轮可打断 ⇒
   * 不弹重开确认。宿主把新选择记进会话记录,再按正常首启起一次。
   */
  const switchBeforeFirstStart = useCallback(
    async (target: RestartTarget) => {
      setReloading(true);
      try {
        const result = await requestSessionReload(reloadRequestFor(target, store.sessionId));
        if (!result.ok) {
          reportInputFailure(translate('chat.modelSwitchFailedTitle', { target: target.label }), result.startupReason ? { startupReason: result.startupReason, message: result.error } : result.error ?? '');
          return;
        }
        setInputFailure(null);
        platformCatalog.retry();
      } finally {
        setReloading(false);
      }
    },
    [store.sessionId, platformCatalog, reportInputFailure, translate]
  );

  /**
   * 会话内换模型有三种结局,判据是 `planModelSwitch`(纯函数,判据 = 活会话 ACP 报出来的清单)。
   *
   * ❌ 不再无条件 `store.setModel`:清单里没有的那些,适配器会当场拒(三家实测),
   * 而用户看到的是「点了没反应」。三态分开之后,能换的当场换、要重开的先问一句、
   * 到不了的直接说 —— 每一种都有下一步。
   */
  // #3992 owner 2026-11-26「直接省事不问就好了……切模型后可以程序化让他续跑」, #4846 for every setting that needs a reload:
  // a reply running by then is interrupted and continued by its host under the new setting. One path for the
  // model, permission and context restarts; only whether it asks first differs (a model switch doesn't).
  const applyReload = useCallback(async (target: RestartTarget) => {
    // "A reply is running" is what the stop button reads (`affordances.canCancel`), less a stop already under way; the
    // reload interrupts that turn and continues it unless it had finished by then.
    const reply = !store.isTransient && store.affordances.canCancel
      && store.session?.sessionState.current().lifecycle !== 'cancelling' ? store.runningTurn : null;
    if (reply) toast({ tier: 'info', title: translate('chat.reloadContinuing', { target: target.label }), position: 'bottom-right' });
    setReloading(true);
    const failureTitle = () => translate(
      target.dimension === 'permission' ? 'chat.reloadConfirmTitlePermission' : 'chat.reloadConfirmTitleModel',
      { target: target.label });
    try {
      const result = await requestSessionReload({
        ...reloadRequestFor(target, store.sessionId),
        ...(reply ? { continueWith: { text: translate('transcript.continueTurnPrompt'), messageId: crypto.randomUUID(), turnReferenceId: reply.referenceId } } : {}),
      });
      if (result.ok) {
        setInputFailure(null);
        platformCatalog.retry();
        return true;
      }
      reportInputFailure(failureTitle(), result.startupReason ? { startupReason: result.startupReason, message: result.error } : result.error ?? '');
      if (isCodexProviderStartupKind(result.startupReason ?? codexStartupKind(result.error))) {
        setPendingReload(null);
        onModelMenuRequest();
      }
      return false;
    } catch (error: unknown) {
      reportInputFailure(failureTitle(), error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      setReloading(false);
    }
  }, [store, platformCatalog, reportInputFailure, translate, onModelMenuRequest]);

  const writingModel = useRef(false);
  /** One model or effort write at a time; says so when a second one is asked for. */
  const settingBusy = () => {
    if (writingModel.current) toast({ title: translate('composer.settingChanging') });
    return writingModel.current;
  };
  /** Restart onto `model` so a context choice or a saved auto-compaction point applies now, continuing a running reply. */
  const restartForContext = async (model: string, choice: SessionContextChoice | undefined, effort?: string) => {
    if (writingModel.current || reloading) throw new Error('A session setting is already changing');
    const selection = composerModelSelection(model);
    const source = selection.source === 'platform' ? 'platform' : 'own';
    const label = sessionModelOptions?.[model]?.name ?? selection.modelId;
    writingModel.current = true;
    try {
      const target: RestartTarget = {
        dimension: 'model', value: selection.modelId, source, label, ...(choice && { contextChoice: choice }),
        ...(sessionRecord?.providerSessionId && effort !== undefined ? { effort } : {}),
      };
      if (!await applyReload(target)) {
        throw new Error('The session did not apply the context choice');
      }
    } finally {
      writingModel.current = false;
    }
  };
  const contextThresholds = useContextThresholds(providerId, machineRegistry.machineOf(store.projectId), sessionRecord?.contextChoice,
    store.isTransient ? undefined : (choice, effort) => restartForContext(choice.model, choice, effort),
    // A saved point reaches the harness only at spawn: a session that has started restarts onto it now.
    store.isTransient || !sessionRecord?.providerSessionId ? undefined
      : model => restartForContext(model, sessionRecord.contextChoice?.model === model ? sessionRecord.contextChoice : undefined));
  const reportModelUnavailable = (hint: 'chat.modelUnavailableHint' | 'chat.modelSwitchUnsupportedHint') =>
    reportInputFailure(translate('chat.modelUnavailableTitle', { agentName: providerId ?? '' }), undefined, translate(hint));
  const handleModelChange = useCallback(
    (optionId: string, effort?: string, effortPicked?: boolean, enableFast?: true) => {
      if (settingBusy()) return;
      // gugu-dev#1579 A level picked on the model being switched to is the person's: it follows later switches.
      if (effortPicked && effort) rememberPickedEffort(store.sessionId, effort);
      // 与 `sessionModelOptions` 同一个前提:能力声明没到,菜单本来就没摆出来。
      if (!canChangeModel(providerCapabilities, sessionModelOptions, optionId, enableFast)) return;
      if (
        store.loadError
        && !sessionRegistry.get(store.sessionId)?.sessions.get(store.sessionId)?.data.providerSessionId
      ) {
        const selection = composerModelSelection(optionId);
        const known = selection.source === 'platform'
          ? platformCatalog.models.find((entry) => entry.id === selection.modelId)
          : undefined;
        void switchBeforeFirstStart({
          dimension: 'model',
          value: selection.modelId,
          label: known?.displayName ?? sessionModelOptions?.[optionId]?.name ?? runtimeModelId(selection.modelId) ?? '',
          source: selection.source,
          effort,
        });
        return;
      }
      const plan = planForOption(optionId);
      if (plan.kind === 'hot') {
        // ⚠️ 下发 `wireValue`,❌ 不是 `modelId`:平台模型在 opencode 上寻址成
        // `gugu-platform/<id>`,递裸 id 会被它当未知模型拒掉(owner 2026-09-13 实测:
        // 裸 `glm-5` ⇒ `-32602 model not found`,平台限定形式 ⇒ success)。
        // 两个 id 的分工见 `ModelSwitchPlan` 的 `wireValue` 注释。
        //
        // ⚠️ 即使 `planModelSwitch` 判了「热」,运行时仍可能回 `restart_required`
        //    (声明与实际不一致时)。那时**不能只吞掉** —— 走同一个重启动作(#3992 不再先问)。
        // `hot` 那一支**没有** displayName / source(它们只在 `reload` 上)—— 这是 typecheck
        // 抓到的:热切根本不需要它们,而这条防线需要。⇒ 从这里现有的两份真值取:
        // 显示名取目录(取不到就用 id,❌ 不猜一个好看的),计费路取用户点中那一条自己的来源。
        const selection = composerModelSelection(optionId);
        const catalogName = platformCatalog.models
          .find((entry) => entry.id === plan.modelId)?.displayName;
        const source = selection.source === 'platform' ? 'platform' : 'own';
        const reportTargetUnavailable = () => reportModelUnavailable('chat.modelSwitchUnsupportedHint');
        const recoverHotSwitch = () => {
          if (enableFast) return reportTargetUnavailable();
          return applyReload({
            dimension: 'model', value: plan.modelId, label: catalogName ?? runtimeModelId(plan.modelId) ?? '', source, effort,
          });
        };
        const applyPickedOptions = async (effectiveValue: string) => {
          if (effort !== undefined) await handleEffortChange(effort);
          if (enableFast && effectiveValue !== plan.wireValue) return reportTargetUnavailable();
          if (enableFast) await store.setFastMode(true);
          setInputFailure(null);
        };
        writingModel.current = true;
        void store.setModel(plan.wireValue).then(async (outcome) => {
          if (outcome?.kind === 'restart-required') return recoverHotSwitch();
          // 活会话确认生效之后,会话记录跟上(宿主的 `recordLiveModelSwitch`,与 Agent 级改模型同一个写者)。
          // 不跟上:不报当前模型的家(copilot)触发器读的就是旧记录;任何一家冷启动都按旧记录 spawn(#6182)。
          // 运行时分叉视图(`isTransient`)没有会话记录,活会话本身就是它的全部。
          if (outcome?.kind !== 'applied') {
            platformCatalog.refresh();
            return;
          }
          if (store.isTransient) return applyPickedOptions(outcome.effectiveValue);
          // 记的是活会话**确认在跑的**那个(`effectiveValue`),不是我们请求的那个 —— provider 可能把别名规范成另一条。
          // 平台模型的生效值是它自己的寻址形式(`gugu-platform/<id>`),翻回规范 id;翻不出就是我们请求的那条(copilot 这类不回读的家)。
          const recorded = source === 'platform'
            ? platformModelIdFromRuntimeOption(
                outcome.effectiveValue,
                platformCatalog.models.map((entry) => entry.id),
              ) ?? plan.modelId
            : customModelRefFromOption(plan.modelId) ? plan.modelId : outcome.effectiveValue;
          try {
            await rpc.sessions.recordLiveModelSwitch({
              sessionId: store.sessionId,
              modelId: recorded,
              source,
            });
          } catch (error) {
            // 活会话已经换了、记录没跟上 ⇒ 下次启动会回到旧模型。响亮说出来,❌ 不吞。
            reportInputFailure(translate('chat.modelSwitchNotRecordedTitle', { target: catalogName ?? plan.modelId }), error instanceof Error ? error.message : String(error));
            return;
          }
          await applyPickedOptions(outcome.effectiveValue);
          platformCatalog.refresh();
        }).finally(() => { writingModel.current = false; });
        return;
      }
      if (plan.kind === 'unavailable' || plan.kind === 'unsupported') {
        // `unavailable`:目录里压根没有 = 界面状态过期。重开一次也换不成,所以直接说,
        // ❌ 不拿用户的一次中断去换一个我们已经知道的答案。
        reportModelUnavailable(plan.kind === 'unavailable' ? 'chat.modelUnavailableHint' : 'chat.modelSwitchUnsupportedHint');
        return;
      }
      // `source` 与模型一起送到宿主 —— 少了它重开会带着**旧的**那条计费路重来
      //(spawn 读的是每会话那份平台记录,不是 config.model)。见 session-reload.ts 的 modelSource。
      writingModel.current = true;
      void applyReload({
        dimension: 'model',
        value: plan.modelId,
        label: plan.displayName,
        source: plan.source === 'platform' ? 'platform' : 'own',
        effort,
      }).finally(() => { writingModel.current = false; });
    },
    [store, planForOption, platformCatalog, sessionModelOptions, providerCapabilities, reportInputFailure, translate, providerId, switchBeforeFirstStart, handleEffortChange, applyReload]
  );

  const confirmReload = useCallback(async () => {
    if (pendingReload && await applyReload(pendingReload)) setPendingReload(null);
  }, [pendingReload, applyReload]);

  const [effortMenuRequest, setEffortMenuRequest] = useState(0);
  const page = useContext(SessionViewContext);
  const details = !store.isTransient && page ? page : null;
  const summaryHost = details?.summaryHosts?.get(store.sessionId);
  const usageHost = details?.usageHosts?.get(store.sessionId);
  const host = details?.settingsHosts.get(store.sessionId);
  // Open the details pane for slash commands and recovery actions as well as the shortcut.
  const handled = useRef({ model: 0, permission: 0, effort: 0 });
  const modelRequest = modelMenuRequest !== handled.current.model ? modelMenuRequest : 0;
  const accessMenuRequest = permissionMenuRequest !== handled.current.permission ? permissionMenuRequest : 0;
  const effortRequest = effortMenuRequest !== handled.current.effort ? effortMenuRequest : 0;
  useEffect(() => {
    if (!details || !(modelRequest || accessMenuRequest || effortRequest)) return;
    if (!host) {
      openSessionDetails(details, store.sessionId);
      return;
    }
    handled.current = { model: modelMenuRequest, permission: permissionMenuRequest, effort: effortMenuRequest };
  }, [details, host, store.sessionId, modelRequest, accessMenuRequest, effortRequest, modelMenuRequest, permissionMenuRequest, effortMenuRequest]);
  useEffect(() => {
    if (details && !host) return registerComposerModelCommand(composerSlot, onModelMenuRequest);
  }, [details, host, composerSlot, onModelMenuRequest]);

  /**
   * `/mcp` —— **咕咕自己的**命令:拦下来开面板,**一个字都不发给 agent**。
   *
   * 面板要的三样(有哪几台 / 关着哪几台 / 这家能不能关)由主进程**一次给全**,
   * ❌ 渲染层不自己拼:那三样都是主进程的知识,漏一样的症状都是「面板看起来对、行为不对」。
   */
  const openMcpPanel = useCallback(async () => {
    const result = await rpc.mcp.sessionPanel(store.sessionId);
    if (!result.success || !result.data) {
      // 拿不到就说出来 —— ❌ 不开一个空面板让用户以为「这条会话没有 MCP」。
      reportInputFailure(translate('mcpSession.title'), result.error ?? '');
      return;
    }
    setInputFailure(null);
    // A fork shares its parent's configuration, not its connections. Older hosts omit the capability.
    const canRead = result.data.liveStatusSupported && !store.isTransient;
    const live = result.data.providerId === 'codex' ? { kind: canRead ? 'loading' as const : 'unsupported' as const } : undefined;
    const panel = { ...result.data, live };
    setMcpPanel(panel);
    if (live?.kind !== 'loading') return;
    // Each opening owns its reply. Never replace the server array: it seeds the user's draft.
    const show = (live: AcpMcpStatus) => setMcpPanel(current => current === panel ? { ...panel, live } : current);
    void rpc.mcp.sessionMcpStatus(store.sessionId).then(show, () => show({ kind: 'unavailable' }));
  }, [store.sessionId, store.isTransient, reportInputFailure, translate]);

  const applyMcpSelection = useCallback(
    (enabled: string[]) => {
      if (!mcpPanel) return;
      const keep = new Set(enabled);
      // 只读的那几台(咕咕自己那台、扩展带的)本来就不在 `enabled` 里 —— ❌ 把它们算成「关掉」。
      setPendingMcp(mcpPanel.servers
        .filter((server) => !server.readOnly && !keep.has(server.name))
        .map((server) => server.name));
    },
    [mcpPanel]
  );

  /** 用户确认之后才动:开关集合交给宿主,由它保证「先写记录、再停、再起」。 */
  const confirmMcpReload = useCallback(async () => {
    if (!pendingMcp) return;
    setReloading(true);
    try {
      const result = await requestSessionReload({
        sessionId: store.sessionId,
        reason: 'mcp-toggle',
        // ⚠️ 原样传,`[]` 也传 —— 它表示「决定过、一台没关」,与「没碰过」不是一回事。
        mcpDisabledServers: pendingMcp,
      });
      if (!result.ok) {
        reportInputFailure(translate('mcpSession.title'), result.error ?? '');
      } else {
        setInputFailure(null);
      }
    } finally {
      setReloading(false);
      setPendingMcp(null);
    }
  }, [pendingMcp, store.sessionId, reportInputFailure, translate]);

  /**
   * Same rule as the creation page (`resolveEffortCatalog`): a platform model offers the levels this
   * live session reports that the model itself accepts (its directory `reasoningEfforts`, #6447);
   * native models keep the live catalog. If no live catalog exists, the result is visible but
   * disabled until a reload supplies it.
   */
  const sessionEffortOptions = useMemo(() => {
    const served = customModelServedEntry(customFeatures, customConnection, agent);
    const customEfforts = runningCustomModel ? customModelEfforts(served, providerCapabilities?.effort) : null;
    if (runningCustomModel && !customEfforts) return null;
    const capability = customModelEffortCapability(providerCapabilities?.effort, customEfforts);
    const declaredOptions = capability?.kind === 'selectable' ? capability.effortOptions : null;
    const declared = declaredOptions
      ? { options: declaredOptions, defaultId: null }
      : null;
    // Before the agent starts these are the create page's levels (@@@effort-before-start), pickable like live ones.
    const liveOptions = store.effortOptions ?? beforeStartEfforts;
    const live = liveOptions && Object.keys(liveOptions).length > 0
      ? { options: liveOptions, defaultId: store.effort }
      : null;
    const resolved = resolveEffortCatalog(
      declared,
      live,
      customEfforts ? 'platform' : effortSourceFor(Boolean(runningPlatformModel), providerCapabilities?.effort, 'acp'),
      customEfforts ?? platformEffortFacts(runningPlatformModel, platformCatalog.models)?.reasoningEfforts ?? null,
    );
    if (!resolved) return null;
    const options = live || !declared ? resolved.options : Object.fromEntries(
      Object.entries(resolved.options).map(([id, option]) => [
        id,
        { ...option, disabled: true, disabledReason: translate('composer.effortLockedToSession') },
      ])
    );
    return liveSettingOptions(options, providerCapabilities?.acp.liveSettings?.effort);
  }, [runningCustomModel, customFeatures, customConnection, agent, store.effort, store.effortOptions, beforeStartEfforts, providerCapabilities, runningPlatformModel, platformCatalog.models, translate]);

  const submitCommandOrPrompt = (value: string, insert: boolean, fromMenu = false) => {
    const command = planOffered && !store.queuedPromptEdit && value.trim() === '/plan' ? 'plan' : clientSlashCommand(value);
    if (!command) return fromMenu ? undefined : submitProviderPrompt(value, insert);
    if (!fromMenu) {
      const editor = editorApiRef.current;
      if (editor?.getText() === value) editor.clear();
      if (!editor && store.draftText === value) store.setDraftText('');
    }
    switch (command) {
      case 'plan': return enterPlan();
      case 'mcp': return openMcpPanel();
      case 'resume': showModal('restoreImportModal', {}); return;
      case 'effort':
        if (!sessionEffortOptions || Object.keys(sessionEffortOptions).length === 0) {
          reportInputFailure(translate('composer.effort'), translate('composer.effortLocked'));
          return;
        }
        setEffortMenuRequest(current => current + 1);
        onModelMenuRequest();
        return;
      case 'model': onModelMenuRequest(); return;
    }
  };

  // #7342 停下了、记录里也没记档位(= harness 自己那一档默认):用探针目录报的那一档当默认档画(触发器压一档不透明度),
  // 与新建页同一个来源(`harnessCatalogToModelsCapability` 的 defaultEffortId)。活会话报的就是已生效那一档,用不着它。
  const probedDefaultEffort = detached && !runningPlatformModel && harnessCatalog.state.kind === 'ready'
    ? (harnessCatalog.state.selectedEffort ?? undefined)
    : undefined;
  // A recorded level the model cannot be given reads as the one the start sends, not as an empty box or itself.
  const shownEffort = detached && runningCustomModel && store.effort
    ? shownCustomEffort({ customModels: customRecords, ref: runningCustomModel, agent,
        effortCapability: providerCapabilities?.effort, recorded: store.effort })
    : store.effort ?? undefined;
  // #3973 Not live (stopped, reopened, restarting after a switch) and no level on the record: the level this session last
  // ran at, which its thread comes back with (`last-live-effort.ts`); else the harness's probed default.
  const detachedDefaultEffort = detached
    ? lastLiveEffort(store.sessionId, sessionEffortOptions) ?? probedDefaultEffort
    : undefined;
  const liveUnrecordedEffort = store.session && !store.isTransient && !sessionRecord?.effort ? store.effort : null;
  useEffect(() => {
    if (liveUnrecordedEffort) rememberLiveEffort(store.sessionId, liveUnrecordedEffort);
  }, [liveUnrecordedEffort, store.sessionId]);
  const querySlashItems = useComposerSlashItems({ store, promptLibrary, promptOverrides, translate, providerId, harnessCatalog: harnessCatalog.state, planOffered });

  // 换了模型、新模型还没报读数:记录里那份已用量,分母换成此刻模型的窗口(recordedContextUsage)。
  const usage = store.usageIn(selectedModelOption ? sessionModelOptions?.[selectedModelOption]?.modelFeatures?.contextWindowSize : undefined);
  const a = store.affordances;
  const attachmentFailed = attachments.some(att => att.state === 'error');

  return createPortal(
    <>
      <input ref={fileInputRef} type="file" multiple hidden onChange={(event) => { wakeOnEdit(); handleFileInputChange(event); }} />
      {/* 换一个「活着换不了」的模型时那道确认 —— 与 MCP 开关那条车道共用同一个组件与同一份措辞
          (#5160 / #5157):代价那三句里最容易被漏掉的是「正在跑的那一轮会被打断」。 */}
      <SessionReloadConfirm
        open={pendingReload !== null}
        onOpenChange={(next) => {
          if (!next && !reloading) setPendingReload(null);
        }}
        reason={pendingReload ? confirmReasonFor(pendingReload) : 'model-switch'}
        target={pendingReload?.label ?? ''}
        agentName={agentName}
        // ⚠️ 这里曾经在**跨计费路**时事前断言「历史不会被重放」。那是推出来的,不是量出来的:
        //    计费路换的是端点与凭据,而 rollout 落在 agent home(按 provider 取,**不按计费路取**),
        //    owner 2026-09-07 实测换模型/换 provider 之后 agent 照样记得这条会话。
        // ⇒ 把一个不确定的损失事前说成确定,会让用户躲开一个其实安全的动作 —— 比不提示更坏。
        // ⇒ 历史真的没能续上时，宿主会拒绝重启并保留原 conversation。
        //    那条是事后的,但**是准的**。留准的,删不准的。
        isReloading={reloading}
        onConfirm={confirmReload}
      />
      {/* MCP 开关那条重开确认 —— 与换模型共用同一个组件、同一份代价文案(#5157 / #5160)。 */}
      <SessionReloadConfirm
        open={pendingMcp !== null}
        onOpenChange={(next) => {
          if (!next && !reloading) setPendingMcp(null);
        }}
        reason="mcp-toggle"
        isReloading={reloading}
        onConfirm={confirmMcpReload}
      />
      <McpSessionPanelAdapter
        open={mcpPanel !== null}
        onOpenChange={(next) => {
          if (!next) setMcpPanel(null);
        }}
        anchor={composerSlot}
        live={mcpPanel?.live}
        servers={mcpPanel?.servers ?? []}
        skills={mcpPanel?.skills ?? []}
        toggleSupported={mcpPanel?.toggleSupported ?? false}
        // 面板里那几句(关不掉、让给它自己的那台)说的是人认得的名字,❌ provider id。
        harnessName={agentName}
        granularity={mcpPanel?.granularity ?? 'per-server'}
        onApply={applyMcpSelection}
      />
      {/* This task's agent's failed deliveries (the shell draws the same bar a chat's composer shows). */}
      {providerId === 'codex' ? <CodexPreparationStatus sessionId={store.runtimeSessionId} /> : null}
      {/* Every send of a task page is in custody until the transcript has it, so its bubbles always show here. */}
      <SessionInputQueue sessionId={store.runtimeSessionId} waitingForConnection
        inTranscript={[...store.chatState.session.state.pendingMessages.map(input => input.id), store.transcriptPendingId, ...life?.pending.items.map(input => input.messageId) ?? []].filter((id): id is string => id !== null)} />
      <SessionHostQuestion sessionId={store.runtimeSessionId} settlements={store.hostSettlements} />
      <SessionPasswordRequest sessionId={store.runtimeSessionId} session={hostSession} settlements={store.hostSettlements} composerHolds={heldRun?.requestId} />
      <VoiceCallControl store={store} eligible={Boolean(composerShown && inputAccount && !store.isTransient)}
        reachable={callMachine === null || callMachine === thisDeviceId} anchor={composerSlot} />
      <SessionWakeSteps projectId={store.projectId} />
      {/* The card lifts over the band's bottom edge: nothing may stand between the two, or the card covers it. */}
      {scheduleSlotShown(schedules) ? (
        <div data-composer-band data-composer-top-band="schedule" className={sessionComposerTrayClassName} style={sessionComposerTrayStyle}>
          <SessionScheduleSlot machine={scheduleMachine} reading={schedules} />
        </div>
      ) : null}
      <ChatComposer
        above={promptEditor.preview}
        className={[details && 'agent-chat-editor', scheduleSlotShown(schedules) && sessionComposerFrameLiftClassName].filter(Boolean).join(' ')}
        compactDesktop={!!details}
        renderSelectors={details ? ({ agent: agentControl, model, permission, usage: context, ring }) => <>
          {usageHost && createPortal(ring, usageHost)}
          {summaryHost && createPortal(<AgentSummary projectId={store.projectId} sessionId={store.sessionId}
            harness={agentName} model={(selectedModelOption && (sessionModelOptions?.[selectedModelOption]?.name ?? merged?.[selectedModelOption]?.name))
              || runningCustomModel?.modelId || runningPlatformModel || store.model} />, summaryHost)}
          {host && createPortal(
            <>
              {permission && <DetailsRow icon={<Shield />} label={translate('composer.access')} end={permission} />}
              <DetailsRow icon={<Terminal />} label={translate('session.agentEngine')} end={<>{agentControl}{agentName}</>} />
              {model && <DetailsRow icon={<Sparkles />} label={translate('composer.model')} end={<>{context}{model}</>} />}
            </>, host)}
        </> : undefined}
        hideLockedAgent={store.isTransient}
        isWorking={a.isWorking}
        // Store owns both live sending and pre-session queue admission.
        // 正在用的咕咕模型要会员了(#7056):下一轮之前停下,原因与去路在面板那一行。
        // A failed file holds the message back (send-composer-input.ts): the button says so instead of doing nothing.
        canSubmit={!attachmentFailed && composerCanSubmit({ promptReady: a.canSubmit, isWorking: a.isWorking, reverting: store.reverting, editingMessage: !!store.messageEdit,
          queuesOffline: canQueueNativeInput(store), hasDraft: store.draftText.trim().length > 0 || attachments.length > 0 || annotationDraft.items.length > 0,
          membershipLocked: membershipLockedModel !== null })}
        placeholder={firstMessageHint ?? (startupPlaceholderKeyValue ? translate(startupPlaceholderKeyValue) : undefined)}
        workingPlaceholder={firstMessageHint}
        onSubmit={(value, source) => submitCommandOrPrompt(value, false, source === 'client-command-menu')}
        editorOptions={{ clearOnSubmit: false }}
        onInputChange={(text) => { if (text !== store.draftText) wakeOnEdit(); store.setDraftText(text); }}
        onSubmitWhileWorking={(value, chord) => submitCommandOrPrompt(value, chord === 'enter')}
        onStop={store.canStopFromComposer ? handleStop : undefined}
        permissionRequest={permissionRequest}
        takeover={heldRun ? <PasswordRequestDock key={heldRun.requestId} request={heldRun} /> : undefined}
        permissionQueueCount={store.permissionQueue.length}
        onResolvePermission={handleResolvePermission}
        agentName={agent?.name}
        queuedPrompts={queuedPrompts}
        // 排队条打印的是原文,而 @ 提及在原文里是它的地址 —— 显示成名字,与输入框里的 pill、
        // 聊天记录里的 pill 一致(点进去编辑仍是原文,那才是真要发出去的东西)。
        renderQueuedPromptText={promptEditor.renderQueuedPromptText}
        onEditQueuedPrompt={(id, text) => { void store.editQueuedPrompt(id, text); }}
        queuedPromptEdit={promptEditor.queuedPromptEdit}
        onBeginEditQueuedPrompt={(id) => { void store.beginQueuedPromptEdit(id); }}
        onChangeQueuedPromptEdit={promptEditor.changeQueuedPromptEdit}
        onFinishQueuedPromptEdit={promptEditor.finishQueuedPromptEdit}
        onDeleteQueuedPrompt={(id) => store.deleteQueuedPrompt(id)}
        onReorderQueuedPrompts={(ids) => store.reorderQueuedPrompts(ids)}
        onSendQueuedPromptNow={handleSendQueuedPromptNow}
        getPromptHistory={() => store.promptHistory()}
        editorApiRef={editorApiRef}
        // 与新建任务那个 composer 同一套装配(@@@composer-model-assembly);
        // 「哪几条现在切不了」由 sessionModelOptions 判,见 @@@session-options-disabled。
        modelOptions={sessionModelOptions}
        modelUnknown={merged === undefined || !platformCatalog.known}
        selectedModel={selectedModelOption}
        onModelChange={handleModelChange}
        effortOptionsForModel={effortOptionsForModel}
        registerModelMenuCommand={registerComposerModelCommand}
        modelMenuOpenRequest={details ? modelRequest : modelMenuRequest} effortMenuOpenRequest={details ? effortRequest : effortMenuRequest}
        permissionMenuOpenRequest={details ? accessMenuRequest : permissionMenuRequest}
        modelSettingNotice={modelSettingNotice}
        modelMenuNotice={modelPreparationNotice}
        onModelMenuOpen={onModelMenuOpen}
        modelCatalogRetry={modelCatalogRetry}
        // 底部「管理模型 / 升级解锁更多模型」(#7056),三个模型菜单同一份。
        {...modelFooter}
        effortOptions={localizeEffortOptions(sessionEffortOptions, translate, providerId)}
        selectedEffort={shownEffort}
        defaultEffort={detachedDefaultEffort}
        pickedEffort={pickedEffort(store.sessionId)}
        onEffortChange={effortId => {
          if (settingBusy()) return;
          // gugu-dev#1579 Picked by hand: this level follows a model switch ('' = reset to the app's level).
          rememberPickedEffort(store.sessionId, effortId || null);
          void handleEffortChange(effortId);
        }}
        fastMode={sessionFastMode({ capabilities: providerCapabilities, route, group: store.fastModeGroup,
          ...(runningCustomModel ? { customSupported: customFast, recorded: sessionRecord?.fastMode } : {}) })}
        onFastModeChange={(enabled) => { void (runningCustomModel ? store.setCustomFastMode(enabled) : store.setFastMode(enabled)); }}
        renderFastModeHint={fastModeHint(fastTokenMultiplier(providerCapabilities, !!runningCustomModel))}
        permissionModeOptions={withAutoReviewHint(localizePermissionModeOptions(
          sessionPermissionOptions,
          translate,
          agentName,
          providerPermissionModeMap
        ), providerId, runningCustomModel ? 'api-key' : costSource, providerPermissionModeMap)}
        detachedPermissionLabel={detachedPermissionTier && detachedPermissionTier !== 'own' ? {
          name: translate(PERMISSION_TIER_LABEL_KEYS[detachedPermissionTier === 'edit' ? 'read-only' : detachedPermissionTier]),
          destructive: detachedPermissionTier === 'full-access',
        } : undefined}
        // While planning, the selector shows the tier the session returns to (plan is the chip beside it).
        selectedPermissionMode={selectedPermissionModeId(
          (planning ? tierModeId : store.permissionMode) ?? (store.recordedPermissionTier ? providerPermissionModeMap?.[store.recordedPermissionTier]?.id : undefined),
          sessionPermissionOptions,
          providerPermissionModeMap
        )}
        onPermissionModeChange={handleModeChange}
        permissionMenuFooter={providerCapabilities?.sandbox || sessionRecord?.sandbox
          ? <IsolatedRunRow on={!!sessionRecord?.sandbox} /> : undefined}
        beforeSubmit={details && <SessionExpressionButton key={store.sessionId} editor={editorApiRef} addFiles={attachFiles}
            attachable={acceptsImages && !promptEditor.queuedPromptEdit && !store.messageEdit} />}
        toolbarExtra={planning ? (
          // Orca's plan chip, beside the tier: its × leaves plan for the tier the session keeps.
          <Button data-slot="plan-mode-chip" variant="secondary" size="xs" disabled={!tierModeId} title={translate('composer.exitPlanMode')}
            aria-label={translate('composer.exitPlanMode')} onClick={leavePlan}>
            {translate('composer.planMode')}<X data-icon="inline-end" aria-hidden />
          </Button>
        ) : undefined}
        agentOptions={agentOptions}
        agentOptionsLoading={agentsReading.state === 'unknown'}
        selectedAgent={providerId ?? undefined}
        agentLocked
        onAgentChange={() => {}}
        contextThresholds={contextThresholds}
        contextUsage={usage ? { used: usage.contextUsed, size: usage.contextSize, autoCompact: usage.autoCompact, cost: usage.cost, costSource } : null}
        mentionProvider={mentionProvider}
        renderMentionIcon={renderMentionIcon}
        queryCommands={querySlashItems}
        onCommand={runPromptCommand}
        attachmentExtra={annotationDraft.items.length ? <AnnotationTray conversation={{ kind: 'session', sessionId: store.sessionId }} onRemove={id => { if (!sendingRef.current) { const imageId = annotationImageId(id); fileUploads.forget(imageId); setAttachments(current => current.filter(item => item.id !== imageId)); } }} onSend={() => { void submitCommandOrPrompt(store.draftText, false); }} enabled={membershipLockedModel === null && !store.messageEdit && !store.reverting} /> : null}
        attachments={attachments.filter(item => !isAnnotationImage(item.id) || item.state === 'error')}
        onAttachmentsChange={handleAttachmentsChange}
        inlineImages
        onAttach={handleAttach}
        onImageFilesDropped={(files, source) => {
          wakeOnEdit();
          attachFiles(files, source).catch((error: unknown) => log.error('Failed to attach dropped files', { error }));
        }}
        onFilesDropped={(files) => {
          wakeOnEdit();
          attachFiles(files).catch((error: unknown) => log.error('Failed to attach dropped files', { error }));
        }}
        onDirectoriesDropped={attachDirectories}
        onRetryAttachment={fileUploads.retry}
        dataDropTypes={dataDropTypes}
        onDataDropped={onDataDropped}
        onViewAttachment={(att, cell) => {
          const source = fileUploads.draftFile(att.id);
          if (openComposerImage(att, cell, source && ((file, caption) => {
            if (sendingRef.current) throw new Error(translate('composer.stillSending'));
            fileUploads.replaceImage(att.id, source, file);
            if (caption) editorApiRef.current?.insertText(caption, 'end');
          }))) return;
          onViewAttachment(att, cell);
        }}
      />
    </>,
    composerSlot
  );
});

const AgentSummary = observer(function AgentSummary({ projectId, sessionId, model, harness }: {
  projectId: string; sessionId: string; model?: string | null; harness: string;
}) {
  const { translate } = useSessionMessages();
  const place = useSessionIdentityPlace(projectId, sessionId);
  return (
    <span data-slot="agent-title-summary" className="grid max-w-80 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-2 px-2 py-2 text-left font-normal">
      <span className="text-[var(--muted-fg)]">{translate('composer.model')}</span>
      <span className="truncate font-medium">{model || '—'}</span>
      <span className="text-[var(--muted-fg)]">{translate('session.agentEngine')}</span>
      <span className="truncate">{harness || '—'}</span>
      <span className="text-[var(--muted-fg)]">{translate('identityCard.folder')}</span>
      <TailValue text={place.folderDisplay ?? translate('identityCard.folderUnknown')} className="text-[length:var(--font-caption)]" />
      <span className="text-[var(--muted-fg)]">{translate('identityCard.device')}</span>
      <span className="truncate">{place.device}</span>
    </span>
  );
});
