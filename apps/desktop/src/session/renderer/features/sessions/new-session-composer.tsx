import { deepActiveElement } from '@renderer/features/sidebar/session-navigation-focus';
import { focusSessionComposer } from '@renderer/features/sidebar/session-keyboard-nav';
import { getRegisteredSessionData } from './stores/session-selectors';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { readProductTourTask, setProductTourCreation, type ProductTourTask } from '@/lib/productTourTask';
import { useInstallingAgents } from '@renderer/lib/stores/use-agent-installation-statuses';
import { useAgents } from '@renderer/lib/stores/use-agents';
import { composerOwnTierAgentName } from './session-config/use-composer-model-options';
import { useReplica, valueOf } from '@/lib/replica';
import { agentInstallationStatus } from '@renderer/lib/stores/agent-replicas';
import { isAgentSelectable } from '@renderer/lib/components/agent-availability-groups';
import type { AgentInstallationStatus } from '@shared/core/agents/agent-payload';
import { PREFERRED_SESSION_PROVIDERS } from '@shared/core/sessions/new-session-defaults';
import type { AgentProviderId } from '@gugu/session-plugins/agents';
import { observe } from 'mobx';
import { observer } from 'mobx-react-lite';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { asMounted, getGitRepositoryStore, getProjectStore } from '@renderer/features/projects/stores/project-selectors';
import { useCreateSessionCallback, type CreatedSession, type ExpertCreation } from '@renderer/features/sessions/create-session-modal/use-create-session-callback';
import { useCreateSessionState } from '@renderer/features/sessions/create-session-modal/use-create-session-state';
import { useSessionSettings, type NewSessionSettings } from '@renderer/features/sessions/hooks/useSessionSettings';
import { Unknown } from '@/components/ui/Unknown';
import { ReadFailedLine } from '@renderer/lib/ui/read-failed-line';
import { messageForUser } from '@/lib/userFacingError';
import { SessionField } from '@renderer/features/sessions/session-config/session-field';
import type { ComposerVerbLook, InitialSessionState } from '@renderer/features/sessions/session-config/initial-session-section';
import { useInitialSessionState } from '@renderer/features/sessions/session-config/initial-session-section';
import { SessionStateProvider } from '@renderer/features/sessions/session-config/session-state-context';
import { useNavigate } from '@renderer/lib/layout/navigation-provider';
import { useWakeCloudOnInput } from '@renderer/features/remote-hosts/use-wake-cloud-once';
import { sessionComposerFrameClassName } from './session-composer-styles';
import { creationFailureCopy } from './session-input-failure-copy';
import { CreateDeliveryError } from './create-session-modal/create-delivery-error';
import { composerDrafts, type ComposerDraft } from './composer-drafts';
import { useSessionMessages } from '@renderer/localization/use-session-messages';

// 新建页与群页、会话页共用底部 composer。Project context is optional in the UI.
// The current session-page task model still requires a
// projectId internally, so an unscoped task runs in an isolated app-owned git directory; choosing a
// project replaces that internal context with the selected repository. Projectless sends stay in
// the global Tasks section; selected-project sends stay under that project.

/** The first actual edit (even followed by Undo) makes the words the user's. */
function seedTourPrefill(draft: ComposerDraft, task: ProductTourTask): void {
  draft.setPrompt(task.prompt);
  const release = () => {
    stop();
    if (task.clearPrefill === clear) delete task.clearPrefill;
  };
  const clear = () => { release(); draft.setPrompt(''); };
  const stop = observe(draft, 'prompt', release);
  task.clearPrefill = clear;
}

// Exported so the group page and the chat's task dispatch reuse this exact createSession input and submission path;
// the context tray controls are shared too (composer-context-tray.tsx). 新建页在这份共享 composer 上加标题。
export const NewSessionComposer = observer(function NewSessionComposer(props: Omit<NewSessionComposerProps, 'sessionSettings'>) {
  const { settings, reload } = useSessionSettings();
  // Replaying into an already-open box must not unmount it while the local installation reading arrives.
  const openedForTour = useRef(props.tourTask);
  const localAgents = useReplica(agentInstallationStatus, props.tourTask ? [null] : null);
  // The composer seeds its state once: its place is held until these are read (❌ factory defaults a late value cannot change).
  if (settings.state === 'error') return <div className={sessionComposerFrameClassName}><ReadFailedLine message={messageForUser(settings.error)} onRetry={reload} /></div>;
  const awaitingInstall = props.tourTask && openedForTour.current === props.tourTask && localAgents.state === 'unknown';
  if (settings.state === 'unknown' || awaitingInstall) return <div className={sessionComposerFrameClassName}><Unknown className="h-[7.5rem] w-full" /></div>;
  return <NewSessionComposerReady {...props} preferredProvider={props.preferredProvider ?? (props.tourTask && localAgents.state === 'value' ? tourPreferredProvider(localAgents.value) : undefined)}
    tourHasNoUsableProvider={localAgents.state === 'value' && !localAgents.value.some(({ reading }) => isAgentSelectable(reading))} sessionSettings={settings.value} />;
});

type NewSessionComposerProps = Parameters<typeof NewSessionComposerReady>[0];

const NewSessionComposerReady = observer(function NewSessionComposerReady({
  sessionSettings,
  projectId,
  blockReason,
  blocked = false,
  isContextPending,
  birthChatId,
  agentCardChatId,
  birthFolder,
  onSessionCreated,
  machine = null,
  draftKey,
  placeholder,
  verb,
  workspaceId,
  preferredProvider,
  tourTask,
  tourHasNoUsableProvider,
  sendWithoutProject,
  expert,
  askFolder,
  composerRef,
}: {
  /** The folder menu returns focus to this composer, not another box on the same page. */
  composerRef?: RefObject<HTMLDivElement | null>;
  projectId: string | undefined;
  // gugu #2525: 非空 = 当前创建上下文不可提交（所选设备离线 / 非本机 / 默认值读写失败）。
  // 挡住发送 + 原样显示原因，❌ 不静默换一台设备把任务建到别处去。
  blockReason?: string | null;
  /**
   * 所选机器此刻用不了(离线 / 休眠 / 正在连…):挡住发送、草稿留着。原因由统一提示条里那台机器的一条说
   * (remote-hosts/machine-notice.ts),❌ 在这里再画一行 —— 它一变输入框就跟着动。
   */
  blocked?: boolean;
  // 默认值读取期间只挡住提交，不渲染独立状态行；真实阻塞仍由 blockReason fail loud。
  isContextPending?: boolean;
  /** 建出来的 agent 一出生就进这个群(对话里派任务、选了「进群」)。 */
  birthChatId?: string;
  /** gugu-dev#181 派任务:首句落成这个对话里的一张 Agent 卡,人留在原处;没有 = 建完打开它(见 useCreateSessionCallback)。 */
  agentCardChatId?: string;
  /** Explicitly selected folder to mount after admission. */
  birthFolder?: import('@shared/core/sessions/create-session').BirthGroup['folder'];
  onSessionCreated?: (result: CreatedSession) => void;
  /**
   * #6264 所选机器是另一台(一套工作台:项目就是那台机器上的项目,建会话走同一条路);
   * 那台机器上还没装所选的家时,发送先在那台机器上装好(behavior gugu-server 第 6 条)。null = 本机。
   */
  machine?: { deviceId: string; label: string } | null;
  /**
   * 草稿暂存在 composerDrafts 的哪一格:挂上时读、每次改都写回、发送成功即清。
   * 缺省 = 不暂存,草稿只活在这棵组件里。
   */
  draftKey?: string;
  /** 缺省 = 通用的「发消息」提示;项目页换成它自己那句;给成函数 = 随所选 agent 变。 */
  placeholder?: string | ((agentName: string) => string);
  /** 这一框是「新任务 / 定时任务」:框换色、标签进框(gugu-dev#181)。 */
  verb?: ComposerVerbLook;
  /**
   * #7341 这个项目里从哪个文件夹开工(群页的文件夹卡 / 托盘上选的那一个)。
   * 缺省 = 项目根目录。只能是这个项目的文件夹 —— 不是的,主进程建会话时拒掉(fail loud)。
   */
  workspaceId?: string | null;
  preferredProvider?: AgentProviderId;
  /** One real group-tour composer, never a saved preference. */
  tourTask?: ProductTourTask;
  tourHasNoUsableProvider?: boolean;
  /**
   * #2569 这一框发的时候还没有项目(专家团队交接):按发送交给它 —— 它先把项目建出来,再把这一句交给那个项目的新任务框,
   * 任务在那边按同一条路建。能按 = 有内容、选中了智能体;`blocked` / `blockReason` 照旧挡。
   */
  sendWithoutProject?: (input: InitialSessionState) => void;
  /** The expert the new agent carries, or the team it leads (AgentCreationBlock's expert chip). */
  expert?: ExpertCreation | null;
  /**
   * No folder chosen yet (every Agent is born with one): send stays pressable, and pressing it asks for the folder here;
   * true = one was chosen, and the turn goes as soon as this box can send. A cancel sends nothing and says nothing.
   */
  askFolder?: () => Promise<boolean>;
  sessionSettings: NewSessionSettings;
}) {
  const { translate } = useSessionMessages();
  const { navigate } = useNavigate();
  const repositoryWorkspaceId = (projectId ? asMounted(getProjectStore(projectId)) : undefined)?.data.repositoryWorkspaceId ?? null;
  // Repository store warms lazily; touching it keeps parity with the group page / modal.
  if (projectId) void getGitRepositoryStore(projectId);

  const state = useCreateSessionState(
    projectId,
    workspaceId ?? repositoryWorkspaceId,
    undefined,
    // 这个页面只有一个输入框、没有任务名输入 → 名字必须自己生成,不能受 autoGenerateName 设置摆布。
    // runInProjectDir: 会话直接跑在项目目录,不额外开 worktree(owner 定调:session 就是 task)。
    { requireGeneratedName: true, runInProjectDir: true }
  );
  const { autoApproveByDefault, includeIssueContextByDefault } = sessionSettings;
  const draft = useMemo(() => draftKey ? composerDrafts.forKey(draftKey) : undefined, [draftKey]);
  // Only the group whose create button still has focus should receive the first composition.
  useLayoutEffect(() => {
    if (!agentCardChatId || !composerRef?.current || readProductTourTask(agentCardChatId)) return;
    if (deepActiveElement()?.matches(`[data-inner-head="${CSS.escape(agentCardChatId)}"] [data-inner-head-create]`)) {
      focusSessionComposer(composerRef.current);
    }
  }, [agentCardChatId, composerRef]);
  const seededTourTask = useRef<ProductTourTask | undefined>(undefined);
  // Seed before paint; repeated renders, edits, and an intentionally cleared field never refill it.
  useLayoutEffect(() => {
    if (seededTourTask.current === tourTask) return;
    seededTourTask.current = tourTask;
    if (tourTask && draft && !draft.prompt.trim() && !draft.creating && !draft.pendingMessage) seedTourPrefill(draft, tourTask);
  }, [tourTask, draft]);
  const initialSession = useInitialSessionState(
    projectId,
    undefined,
    autoApproveByDefault,
    {
      // Selecting or clearing an optional project must not erase text the user has already written.
      resetPromptOnProjectChange: false,
      rememberConfiguration: !tourTask,
      ...(preferredProvider ? { preferredProvider } : {}),
      // 专家团队交接的第一句也是要派进群的任务:照派进群的规矩判。
      dispatchesToChat: Boolean(agentCardChatId || sendWithoutProject),
      draft,
      remoteInstall: { machine, showNote: !blocked && !blockReason && !sendWithoutProject },
    }
  );
  // #7199 目标是一台睡着的云电脑:开始输入才叫醒它(光打开新建框 ❌ 叫醒)。
  useWakeCloudOnInput(machine?.deviceId ?? null, `${initialSession.attachments.length}:${initialSession.prompt}`);

  const { remoteInstall } = initialSession;
  const retryCreation = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => () => { retryCreation.current = undefined; }, [tourTask]);
  const waiting = tourTask?.waitingForHost;
  const attempt = waiting?.attempt;
  const confirmed = attempt && getRegisteredSessionData(attempt.projectId, attempt.sessionId);
  const publishRetry = useCallback((retry: () => void) => {
    if (!tourTask || readProductTourTask(tourTask.chatId) !== tourTask) return;
    retryCreation.current = retry;
    if (tourTask.waitingForHost) tourTask.waitingForHost.retry = retry;
  }, [tourTask]);
  const { handleCreateSession, canCreate, deliveryError } = useCreateSessionCallback({
    selectedProjectId: projectId,
    state,
    initialSession,
    navigate,
    onClose: () => {},
    onCreated: (result) => {
      onSessionCreated?.(result);
    },
    birthChatId,
    birthFolder,
    agentCardChatId,
    beforeCreate: remoteInstall.beforeCreate,
    onConfirmedCreationFailure: tourTask ? publishRetry : undefined,
    onHostLost: tourTask && machine ? (attempt, confirm) => {
      if (readProductTourTask(tourTask.chatId) === tourTask) tourTask.waitingForHost = { id: machine.deviceId, label: machine.label, attempt, confirm };
    } : undefined,
    expert,
  });
  useEffect(() => {
    if (!confirmed || !attempt || !tourTask || readProductTourTask(tourTask.chatId) !== tourTask || tourTask.waitingForHost !== waiting) return;
    delete tourTask.waitingForHost;
    waiting.confirm?.();
    onSessionCreated?.(attempt);
  }, [confirmed, attempt, tourTask, waiting, onSessionCreated]);
  // 「这一轮带了内容」把附件一并算上:只有附件、没有文字也是一条真首轮(#4325)。
  const hasTurnContent =
    initialSession.prompt.trim().length > 0 || initialSession.attachments.length > 0;
  const unblocked =
    !waiting && !blocked &&
    !blockReason &&
    !isContextPending &&
    // @@@model-before-send - until the chosen agent's models are read, `platformModel` is null, and a send would
    // ask for the agent's own model, which nobody chose (a Claude agent then starts on its own sign-in).
    initialSession.modelKnown &&
    !initialSession.providerError &&
    !initialSession.engineOutdated &&
    hasTurnContent &&
    !initialSession.issueContextEditorOpen;
  const canSend = (sendWithoutProject ? Boolean(initialSession.provider) : canCreate) && unblocked && !askFolder;
  // With no folder there is no project to create in yet (canCreate needs one): words and an agent are enough to ask.
  const canAsk = Boolean(askFolder) && Boolean(initialSession.provider) && unblocked;
  // A send that asked for the folder goes once the folder is in: the press already happened.
  const [sendWhenFolderChosen, setSendWhenFolderChosen] = useState(false);
  useEffect(() => {
    if (!sendWhenFolderChosen || !canSend) return;
    setSendWhenFolderChosen(false);
    if (sendWithoutProject) sendWithoutProject(initialSession); else handleCreateSession();
  }, [sendWhenFolderChosen, canSend, handleCreateSession, sendWithoutProject, initialSession]);
  // #2569 交过来的那一句(专家团队交接的第一句)人已经按过发送了:这一框一能发就替他发一次。只一次 —— 没成就和任何首句一样,
  // 原因写在框下、话留在框里,等他再按。还没有项目的框(交接发起框)❌ 替他发:交出去之后它可能还挂着一拍,
  // 这一格已经挪给项目的框了,在这里发只会没项目可建、把「一能发就发」用掉。
  const handoff = draft?.handoff;
  // A first-screen card's words (`words`) that cannot be sent as things stand stop waiting, so the card stops turning
  // and can be pressed again: the words stay in the box, under what says why.
  const cannotSend = blocked || Boolean(blockReason) || (initialSession.modelKnown
    && (!initialSession.provider || Boolean(initialSession.providerError) || initialSession.engineOutdated));
  useEffect(() => {
    if (cannotSend && handoff?.words !== undefined && handoff.sendWhenReady) draft?.holdCardSend();
  }, [cannotSend, draft, handoff]);
  useEffect(() => {
    if (sendWithoutProject || !draft || !handoff?.sendWhenReady || !canSend) return;
    draft.setHandoff({ ...handoff, sendWhenReady: false });
    handleCreateSession();
  }, [sendWithoutProject, draft, handoff, canSend, handleCreateSession]);
  // The folder comes first: a send without one (a team's hand-over included) asks for it, then goes.
  const submit = askFolder ? () => { if (canAsk) void askFolder().then(setSendWhenFolderChosen); }
    : sendWithoutProject ? () => { if (canSend) sendWithoutProject(initialSession); }
    : handleCreateSession;

  // 外层 wrapper 不画描边/圆角/底色(见 session-composer-styles.ts 的 sessionComposerFrameClassName):
  //    卡的形状归 session-ui 的 composerShell 一处管,这里再画一层就会在四角露出第二条线。
  return (
    <div ref={composerRef} className={sessionComposerFrameClassName}>
      <SessionStateProvider
        workspaceConfig={state.workspaceConfig}
        initialSession={initialSession}
        projectId={projectId}
        hasPR={false}
        includeIssueContextByDefault={includeIssueContextByDefault}
      >
          <SessionField
            placeholder={placeholder ?? translate('composer.messagePlaceholder')}
            verb={verb}
            // Permission profiles are capability-backed and apply to both task and message-page
            // creation. The surface only changes where the created session lands; it must not
            // hide the user's pre-dispatch permission choice.
            showAutoApproveToggle
            onSubmit={submit}
            canSubmit={canSend || canAsk}
          />
      </SessionStateProvider>
      {/* gugu #2525: 颜色走 --em-* arbitrary value,不用 text-foreground-destructive 这类 color key ——
          session-composer-styles.ts 里实测记过:嵌进 gugu 的会话页子树里 --color-* 家族解析为空,
          Tailwind v4 对未定义 color key 直接不出规则 → 报错文案会**无声**变成普通正文色。
          这是一条 fail-loud 提示,它的可见性本身就是功能的一部分,不能赌。 */}
      {blockReason ? (
        <p
          role="alert"
          className="border-t border-border px-4 py-2 text-xs text-[var(--em-foreground-destructive)]"
        >
          {blockReason}
        </p>
      ) : null}
      {blocked || blockReason ? null : remoteInstall.note}
      {tourTask && <TourCreationStatus task={tourTask} hasNoUsableProvider={tourHasNoUsableProvider === true}
        sending={draft?.creating === true} failed={!!deliveryError} noticeTitle={deliveryError && !blocked ? creationFailureCopy(deliveryError, translate) : undefined}
        provider={initialSession.provider} device={machine?.label} retry={retryCreation}
        waiting={waiting} reconnected={!!waiting && remoteHostsStore.connectionState(waiting.id) === 'connected'} />}
      <CreateDeliveryError failure={deliveryError} noticeKey={`session-create:${draftKey ?? projectId ?? 'new'}`} />
    </div>
  );
});

function TourCreationStatus({ task, hasNoUsableProvider, sending, failed, noticeTitle, provider, device, retry, waiting, reconnected }: {
  waiting?: ProductTourTask['waitingForHost']; reconnected: boolean;
  task: ProductTourTask; hasNoUsableProvider: boolean; sending: boolean; failed: boolean; noticeTitle?: string; provider?: string | null; device?: string; retry: RefObject<(() => void) | undefined>;
}) {
  const installs = useInstallingAgents();
  const agents = useAgents();
  const pending = sending && device ? provider && installs.has(provider) ? provider : undefined
    : hasNoUsableProvider ? PREFERRED_SESSION_PROVIDERS.find((id) => installs.has(id)) ?? installs.values().next().value : undefined;
  const installing = pending ? composerOwnTierAgentName(valueOf(agents) ?? null, pending) : undefined;
  useLayoutEffect(() => {
    if (!failed) retry.current = undefined;
    const action = waiting ? reconnected && !sending && waiting.attempt === false ? waiting.retry : undefined : failed ? retry.current : undefined;
    const again = action ? () => {
      if (readProductTourTask(task.chatId) !== task || (waiting ? task.waitingForHost !== waiting : retry.current !== action)) return;
      if (waiting) delete task.waitingForHost;
      retry.current = undefined;
      action();
    } : undefined;
    setProductTourCreation(task, waiting ? { device: waiting.label, waiting: waiting.attempt ? 'confirm' : 'retry', retry: again } : sending ? { sending: true, installing, device } : failed ? { failed: true, noticeTitle, retry: again } : installing ? { installing } : undefined);
  }, [task, installing, sending, failed, noticeTitle, device, retry, waiting, reconnected]);
  return null;
}

/** Only this computer's usable engines can seed the guide, Codex before Claude. */
function tourPreferredProvider(statuses: readonly Pick<AgentInstallationStatus, 'id' | 'reading'>[]): AgentProviderId | undefined {
  return PREFERRED_SESSION_PROVIDERS.find((id) => statuses.some((agent) => agent.id === id && isAgentSelectable(agent.reading)));
}
