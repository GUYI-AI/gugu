import { useSelect } from '@/lib/selectStore';
import { sessionStreams } from '@/components/session-watch/timeline-cache';
import { syncingCachedTimeline, timelineLabelCommitted } from '@/components/session-watch/session-stream';
import { useCapability } from '@/lib/installationCapabilities';
import { valueOf } from '@/lib/replica';
import { hostNow } from '@/lib/devices/hostClocks';
import { sessionStartFailureLine, sessionStartSummary } from '../session-input-failure-copy';
import { codexStartupKind, isCodexProviderStartupKind } from '@gugu/core/local/codex-startup-failure.mjs';
import { agentOffersConnections, agentSignsInOnly } from '@renderer/features/settings/agents-page/agent-account';
import { useConnectionPanel } from '@renderer/features/settings/subscriptions/use-connection-panel';
import { useSearchedSessionReveal, useSessionSourceMessage } from './use-session-source-message';
import { useConversationVisibility } from '@/components/chat/useConversationVisibility';
import { useNativeConversationRead } from '@/hooks/useNativeConversationRead';
import { useSessionMessageQuotes } from './use-session-message-quotes';
import { continueSessionTurn } from './continue-session-turn';
import { initialAuthAction } from './acp-load-error';
import { followConversationLink } from '@/lib/followConversationLink';
import { useOpenWebLink } from '@/hooks/useOpenWebLink';
import { openMessageSender } from '@/lib/openMessageSender';
import { classifyFileLink } from '@gugu/core/shared/ui/guguLink';
import {
  AttachmentViewerDialog,
} from '@gugu/session-ui/react/components';
import type {
  ComposerAttachment,
  PromptEditorRef,
} from '@gugu/session-ui/react/components';
import { autorun } from 'mobx';
import { observer, useObserver } from 'mobx-react-lite';
import { collectBackgroundCommands, collectSubagents } from '@renderer/features/sessions/view/background-task-rosters';
import { dismissSubagent } from '@renderer/features/sessions/view/subagent-dismissals';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { SurfaceShownContext } from '@/lib/retainedSurface';
import { nativeChatAppearance } from '@renderer/lib/chat/native-chat-appearance.css';
import { useMarkSeenWhenShown } from '@renderer/features/sessions/hooks/use-mark-seen-when-shown';
import { createPortal } from 'react-dom';
import { sessionRegistry } from '@renderer/features/sessions/stores/session-registry';
import { sessionAgentBindings } from '@renderer/features/sessions/stores/session-agent-bindings';
import { useWelcomeSuggestions } from './welcome-suggestions';
import { usePaneContext } from '@renderer/features/tabs/pane-context';
// TODO(conversations-extraction): Inject task editor/file-opening behavior into ACP chat.
import {
  makeFileLinkHandlers,
  openFileBesideConversation,
  reopenSessionOutput,
} from '@renderer/features/sessions/stores/open-file-in-file-editor';
// TODO(conversations-extraction): Pass task state into ACP chat instead of importing task stores.
import {
  getSessionView,
} from '@renderer/features/sessions/stores/session-selectors';
import { sessionConversationTabId } from '../view/session-pane-policy';
import {
  parseIssueMentionToken,
} from '@renderer/lib/chat/chat-mention-provider';
import { AgentConversationView as ChatTranscript } from '@renderer/lib/chat/agent-conversation-view';
import { useSessionChatLayout } from '@renderer/lib/chat/use-session-chat-layout';
import { refuseLink, refuseUnopenableLink } from '@renderer/lib/open-web-link';
import type { ChatCommands, ChatView } from '@renderer/lib/chat/chat-transcript';
import { openShellSettings } from '@renderer/lib/open-shell-settings';
import { openShellFeedback } from '@renderer/lib/open-shell-feedback';
import { toast } from '@renderer/lib/hooks/use-toast';
import { openAgentAppDetail } from '@renderer/features/apps/agent-app-detail-navigation';
import { useNavigate } from '@renderer/lib/layout/navigation-actions';
import type { SessionCondition as ChatSessionCondition } from '@gugu/session-chat-ui';

/** 面板手上的那一行:按钮带着处理函数。写进 store 的只有数据,处理函数留在面板上(`onConditionAction` 按序号取)。 */
type PanelCondition = Omit<ChatSessionCondition, 'actions'> & {
  actions?: readonly { label: string; pending?: boolean; run: (anchor?: HTMLElement) => void }[];
};
import { rpc } from '@renderer/lib/ipc';
import { machineLabel } from '@renderer/lib/machine-clients';
import { machineUnavailableLabel } from '../machine-unavailable-label';
import { wakingMachine } from '../session-wake-steps';
import { useCloudComputerTalk } from '@/components/cloudComputer/talk';
import { openAppsLocation } from '@renderer/features/apps/apps-location';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { readConversationFile } from '@/components/session-watch/sessionTimelineClient';
import { readOpenedImageThumbnail } from '@/components/session-watch/opened-output-open';
import { openDiagramViewer } from '@/lib/imageViewer';
import { resolveSignInMethod } from '@renderer/features/settings/agents-page/agent-account';
import { pathAttachmentTarget } from '@gugu/session-chat-ui/markdown-attachment-mentions';
import { resolveAttachmentDataUrl } from './acp-attachment-image';
import { heldDeliveredAttachment } from '@renderer/lib/chat/delivered-message-presentation';
import { useBirthGroupJoin } from './use-birth-group-join';
import { useAgents } from '@renderer/lib/stores/use-agents';
import { agentForksOn } from '@shared/core/agents/agent-payload';
import { startSessionFork } from '@renderer/features/sessions/fork-session';
import {
  ThreadWelcome,
  type ThreadSuggestion,
} from '@renderer/lib/ui/assistant-ui/thread-welcome';
import { log } from '@renderer/utils/logger';
import { useOpenedOutputMenu } from './opened-output-menu';
import type { AcpChatTabResource } from './acp-chat-tab-resource';
import { isEditableElement } from './acp-chat-view-commands';
import { useCommandProvider } from '@renderer/lib/commands/use-command-provider';
import { deepActiveElement } from '@renderer/features/sidebar/session-navigation-focus';
import {
  openMembershipPage,
} from '@renderer/features/sessions/session-config/use-composer-model-options';
import {
  refreshPlatformModelCatalogs,
} from '@renderer/features/sessions/session-config/platform-model-catalog';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { failureReason, failureText, guguReasonCopy, guguReasonText, reasonActions, startFailureText } from '@renderer/features/sessions/gugu-reason';
import { askPlatformAgain } from '@renderer/features/sessions/platform-retry';
import { guguReasonOf, type SessionpageOpenedFileReadRequest } from '@gugu/session-core/session-record/contract';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { useBoundChatView } from './use-bound-chat-view';
import { useSessionHeroCopy } from './use-session-hero-copy';
import { useLastTurnSignIn } from './use-last-turn-sign-in';
import { useAgentAuthStatus } from '@renderer/lib/stores/use-agent-auth-status';
import { isAuthExpired } from '@renderer/lib/stores/harness-auth-expiry';
import { canStartFreshSession } from '@renderer/lib/core/sessions/session-recovery';
import { FindBar } from '@renderer/lib/ui/find-bar';
import { useFindBar, type FindBackend } from '@renderer/lib/ui/use-find-bar';
import type { SessionMessageKey } from '@renderer/localization/messages';
import type { InterruptedBy } from '@shared/core/sessions/sessions';
import { ComposerForStore } from './acp-composer-for-store';
import { composerCanSubmit } from './composer-can-submit';
import { sendAdmission } from './send-admission';
import { declaredMessageKey } from '@renderer/localization/declared-message-key';

// ── AcpChatPanel ──────────────────────────────────────────────────────────────
//
// One persistent ChatTranscript is mounted for the lifetime of this panel.
// When the active conversation changes, props.state identity changes, which
// triggers ChatTranscript's setModel effect — the Solid view swaps ChatState
// in-place without dispose/recreate, preserving per-conversation scroll.
//
// The composer subtree is keyed by conversationId so draft text, focus, and
// editor state reset on each switch (equivalent to the old remount behavior).


const INTERRUPTED_LABEL = {
  update: 'transcript.condition.turnInterruptedUpdate',
  restart: 'transcript.condition.turnInterruptedRestart',
  unclean: 'transcript.condition.turnInterruptedUnclean',
} as const satisfies Record<InterruptedBy, SessionMessageKey>;

const SIGN_IN_LEADS = {
  revoked: 'chat.signInRevokedLead',
  expired: 'chat.signInExpiredLead',
  gone: 'chat.signInGoneLead',
} as const satisfies Record<string, SessionMessageKey>;

export const AcpChatPanel = observer(function AcpChatPanel({
  tabKind = 'acp-chat',
}: {
  tabKind?: 'acp-chat' | 'side-chat';
}) {
  const { translate } = useSessionMessages();
  const feedback = useCapability('feedback');
  const { navigate } = useNavigate();
  const { pane } = usePaneContext();

  const activeTab = pane.resolvedTabs.find((t) => t.isActive && t.kind === tabKind);
  const store = activeTab ? (activeTab.resource as AcpChatTabResource).store : null;

  const visibility = useConversationVisibility(useContext(SurfaceShownContext));
  const rootRef = visibility.ref;
  const reading = useNativeConversationRead(store ? machineRegistry.machineOf(store.runtimeSessionId) : null, store?.runtimeSessionId, visibility.shown, () => {
    const transcript = store?.chatState.transcript.state;
    return transcript ? [...transcript.committedTurns, ...(transcript.activeTurnSnapshot ? [transcript.activeTurnSnapshot] : [])] : [];
  });
  const editorApiRef = useRef<PromptEditorRef | null>(null);
  const viewRef = useRef<ChatView | null>(null);
  const sourceMessage = useSessionSourceMessage(store, viewRef, () => toast({ title: translate('transcript.originalMessageMissing'), variant: 'destructive' }));
  const [composerSlot, setComposerSlot] = useState<HTMLElement | null>(null);
  const [heroSlot, setHeroSlot] = useState<HTMLElement | null>(null);
  // 一个对话框认两种内容:transcript 里的图片走 `src`,输入框里的文本附件走 `text`(#5269)。
  const [viewer, setViewer] = useState<
    { src?: string; alt?: string; text?: string; truncated?: boolean } | null
  >(null);
  // Only the latest click may open the viewer (renders resolve out of order once one has to load mermaid); a newer
  // click aborts the one before, which also drops it from the render queue.
  const mermaidViewerRender = useRef<AbortController | null>(null);
  const placementSessionRef = useRef<string | null>(null);
  const placementHadWelcomeRef = useRef<boolean | null>(null);
  // True while the scroll viewport is at the tail. Defaults to true so the
  // button does not flash on mount before the first frame fires.
  /** 「这个模型要会员」那一行:由输入框那一格判出来报上来(它手上有目录),面板只负责挂条件行(#7056)。 */
  const [membershipLock, setMembershipLock] = useState<{ modelName: string } | null>(null);
  const [modelMenuRequest, setModelMenuRequest] = useState(0);
  const [permissionMenuRequest, setPermissionMenuRequest] = useState(0);

  // @@@late-view-binding (#4452) — 晚到的 transcript view 的绑定归 `useBoundChatView`。
  //
  // ⚠️ 它在一个**单独的模块**里，理由只有一个：判据必须能导入**同一份**实现。
  // 这几行原本写在这里，判据自己抄了一份同形的接线去测 —— 于是把产品这段整个回退，
  // 判据照样 2/2 通过（实测）。判据的主语错了，绿灯就是空头支票。
  // ref 保留给回调里按需读取的那几处（键盘命令、滚到底部按钮），它们不依赖渲染时机。
  const {
    view: chatView,
    onReady: bindReadyView,
    onGone: bindGoneView,
  } = useBoundChatView(store);
  const handleReady = useCallback(
    (view: ChatView) => {
      viewRef.current = view;
      bindReadyView(view);
      setComposerSlot(view.composerSlot);
      setHeroSlot(view.heroSlot);
    },
    [bindReadyView]
  );
  // transcript 没了时必须把句柄交回去。留着一个已 dispose 的 view 比留 null 更糟：
  // `?.` 不再短路，调用会真的落到一个已释放的 Solid root 上。
  const handleTranscriptGone = useCallback(() => {
    viewRef.current = null;
    bindGoneView();
    setComposerSlot(null);
    setHeroSlot(null);
  }, [bindGoneView]);
  useSearchedSessionReveal(store, chatView, sourceMessage.reveal);

  /**
   * 滚到顶 ⇒ 往上翻一页(#5381)。
   *
   * 取回来的那一页交给 `view.loadOlder()` —— 它负责 prepend 并把滚动位置钉在原来那一行上,
   * 否则内容一插进去,用户正在看的位置就被顶走了。
   *
   * ⚠️ 到顶会**反复**触发,并发由 store 那侧的 `_loadingOlder` 挡住;翻不动时返回空数组,
   * 这里就什么都不做 —— 到顶是常态,❌ 不是错误,不弹任何东西。
   */
  const handleReachStart = useCallback(() => sourceMessage.loadOlder(), [sourceMessage.loadOlder]);

  const showWelcome = useObserver(() => store?.showWelcome ?? false);
  // Dock immediately after creation. Loading history can flip isEmpty
  // twice before the first message, so only the welcome should move in the main chat.
  const placement = !showWelcome ? 'bottom' : tabKind === 'side-chat' ? 'center' : 'bottom-with-hero';
  const activeSessionId = store?.sessionId ?? null;
  // Keyed on the conversation too: switching conversation re-runs an open query in the new one.
  const findBackend = useMemo<FindBackend | null>(
    () =>
      chatView && activeSessionId
        ? { find: (q) => chatView.find(q), step: (d) => chatView.findStep(d), clear: () => chatView.clearFind() }
        : null,
    [chatView, activeSessionId]
  );
  // A jump opens folds, so searching on every keystroke would open folds for each partial word typed.
  const findBar = useFindBar({ rootRef, backend: findBackend, debounceMs: 150 });
  const chatLayout = useSessionChatLayout();

  // ⚠️ 依赖里是 `chatView` 而不是 `composerSlot`：这条 effect 从不读 composerSlot，它只是
  // 恰好在 view 到达时一起变，所以「句柄晚到时重跑」这件事是**搭便车**来的 ——
  // 一次「清掉没用到的依赖」就会把它变回 #4452 那个形状（对着 null ref 跑一次，然后再不重跑）。
  // 依赖句柄本身，重跑的理由就写在依赖里。
  useEffect(() => {
    if (!store || !chatView) return;
    const sameSession = placementSessionRef.current === store.sessionId;
    const hadWelcome = placementHadWelcomeRef.current === true;
    chatView.setComposerPlacement(placement, {
      animate: tabKind === 'side-chat' && sameSession && hadWelcome && !showWelcome,
    });
    placementSessionRef.current = store.sessionId;
    placementHadWelcomeRef.current = showWelcome;
  }, [store, activeSessionId, showWelcome, chatView, placement, tabKind]);

  // State-driven notification clearing: mark the active conversation as seen
  // immediately when the panel is showing it. This covers the split-pane case
  // where the same tab stays active and onActivate() does not re-fire.
  const sessionStore = useObserver(() =>
    store
      ? sessionRegistry.get(store.sessionId)?.sessions.get(store.sessionId)
      : undefined
  );
  const agents = valueOf(useAgents());
  const providerId = sessionStore?.data.providerId ?? null;
  // 上一轮被宿主的退出打断(开机收残记下的):停着时说明原因;兼容旧 error 记录,下一轮开工就不是了。
  const interruptedBy = sessionStore?.status === 'idle' || sessionStore?.status === 'error'
    ? (sessionStore.data.interruptedBy ?? null) : null;
  const agent = agents?.find((candidate) => candidate.id === providerId) ?? null;
  // 与 composer、抽屉的「账号」行共用同一份判据(#6100)—— ❌ 不在这里再抄一个 find。
  const cliAuthMethod = resolveSignInMethod(agent?.capabilities);

  // #4900 登录门不是「加载失败」,它只是「还没登录」——一个可推迟的动作。
  // 现在它与其余故障走同一条路:消息列表末尾的一行(spec `session-always-openable`),
  // 所以这里不再需要一个把它从整页覆盖层里摘出来的标志 —— 整页覆盖层本身已经没有了。

  /**
   * 「去登录」「重新登录」= 打开这一家的连接面板(#2507,与订阅页、资源库详情同一块),就地配置:不换路由、不代发消息,
   * 关掉后回到原会话;「我已登录」仍只重试原会话。一个连接都没有时面板直接是「添加连接」表单。
   * 能走到这里的家都声明了一种能在咕咕里发起的登录(`cliAuthMethod`),所以都有这个面板(`agentOffersConnections`)。
   */
  const connections = useConnectionPanel();
  const machine = store ? machineRegistry.machineOf(store.projectId) : null;
  const openAgentAccount = useCallback((anchor?: HTMLElement) => {
    if (!providerId || !cliAuthMethod) return;
    if (agentSignsInOnly(agent)) connections.signIn(agent!, machine);
    else if (agent && agentOffersConnections(agent)) connections.show(agent, machine, anchor);
  }, [cliAuthMethod, providerId, agent, machine, connections.show, connections.signIn]);

  /**
   * #6264「登录已失效」:最近一轮因这家的登录不能用了而失败,且这台电脑上它此刻仍标着失效。
   * 两个条件缺一不可 —— 重新登录成功(或别处一次会话成功)撤掉标记的那一刻,这一行自己消失,
   * 而那一轮的失败行照旧留在历史里说「登录已失效」(那是当时的事实)。
   */
  const lastTurnSignIn = useLastTurnSignIn(store?.chatState.transcript);
  // #6264 会话在别的机器上:登录读数与重新登录都在那台机器上(与资源库「账号」一行同一条路)。
  const { auth: harnessAuth } = useAgentAuthStatus(providerId, { probe: false, machine });
  const signInExpired = !!lastTurnSignIn && isAuthExpired(harnessAuth);
  // 同一个信号(这一轮因凭据不能用而失败),而这家在这台电脑上压根没登录过(MiMo 没 key 时):说「还没登录」。
  const signInMissing = !!lastTurnSignIn && !signInExpired && harnessAuth?.status?.kind === 'unauthenticated';
  // Expired credentials go directly to the existing login flow, scoped to this session's machine.
  const signInAgain = useCallback((anchor?: HTMLElement) => {
    if ((signInExpired || lastTurnSignIn === 'revoked') && agent) connections.signIn(agent, machine);
    else openAgentAccount(anchor);
  }, [signInExpired, lastTurnSignIn, agent, machine, connections.signIn, openAgentAccount]);

  // #4900 登录 ❌ 不自动发起。owner 2026-09-04:「我不登录也行啊」——自动弹登录终端会
  // 连带跑起厂商的 `<cli> login`,浏览器随即弹出授权页,这就是「强登」本身。
  // 更糟的是它会成环:`retry()` 期间 loadError 短暂为空,任何以「登录门还在不在」为判据的
  // 「只弹一次」都会被重置,于是每点一次「我已登录」就再跑一次 login、浏览器再弹一次。
  // 入口留在下面那条细横幅上,由人点。

  /**
   * 把加载失败翻成消息列表末尾的一行（spec `session-always-openable`）。
   *
   * owner 2026-09-19:「任何 bug 都不应该让会话打不开才对吧,也不应该有任何需要横幅性质的
   * ui 表达,有问题就像消息一样贴消息列表才对吧」。这段就是那条裁决在聊天面板上的落点 ——
   * 此前这里是一张 `inset-0` 的不透明错误页,把已经画好的聊天记录整块盖住。
   *
   * ⚠️ 它 ❌ 不进转录条目:条件消失这一行就该消失(装好引擎之后不许还留着一句「没装」),
   * 所以写的是视图那一格 `session.setCondition`,不是 `transcript`。
   */
  // 会话还在起这件事 ❌ 不进这一格(behavior session-page「打开速度」):首条消息下方显示投递状态,开轮后才计时。
  // 当前启动步骤也写在同一条投递状态里。要人做的事(登录、会员)照常在下面说。
  // 「重来」在途:按钮停下,❌ 连点各投一遍首轮。
  const [restarting, setRestarting] = useState(false);
  const birthGroup = useBirthGroupJoin(store?.sessionId);
  const conditionRuns = useRef<readonly ((anchor?: HTMLElement) => void)[]>([]);
  // The line to the machine this session is on, said as the page before it and the sidebar dot say it: while it is not
  // open, that is what holds the page (「正在连接 X…」, offline, sign-in, too old), not the session.
  const machineLinkLabel = store ? machineUnavailableLabel(store.projectId) : null;
  const machineOffline = !!machine && remoteHostsStore.connectionState(machine) === 'offline';
  const machineWaking = wakingMachine(machine);
  const onHistorySyncCommit = useCallback((visible: boolean) => {
    if (machine && activeSessionId && tabKind === 'acp-chat') timelineLabelCommitted({ deviceId: machine, sessionId: activeSessionId }, visible);
  }, [machine, activeSessionId, tabKind]);
  const syncing = useSelect(sessionStreams, streams => !!machine && !!activeSessionId && !machineLinkLabel
    && tabKind === 'acp-chat' && syncingCachedTimeline({ deviceId: machine, sessionId: activeSessionId }, streams));
  const wakeMachine = useCallback(() => { if (machine) void remoteHostsStore.wakeCloudComputer(machine); }, [machine]);
  const cloudTrouble = useCloudComputerTalk(machine, {
    wakeFailed: machine ? remoteHostsStore.wakeFailure(machine) : null,
    wake: wakeMachine,
    manage: () => openAppsLocation({ tab: 'computer' }),
  });
  useEffect(() => {
    if (store?.loadError) log.error('Session condition failure', { sessionId: store.sessionId, error: store.loadError });
  }, [store, store?.loadError]);
  // ACP bootstrap only owns transcript readiness. Keep the composer mounted while the runtime
  // creates the starting machine and accepts prompts into its queue.
  // 会话永远打得开,输入框就永远在(spec `session-always-openable`)。打进去的话进队列,
  // 引擎一好就发出去 —— ❌ 不再因为 loadError 把整个 composer 从 DOM 里摘掉,
  // 那让「看得见但动不了」变成了另一种打不开。
  //
  // ⚠️ 例外只有侧边对话(`isTransient`):它是运行时视图,**自己没有一份历史**,
  //    分叉失败时那条会话压根不存在 —— 摆一个发不出去的输入框比不摆更坏。
  //    真实会话不适用这条:它们的记录在库里,输入进队列等引擎就绪即可。
  const showComposer = !store?.isTransient || store.loadError === null;
  // Computed in render from what the panel holds, ❌ an effect that works it out after paint.
  const condition = useMemo((): PanelCondition | null => {
    if (!store) return null;
    // 有没有可重来的首轮,**进这一行之前就知道**(同 ProviderSessionMissingView 的判据)。
    const canRestartSession = canStartFreshSession('provider_session_missing',
      sessionRegistry.get(store.sessionId)?.sessions.get(store.sessionId)?.data
        .firstUtterance
    );
    const error = store.loadError;
    // A turn left to reconcile says the same and more (below); a session failure other than the lost line is its own.
    if (machineLinkLabel && !store.reconcileAwaitingLink && (!error || error.kind === 'connection_lost')) {
      // 买来的那台干不了活的原因,比「连不上」说得清,也带着能办的那一件。
      if (cloudTrouble) return { code: 'machine-unreachable', label: cloudTrouble.text, detail: 'bought-computer', actions: cloudTrouble.action ? [cloudTrouble.action] : [] };
      // A waking cloud computer is said once, with its steps, above the composer (SessionWakeSteps).
      if (machineWaking && showComposer) return null;
      return {
        code: 'machine-unreachable',
        label: machineLinkLabel,
        detail: 'machine-link-not-open',
        ...(error ? { actions: [{ label: translate('transcript.condition.retry'), run: () => store.retry() }] } : {}),
      };
    }
    if (!error && membershipLock) {
      // #7056 会员中途到期:说清原因、给两条去路;发送键在输入框那一格已经停下了。
      return ({
        code: 'membership-required',
        // 要会员的只有咕咕提供的模型;名字照模型按钮上的叫法(「咕咕 X」),❌ 裸名 —— 用户自己的同名模型不用会员。
        label: guguReasonText('membership-required', translate, membershipLock.modelName),
        detail: 'membership-required',
        // 「我开好了」= 让下拉重取目录:开成了,这一格自然变回 null。
        actions: reasonActions('membership-required', { joinMembership: openMembershipPage, retry: refreshPlatformModelCatalogs }, translate),
      });
    }
    if (!error && store.reconcileAwaitingLink) {
      // 刚讲完的那一轮留在上面,线回来再对账补全(acp-chat-store @@@reconcile-across-link-loss)。
      return ({
        code: 'machine-unreachable',
        label: translate('transcript.condition.turnAwaitsLink'),
        detail: 'reconcile-awaiting-link',
      });
    }
    if (!error && interruptedBy && !signInExpired && !signInMissing) {
      return ({
        code: 'turn-interrupted',
        label: translate(INTERRUPTED_LABEL[interruptedBy]),
        detail: `interrupted-by-${interruptedBy}`,
      });
    }
    if (!error && birthGroup.join && !signInExpired && !signInMissing) {
      // Started from a group chat and not in it: messages there cannot reach this agent until the join succeeds.
      return {
        code: 'group-join-failed',
        label: translate('transcript.condition.groupJoinFailed'),
        detail: birthGroup.join.reason,
        actions: [{ label: translate('transcript.condition.retry'), pending: birthGroup.retrying, run: birthGroup.retry }],
      };
    }
    if (!error) {
      return (
        signInExpired || signInMissing
          ? {
              code: 'auth-required',
              label: translate(lastTurnSignIn === 'revoked' ? 'chat.signInRevokedLead' : signInExpired ? 'chat.signInExpiredLead' : 'chat.signInMissingLead', {
                agent: agent?.name ?? providerId ?? '',
              }),
              detail: signInExpired ? 'sign-in-expired' : 'sign-in-missing',
              ...(cliAuthMethod
                ? {
                    actions: [{
                      label: translate(signInExpired || lastTurnSignIn === 'revoked' ? 'chat.signInAgain' : 'transcript.condition.signIn'),
                      run: signInAgain,
                    }],
                  }
                : {}),
            }
          // Turns before these were let go, the host's store having failed: the history is missing, not ended here.
          : store.historyLost ? { code: 'history-unavailable', label: translate('transcript.condition.historyFailed'), detail: 'turn-store-failed' } : null
      );
    }
    const retry = { label: translate('transcript.condition.retry'), run: () => store.retry() };
    const condition = ((): PanelCondition => {
      switch (error.kind) {
        case 'harness_not_installed':
          // 引擎不在盘上 —— 重试修不好它,所以这一行 ❌ 不给「再试一次」,给安装入口。
          return {
            code: 'harness-missing',
            detail: error.message,
            ...(providerId
              ? {
                  actions: [
                    {
                      label: translate('transcript.condition.install'),
                      // 与任务配置页里「去装这个 agent」同一条路(initial-session-field.tsx)。
                      run: () => openAgentAppDetail(navigate, providerId, machine),
                    },
                  ],
                }
              : {}),
          };
        case 'runtime_upgrade':
          // 版本低于下界:说出要几、现在是几(与终端腿 #6341 同一句),给更新入口;升好了点重试。
          return {
            code: 'start-failed',
            label: translate('sessionError.runtimeUpgradeRequired', {
              harnessName: agent?.name ?? providerId ?? '',
              supportedFloor: error.supportedFloor,
              installedVersion: error.installedVersion,
            }),
            detail: error.message,
            actions: [
              ...(providerId
                ? [{
                    label: translate('sessionError.runtimeUpgradeOpenInstaller', { harnessName: agent?.name ?? providerId }),
                    run: () => openAgentAppDetail(navigate, providerId, machine),
                  }]
                : []),
              retry,
            ],
          };
        case 'harness_updating':
          // 引擎在盘上、正在被换掉,十秒左右自己就好 —— 这一行只说事实,不摆动作。
          return { code: 'harness-updating', detail: error.message };
        case 'auth_required': {
          const primary = initialAuthAction(error, providerId, cliAuthMethod !== null);
          const again = error.signInReason === 'revoked' || error.signInReason === 'expired';
          const recovery = {
            'sign-in': { label: translate(again ? 'chat.signInAgain' : 'transcript.condition.signIn'),
              run: again && agent ? () => connections.signIn(agent, machine) : openAgentAccount },
            'model-settings': { label: translate('chat.recoveryOpenModelSettings'), run: () => openShellSettings('model', undefined, machine) },
          };
          // 两颗都不能少(#4900):「去登录」与「我登好了」是两个动作,后者 ❌ 不能用「重试」顶替。
          return {
            code: 'auth-required',
            ...(error.signInReason ? { label: translate(SIGN_IN_LEADS[error.signInReason], { agent: agent?.name ?? providerId ?? '' }) } : {}),
            detail: error.message,
            actions: [
              ...(primary ? [recovery[primary]] : []),
              { label: translate('chat.signInDone'), run: () => store.retry() },
            ],
          };
        }
        case 'provider_session_missing':
          // 上面的聊天记录都还在(库里那份先画出来了);没的是引擎那侧的上下文。
          // ⚠️ 必须给出路:`restartSession` 是全产品唯一一条「照记着的首轮重来」的路
          //    (spec session-resume),此前它只挂在被这次改造拆掉的那张整屏页上。
          //    没有首轮可重来的存量空壳会话不摆这颗 —— ❌ 不摆点下去才发现不行的按钮。
          return {
            code: 'provider-session-missing',
            detail: error.message,
            actions: [
              // The original engine session again (its record may be back): a person's action, never automatic.
              { label: translate('transcript.condition.reconnectOriginal'), run: () => store.retry() },
              ...(canRestartSession
                ? [{
                    label: translate('transcript.condition.startFresh'),
                    pending: restarting,
                    run: () => {
                      if (restarting) return;
                      setRestarting(true);
                      void sessionRegistry
                        .get(store.sessionId)
                        ?.restartSession(store.sessionId)
                        .catch(() => toast({ title: translate('chat.providerSessionMissingTitle'), variant: 'destructive' }))
                        .finally(() => setRestarting(false));
                    },
                  }]
                : []),
            ],
          };
        case 'adapter_lost':
          return {
            code: 'adapter-lost',
            detail: error.message,
            actions: [{ label: translate('transcript.condition.reconnect'), run: () => store.retry() }],
          };
        case 'connection_lost':
          // 断的是到那台机器的线,❌ 引擎:说是哪台、连上后会自己重新打开(store 在线变通时再开);等不及的照样能点。
          return {
            code: 'machine-unreachable',
            label: translate('transcript.condition.machineLinkLost', { device: machineLabel(error.deviceId) }),
            detail: error.message,
            actions: [retry],
          };
        case 'journal_unreachable':
          return {
            code: 'history-unavailable',
            label: error.deviceId === null
              ? translate('transcript.condition.journalUnreachable', { link: error.link })
              : translate('transcript.condition.journalUnreachableOn', { link: error.link, device: machineLabel(error.deviceId) }),
            detail: error.message,
            actions: [retry],
          };
        case 'history_unavailable':
          return {
            code: 'history-unavailable',
            label: translate('transcript.condition.historyFailed'),
            detail: error.message,
            actions: [retry],
          };
        default: {
          // 咕咕这一侧的失败按原因表说、给原因表的按钮(#7103);咕咕以外的(harness / provider)认得的给修法,认不得的
          // 说是哪一步、原话照原样(owner 12-02 msg:d7980b6d、msg:54458bdc;user-copy-leak-check 的基线登记了这一处)。
          const reason = failureReason(error.message);
          const membership = reason !== null && guguReasonCopy(reason).action === 'join-membership';
          const summary = sessionStartSummary(error, translate);
          const text = reason === 'key-unreadable' ? startFailureText(error.message, translate, machine && machineLabel(machine), machineOffline)
            : reason ? failureText(error.message, translate, membership ? membershipLock?.modelName : null)
              : summary?.text ?? sessionStartFailureLine(error, translate);
          // The harness said what this failure means (explainError): that sentence, in the UI's language, is what the
          // failure row says (its label); the generic line moves to the detail.
          const explanation = 'explanation' in error && error.explanation
            ? translate(declaredMessageKey(error.explanation.key, 'ACP error explanation')!, error.explanation.params ?? {})
            : null;
          if (!reason) return { code: 'start-failed', label: explanation ?? text, detail: text, raw: summary?.details, actions: isCodexProviderStartupKind(codexStartupKind(error))
            ? [{ label: translate('sessionError.codexChooseModel'), run: () => setModelMenuRequest((value) => value + 1) }]
            : [retry] };
          return {
            code: membership ? 'membership-required' : 'start-failed',
            label: text,
            detail: `gugu-models:${reason}`,
            actions: reason === 'key-unreadable' && machineOffline ? [] : reasonActions(reason, {
              // 人点的:先让宿主清掉签咕咕额度的退避,真去问一次;会员可能是在别处开的,先重取目录。
              retry: () => {
                refreshPlatformModelCatalogs();
                void askPlatformAgain(store.runtimeSessionId).then(() => store.retry());
              },
              switchModel: () => setModelMenuRequest((value) => value + 1),
              joinMembership: openMembershipPage,
              openModelSettings: () => openShellSettings('model', undefined, machine),
            }, translate),
          };
        }
      }
    })();
    return condition;
  }, [store, store?.loadError, store?.reconcileAwaitingLink, store?.historyLost, providerId, cliAuthMethod, openAgentAccount, translate, machine, navigate, signInExpired, signInMissing, lastTurnSignIn, signInAgain, agent, connections.signIn, membershipLock, interruptedBy, restarting, birthGroup.join, birthGroup.retrying, birthGroup.retry, machineLinkLabel, machineOffline, machineWaking, showComposer, cloudTrouble?.text, cloudTrouble?.action?.label]);
  useEffect(() => {
    if (!store) return;
    conditionRuns.current = condition?.actions?.map((action) => action.run) ?? [];
    store.chatState.session.setCondition(
      condition && { ...condition, actions: condition.actions?.map(({ label, pending }) => ({ label, pending })) },
    );
  }, [store, condition]);

  /**
   * 还在跑的后台命令与子智能体 → 消息列表末尾那一行(owner 2026-10-27:去掉右上角「摘要」卡,后台任务放进主对话)。
   * 收集逻辑与从前那张卡同一套(`background-task-rosters.ts`):每来一条消息、运行时报的在跑集合变了、人按了 ×,重算一次;
   * 内容没变,转录那一格自己会挡住(`sameBackgroundTasks`)。
   */
  useEffect(() => {
    if (!store) return;
    return autorun(() => {
      store.chatState.session.setBackgroundTasks({
        commands: collectBackgroundCommands(store.sessionId, translate('transcript.backgroundCommand')),
        subagents: collectSubagents(store.sessionId, translate('transcript.subagent')),
      });
    });
  }, [store, translate]);

  useMarkSeenWhenShown(sessionStore, visibility.shown && !store?.isTransient, store?.sessionId);

  // Jump to latest also works from the composer. ⌘↑/⌘↓ belong to the sidebar by default.
  useCommandProvider({
    scopeId: 'session-sub',
    isActive: (element) => !!store && !!element && !!rootRef.current?.contains(element),
    getCommands: (doc) => [
      { id: 'chat.scrollToTop', enabled: !isEditableElement(deepActiveElement(doc)), execute: () => { viewRef.current?.scrollToTop({ behavior: 'smooth' }); } },
      { id: 'chat.scrollToBottom', execute: () => { viewRef.current?.scrollToBottom({ behavior: 'smooth' }); } },
    ],
  });

  /** Text attachments open in the panel preview. */
  const handleAttachmentView = useCallback((att: ComposerAttachment) => {
    setViewer({
      alt: att.name,
      text: att.previewText,
      truncated: att.previewTruncated,
    });
  }, []);

  const welcomeSuggestions = useWelcomeSuggestions();
  const hero = useSessionHeroCopy(sessionStore?.data);
  const handleSelectSuggestion = useCallback(
    (suggestion: ThreadSuggestion) => {
      // submitPrompt toasts a failure; the suggestion stays on screen to click again.
      void store?.submitPrompt(suggestion.prompt).catch(() => undefined);
    },
    [store]
  );

  // 附件卡右边「侧边栏 ▾」那张打开方式菜单(#7193)。
  const outputMenu = useOpenedOutputMenu({ projectId: store?.projectId ?? '', sessionId: store?.sessionId ?? '' });

  const historyActionsEnabled = store?.canRevertHistory ?? false;
  const messageEdit = store?.messageEdit;
  const messageEditPending = store?.reverting ?? false;
  // The agent speaking in this transcript is this task; its name is the task's one name.
  const conversationAgentName = sessionStore?.data.title ?? null;
  const conversationAgentUserId = store ? sessionAgentBindings.bindingFor(store.sessionId)?.agentUserId ?? null : null;
  const canForkSession = !!store && agentForksOn(agents?.find(agent => agent.id === providerId)?.capabilities, 'acp');
  const quotes = useSessionMessageQuotes(store, editorApiRef, {
    canEdit: (itemId) => (store?.isRejectedInput(itemId) ?? false) || (historyActionsEnabled && (store?.canRevertMessage(itemId) ?? false)),
    onEdit: (itemId) => store?.beginMessageEdit(itemId),
    ...(canForkSession ? { onForkSession: () => startSessionFork({ projectId: store.projectId, sessionId: store.sessionId, navigate, translate }) } : {}),
  });
  const openWebLink = useOpenWebLink();
  const transcriptCommands = useMemo<ChatCommands>(
    () => {
      // A file this session opened or sent, read on the machine the session runs on.
      const readSessionFile = (request: SessionpageOpenedFileReadRequest) => {
        const machine = store ? machineRegistry.machineOf(store.runtimeSessionId) : null;
        return readConversationFile(!machine, machine ?? '', request);
      };
      const page = store ? { kind: 'session' as const, projectId: store.projectId, sessionId: store.sessionId } : null;
      return ({
      ...outputMenu.commands,
      onHeldShown: (itemId) => store?.fillHeldTurn(itemId),
      onConversationReply: sourceMessage.reveal,
      onMessageTextMount: quotes.onMessageTextMount,
      flashMessageId: sourceMessage.flashMessageId,
      conversationAgentName: () => conversationAgentName,
      conversationAgentSession: () => store?.sessionId ?? null,
      conversationAgentUserId: () => conversationAgentUserId,
      // The session's turns are stamped on its machine's clock: time them on that clock (`@@@host-clock`).
      conversationClock: () => hostNow(store ? machineRegistry.machineOf(store.runtimeSessionId) : null),
      readConversationFile: readSessionFile,
      onOpenSender: openMessageSender,
      classifyLink: classifyFileLink,
      // A link on the agent's page is asked on this page: a folder file opens beside it, whatever chats exist.
      onOpenLink: (href) => followConversationLink(href, page),
      // submitPrompt toasts a failure; the page stays to be used again.
      canPageReply: () => !!store && composerCanSubmit({ ...sendAdmission(store), hasDraft: true, membershipLocked: membershipLock?.modelName !== undefined }),
      onPageReply: (text) => void store?.submitPrompt(text).catch(() => undefined),
      conversationPage: () => page,
      onOpenWebLink: (href, click) => openWebLink(href, click) || refuseUnopenableLink(href),
      onUnopenableLink: () => refuseLink(null),
      // transcript 自己那颗停止按钮（用户消息卡右下角）一直**没有**接过宿主 ——
      // `commands().onStop?.()` 在 `?.` 上整条短路，按下去一个字节都不发（#3498 查出来的，
      // 与 #3500 同形）。composer 上那颗是另一条路，它一直是通的，于是这颗死按钮
      // 被它掩护着看不出来。⇒ 这里补上；同时 UserMessageCard 改成没接回调就不渲染。
      canRevertMessage: (itemId) => (store?.isRejectedInput(itemId) ?? false) || (historyActionsEnabled && (store?.canRevertMessage(itemId) ?? false)),
      canDiscardSend: (itemId) => store?.canDiscardSend(itemId) ?? false,
      onDiscardSend: (itemId) => store?.discardRejectedInput(itemId),
      ...(machineLinkLabel ? {} : { onCancelSend: (itemId: string) => store?.cancelWaitingSend(itemId) }),
      onEditMessage: ({ itemId }) => store?.beginMessageEdit(itemId),
      onRetrySend: (itemId) => store?.retryPendingInput(itemId),
      editingMessage: messageEdit ? {
        itemId: messageEdit.itemId,
        text: messageEdit.text,
        pending: messageEditPending,
        canSubmit: (historyActionsEnabled || !!store?.isRejectedInput(messageEdit.itemId)) && !messageEditPending && messageEdit.text.trim().length > 0,
        // A rejected input has no reply yet: sending it removes nothing.
        notice: store?.isRejectedInput(messageEdit.itemId) ? undefined : translate('transcript.editRemoves'),
        onChange: (text) => store?.changeMessageEdit(messageEdit.itemId, text),
        onCancel: () => store?.cancelMessageEdit(messageEdit.itemId),
        onSubmit: () => void store?.sendMessageEdit(messageEdit.itemId),
        ...(store?.canRestoreFiles(messageEdit.itemId) ? { restoreFiles: {
          checked: messageEdit.restoreFiles === true,
          onChange: (checked: boolean) => store.changeMessageEditRestoreFiles(messageEdit.itemId, checked),
        } } : {}),
      } : undefined,
      onStop: () => {
        if (!store) return;
        store.stop();
      },
      // ⚠️ 只写草稿，**不发送**。接成 submitPrompt 就把「取回指令」偷换成「重发」——
      // 而重发不是重试（出错的那一轮可能已经写过文件、调过工具），
      // 那正是 #3498 拒绝交付的那个会骗人的按钮。见 ChatCommands.onRestorePrompt。
      onRestorePrompt: quotes.restorePrompt,
      // A failed compaction's 「重试」: the same `/compact` the person typed, through the composer's one send.
      onRetryCompaction: () => continueSessionTurn(store, '/compact'),
      // 报错那一轮的「报告问题」:问题反馈带上这个会话和这一轮,附件按这一轮的时间去截。
      onReportTurn: feedback ? ({ turnId, startedAt, endedAt, summary }) => openShellFeedback({ sessionId: store?.sessionId, turn: { id: turnId, startedAt, endedAt }, summary }) : undefined,
      // 计划审批卡上的选项（#7139）：与输入框上那条审批同一个答法。
      onResolvePermission: ({ requestId, optionId }) => store?.resolvePermission(requestId, optionId),
      // #1878 「这个模型不支持 Auto」那一行的「更换权限」:打开输入框的权限档菜单。
      onChangePermission: () => setPermissionMenuRequest((value) => value + 1),
      // #7103 咕咕拒了这一轮的票:「回合失败」那一行按原因表说那一句、给那个按钮(与起会话失败同一张表)。
      // 这一行没有「重来」:要再发就是「取回指令」那一颗。
      describeRefusal: (guguReason, guguDetail) => {
        const reason = guguReasonOf(guguReason);
        const [action] = reasonActions(reason, {
          switchModel: () => setModelMenuRequest((value) => value + 1),
          joinMembership: openMembershipPage,
          openModelSettings: () => openShellSettings('model', undefined, machine),
        }, translate);
        const modelName = guguReasonCopy(reason).action === 'join-membership' ? membershipLock?.modelName : null;
        return { text: guguReasonText(reason, translate, modelName, guguDetail), ...(action ? { action } : {}) };
      },
      // 文件走的是与从前那枚正文 pill **一模一样**的打开路径 —— 它已经会先问一句「这条路径有没有副本」(见
      // `openExternalFilePath`),❌ 别在这儿另写一套解析。图片由会话视图统一打开(`openTranscriptImage`)。
      onViewAttachment: (arg: {
        attachment: { id: string; name: string; kind?: 'image' | 'file' | 'annotation'; dataUrl?: string };
        itemId: string;
        source: 'user-message' | 'tool-output';
        thumb?: HTMLElement;
      }) => {
        const path = pathAttachmentTarget(arg.attachment.id);
        if (arg.attachment.kind !== 'file' || !path || !store) return;
        // ⚠️ 走 `onOpenExternal`,❌ 不是 `onOpenFile`:后者先要一个**工作区**
        // (`workspaceRegistry.get` 空就静默 return),而「未选择项目」建出来的任务根本没有
        // ——`path:` 附件不是工作区文件,它自己就带着一条绝对路径。
        makeFileLinkHandlers(store.projectId, store.sessionId, { beside: true }).onOpenExternal(path);
      },
      resolveAttachment: (attachment) =>
        store ? resolveAttachmentDataUrl(store, attachment.id) : Promise.resolve(null),
      heldAttachment: (attachment) => heldDeliveredAttachment(attachment.id),
      onViewMermaid: (arg) => {
        if (!store) return;
        mermaidViewerRender.current?.abort();
        const render = new AbortController();
        mermaidViewerRender.current = render;
        const caches = store.chatContext.sharedCaches;
        const cached = caches.peekMermaid(arg.chart);
        if (cached !== null) {
          openDiagramViewer(cached, arg.thumb);
          return;
        }
        // A source pele rejects (null) opens nothing: the block itself already says it could not be drawn.
        void caches.renderMermaid(arg.chart, render.signal).then((svg) => {
          if (svg !== null && !render.signal.aborted) openDiagramViewer(svg, arg.thumb);
        });
      },
      onOpenFile: (arg) => {
        if (!store) return;
        if (arg.source === 'diff') {
          void openFileBesideConversation(store.projectId, store.sessionId, arg.path);
          return;
        }
        makeFileLinkHandlers(store.projectId, store.sessionId, { beside: true }).onOpenFile(arg.path, arg.at);
      },
      onOpenFileChange: (change) => {
        if (!store) return;
        const { projectId, sessionId } = store;
        const layout = getSessionView(projectId, sessionId)?.paneLayout;
        if (!layout) return;
        layout.open('recorded-diff', { ...change, sessionId }, {
          from: sessionConversationTabId(layout, sessionId),
          intent: 'beside',
        });
      },
      readToolImage: async (itemId: string, index: number) => {
        if (!store) return null;
        const result = await rpc.sessionTimeline.sessionToolImageRead({ conversationId: store.sessionId, itemId, index });
        if (!result.ok) throw new Error(result.error.message);
        return result.value;
      },
      onOpenOutput: ({ output }) => {
        if (!store) return;
        reopenSessionOutput(store.projectId, store.sessionId, output);
      },
      // The card exists because this session opened the file: its machine reads it under that same record, as the phone does.
      readOutputImage: async (output) => {
        if (!store || output.kind !== 'file') return null;
        return readOpenedImageThumbnail(readSessionFile, store.sessionId, output.path);
      },
      onClickMention: (arg: Parameters<NonNullable<ChatCommands['onClickMention']>>[0]) => {
        if (!store) return;
        if (arg.kind === 'file') {
          makeFileLinkHandlers(store.projectId, store.sessionId, { beside: true }).onOpenFile(arg.id);
          return;
        }
        if (arg.kind === 'issue') {
          const target = parseIssueMentionToken(arg.id);
          if (!target) return;
          void rpc.issues
            .getIssueContext(target.provider, {
              identifier: target.identifier,
              projectId: store.projectId,
            })
            .then((result) => {
              if (result.success && result.data.url) {
                void rpc.app.openExternal(result.data.url);
              }
            });
        }
      },
      // 列表末尾那一行后台任务上的两颗键(原来在右上角「摘要」卡里)。停 = 真停;× = 只收起,它照旧在跑。
      onConditionAction: ({ index, anchor }) => conditionRuns.current[index]?.(anchor),
      onStopBackgroundTask: ({ stopId }) => store?.stopSubagent(stopId),
      onDismissBackgroundTask: ({ entryId }) => {
        if (store) dismissSubagent(store.sessionId, entryId);
      },
      });
    },
    [store, feedback, translate, quotes.onMessageTextMount, quotes.restorePrompt, sourceMessage.reveal, sourceMessage.flashMessageId, conversationAgentName, conversationAgentUserId, historyActionsEnabled, messageEdit, messageEditPending, translate, membershipLock?.modelName, outputMenu.commands, openWebLink, machine, machineLinkLabel]
  );

  // A freshly-created task can publish its tab before the resource manager has finished attaching
  // the conversation store. Keep the task surface mounted (its own background) during that hand-off,
  // ❌ a bare null and ❌ a separate "loading" picture: the transcript and composer draw as soon as the store is there.
  if (!store) {
    return (
      <div
        className="relative h-full w-full bg-[var(--chat-bg)]"
        data-session-chat-surface={tabKind === 'side-chat' ? 'side-chat' : 'source'}
      />
    );
  }

  const showHero = showComposer && showWelcome;

  return (
    <div
      ref={rootRef}
      data-session-chat-surface={tabKind === 'side-chat' ? 'side-chat' : 'source'}
      data-session-chat-session-id={store.sessionId}
      data-side-chat-runtime-view-id={
        tabKind === 'side-chat' ? store.runtimeView?.id : undefined
      }
      data-session-chat-show-composer={showComposer ? 'true' : 'false'}
      data-session-chat-composer-slot={composerSlot ? 'present' : 'absent'}
      // Focusable (outside the Tab order) so ⌘F pressed after clicking the transcript lands in this panel.
      tabIndex={-1}
      className={`relative h-full overflow-hidden bg-[var(--chat-bg)] outline-none ${nativeChatAppearance}`}
    >
      <div className="flex h-full min-h-0 flex-col">
        <div className="relative min-h-0 flex-1">
          <ChatTranscript
            context={store.chatContext}
            state={store.chatState}
            composer="slot"
            onHistorySyncCommit={onHistorySyncCommit}
            historySyncLabel={syncing ? translate('session.syncingHistory') : undefined}
            composerPlacement={placement}
            stickToBottom
            onReady={handleReady}
            onDisposed={handleTranscriptGone}
            commands={transcriptCommands}
            shown={visibility.shown}
            onVisibleItems={reading.onVisibleItems}
            onAtBottomChange={reading.onAtBottomChange}
            onReachStart={handleReachStart}
            layout={{ ...chatLayout, agentConversation: true }}
            style={{ position: 'absolute', inset: 0 }}
          />
        </div>
      </div>
      {/* Same z-index as the composer layer: placed after the transcript so it paints above it. */}
      <FindBar {...findBar} />
      {outputMenu.menu}
      {connections.panel}

      {/* #4900 那条贴顶横幅已退役 —— owner 2026-09-19:「不应该有任何需要横幅性质的 ui 表达,
          有问题就像消息一样贴消息列表才对吧」。它的两颗动作(「去登录」与「我登好了」)
          原样搬进了消息列表末尾那一行,见下面把 loadError 翻成 condition 的那段。 */}

      {showHero &&
        heroSlot &&
        createPortal(
          <ThreadWelcome
            {...hero}
            suggestions={welcomeSuggestions}
            onSelectSuggestion={handleSelectSuggestion}
            suggestionsLabel={translate('chat.suggestions')}
          />,
          heroSlot
        )}

      {showComposer && composerSlot && (
        <ComposerForStore
          onRevealQuote={sourceMessage.reveal}
          key={store.sessionId}
          store={store}
          editorApiRef={editorApiRef}
          composerSlot={composerSlot}
          onViewAttachment={handleAttachmentView}
          onScrollToBottom={() => viewRef.current?.scrollToBottom({ behavior: 'smooth' })}
          modelMenuRequest={modelMenuRequest}
          onModelMenuRequest={() => setModelMenuRequest((value) => value + 1)}
          permissionMenuRequest={permissionMenuRequest}
          onMembershipLockChange={setMembershipLock}
        />
      )}

      <AttachmentViewerDialog
        open={!!viewer}
        onOpenChange={(open) => {
          if (!open) setViewer(null);
        }}
        src={viewer?.src}
        text={viewer?.text}
        truncated={viewer?.truncated}
        name={viewer?.alt}
      />
    </div>
  );
});
