import { rawSessionFailure } from '../stores/raw-session-failure';
import { isCodexStartupFailure } from '../session-input-failure-copy';
import { sessionpageLegOfView } from '@shared/core/sessions/sessions';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { messageForUser } from '@/lib/userFacingError';
import { useCallback, useRef, useState } from 'react';
import { getSessionPageStore, asProvisioned, getSessionManagerStore, sessionViewKind } from '@renderer/features/sessions/stores/session-selectors';
import {
  SessionCreationFailedError,
  type SessionFailure,
} from '@renderer/features/sessions/stores/session-failure';
import type { InitialSessionState } from '@renderer/features/sessions/session-config/initial-session-section';
import { rpc, rpcOn } from '@renderer/lib/ipc';
import { getRendererSession } from '@/lib/sessionPublication';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { sessionPlatformSelection } from '@renderer/features/sessions/session-config/platform-model-catalog';
import type { NavigateFnTyped } from '@renderer/lib/layout/navigation-provider';
import { log } from '@renderer/utils/logger';
import { shellPort } from '@renderer/lib/shell-port';
import { toast } from '@renderer/lib/hooks/use-toast';
import { buildInitialSession } from './build-create-session-params';
import { firstTurnTransportOf } from './first-turn-transport';
import type { TurnFileRef } from '@gugu/session-core/session-record/contract';
import { turnAttachmentText } from '@gugu/core/shared/attachmentFolderLine';
import { assertSessionAttachmentProtocol, sessionAttachmentUsesSsh, sessionAttachmentWorkspacePath } from '@/lib/sessionAttachmentTarget';
import { readCachedDevices } from '@/store/devicesCache';
import type { CreateSessionState } from './use-create-session-state';
import { composerDrafts, type PendingCreationMessage, type SubmittedComposerDraft } from '../composer-drafts';
import { createComposerFileUploads } from '../acp/use-composer-file-uploads';

interface CreatedSession {
  projectId: string;
  sessionId: string;
}

type PendingMessage = PendingCreationMessage;
type Submission = {
  draft: SubmittedComposerDraft;
  input: InitialSessionState;
  uploads: ReturnType<typeof createComposerFileUploads>;
  created: boolean;
};

interface UseCreateSessionCallbackParams {
  selectedProjectId: string | undefined;
  state: CreateSessionState;
  initialSession: InitialSessionState;
  navigate: NavigateFnTyped;
  onClose: () => void;
  onCreated?: (result: CreatedSession) => void;
  /** 建出来的 agent 一出生就进这个群(CreateSessionParams.birthChatId)。 */
  birthChatId?: string;
  /**
   * gugu-dev#181 派任务:这一轮由哪个对话的输入框派出。首句由宿主落成那里的一张 Agent 卡(agent-card-first-turn.ts),
   * 结果回那里。ACP 首句的附件引用由 Life 准备;PTY 卡片只放文件夹引用,不带本机路径。
   * The sender stays where it is only because the card lands there (the session is started here); without a chat there is
   * no card, so the new task opens like any other (❌ created where nobody sees it).
   */
  agentCardChatId?: string;
  /** #6264 建任务之前先做的一步(别的机器上还没装所选的家:先在那台机器上装好)。失败 = 不建,原因说出来。 */
  beforeCreate?: () => Promise<void>;
}

function retainNewerInput(submitted: string, current: string): string {
  if (current === submitted) return '';
  if (current.startsWith(submitted)) return current.slice(submitted.length).replace(/^\n/, '');
  return current;
}

type SessionCreationActions = Pick<UseCreateSessionCallbackParams, 'state' | 'birthChatId' | 'agentCardChatId' | 'beforeCreate' | 'navigate' | 'onClose' | 'onCreated'> & {
  draft: SessionDraft;
  pendingMessage: () => PendingMessage | null;
  setPendingMessage: (message: PendingMessage | null) => void;
  setIsCreating: (creating: boolean) => void;
  setDeliveryError: ResolveCreationFailure;
  finishSubmission: FinishSubmission;
};

type SessionDraft = InitialSessionState['draft'];
type ResolveCreationFailure = (failure: SessionFailure | null) => void;
type FinishSubmission = (submission: Submission | undefined, failed?: boolean) => void;
type SessionManager = NonNullable<ReturnType<typeof getSessionManagerStore>>;
type BaseSession = NonNullable<ReturnType<typeof buildInitialSession>>;
type DeviceId = ReturnType<typeof machineRegistry.machineOf>;
type FirstTurnTransport = ReturnType<typeof firstTurnTransportOf>;

function eligibleForNewSession(
  selectedProjectId: string | undefined, hasTurnContent: boolean, state: CreateSessionState, input: InitialSessionState,
): boolean {
  return !!selectedProjectId
    && hasTurnContent
    && state.isValid
    // 「还没选智能体」不是错误。未选 agent 时也必须挡住建任务。
    && !!input.provider
    && !input.providerError
    && !!getSessionManagerStore(selectedProjectId);
}

async function sendOrdinaryMessage(message: PendingMessage): Promise<void> {
  const result = await rpc.sessions.sendMessage({
    projectId: message.projectId,
    sessionId: message.sessionId,
    clientMessageId: message.clientMessageId,
    text: message.text,
    ...(message.files?.length ? { delivery: { queue: true as const, files: message.files } } : {}),
  });
  if (result.status === 'outcome-unknown') {
    throw new Error(`Message ${message.clientMessageId} has an outcome-unknown dispatch`);
  }
}

function finishDraftSubmission(draft: SessionDraft, submission: Submission | undefined, failed: boolean): void {
  if (!submission || !draft) return;
  const restore = failed && composerDrafts.has(draft);
  if (restore) draft.restore(submission.draft, !submission.created);
  if (!restore || submission.created) for (const { chip } of submission.draft.pending) {
    if (chip.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(chip.previewUrl);
  }
  submission.uploads.clear();
}

function allowsAttachmentProtocol(
  pendingAttachmentCount: number, pendingMessage: () => PendingMessage | null,
  selectedProjectId: string | undefined, setDeliveryError: ResolveCreationFailure,
): boolean {
  if (pendingAttachmentCount > 0 && !pendingMessage()) {
    const deviceId = selectedProjectId ? machineRegistry.machineOf(selectedProjectId) : null;
    if (deviceId) {
      try { assertSessionAttachmentProtocol(readCachedDevices().find(device => device.device_id === deviceId)?.capabilities?.remote_protocol); }
      catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        log.warn('Attachment protocol check failed', { machineId: deviceId, error: detail });
        setDeliveryError({ kind: 'attachment-host-update-required', detail });
        return false;
      }
    }
  }
  return true;
}

function takeDraftSubmission(draft: SessionDraft, initialSession: InitialSessionState): Submission | undefined {
  if (draft && initialSession.takeDraft) {
    const taken = initialSession.takeDraft();
    let target!: Parameters<InitialSessionState['placeAttachments']>[0];
    const uploads = createComposerFileUploads(() => ({
      to: () => target(),
      setAttachments: () => {},
      translate: translateSessionMessage,
    }));
    const input: InitialSessionState = {
      ...initialSession,
      prompt: taken.prompt,
      attachments: taken.pending.map(({ chip }) => chip),
      prepareAttachments: () => uploads.prepare(taken.pending.map(({ chip, file }) => ({ id: chip.id, file }))),
      placeAttachments: async (to) => {
        target = to;
        for (const { chip, file } of taken.pending) void uploads.add(chip, file);
        return await uploads.waitForUploads() ? uploads.files(taken.pending.map(({ chip }) => chip.id)) : null;
      },
      pendingAttachmentFiles: () => [],
      dropAttachment: () => {},
    };
    return { draft: taken, input, uploads, created: false };
  }
}

function retryCreatedSession(
  retry: PendingMessage,
  input: InitialSessionState,
  { draft, navigate, onClose, onCreated, setPendingMessage, setIsCreating, setDeliveryError }: SessionCreationActions,
): void {
  void sendOrdinaryMessage(retry).then(
    () => {
      setPendingMessage(null);
      input.setPrompt((current) => retainNewerInput(retry.prompt, current));
      draft?.completeHandoff();
      onCreated?.({ projectId: retry.projectId, sessionId: retry.sessionId });
      navigate('session', { projectId: retry.projectId, sessionId: retry.sessionId });
      onClose();
    },
    (error) => {
      setDeliveryError(rawSessionFailure(error));
      log.error('send message to created session failed', error);
    },
  ).finally(() => {
    setIsCreating(false);
  });
}

function prepareFirstTurn(
  baseSession: BaseSession, input: InitialSessionState, named: readonly TurnFileRef[], deviceId: DeviceId,
  transport: FirstTurnTransport, agentCardChatId: string | undefined, draft: SessionDraft,
) {
  const files = named.map(ref => deviceId && sessionAttachmentUsesSsh(deviceId)
    ? { ...ref, path: undefined, workspacePath: sessionAttachmentWorkspacePath(ref.itemId, ref.name) } : ref);
  // ACP keeps the person's words: Life prepares file context only after placement. PTY retains its text-only leg.
  const text = baseSession.type === 'acp' ? input.prompt.trim() : [input.prompt.trim(),
    ...named.map(ref => turnAttachmentText(ref, deviceId || !ref.path || agentCardChatId ? null : { localPath: ref.path })),
  ].filter(Boolean).join('\n');
  // #2569 Context handed over with this draft rides beside the words where the first turn has room for host context (an
  // ACP startup queue), as mention context does. Every other first turn carries the person's words only: the context is
  // left out, ❌ appended to what the person sees as their message (#2589). The sample's files are in the project folder.
  const handedContext = draft?.handoff?.hiddenContext;
  const contextBeside = transport === 'startup' && baseSession.type === 'acp';
  if (handedContext && !contextBeside) log.warn('a handed-over first turn has no channel for its hidden context; sending the words only', { transport });
  const hiddenContext = [input.mentionContext, contextBeside ? handedContext : undefined].filter(Boolean).join('\n\n');
  const initialMessageId = transport === 'startup' && agentCardChatId && text ? crypto.randomUUID() : undefined;
  const session = transport === 'startup'
    ? startupSessionWithFirstTurn(baseSession, text, files, hiddenContext, agentCardChatId, initialMessageId)
    : baseSession;
  return { files, text, session };
}

function startupSessionWithFirstTurn(
  baseSession: BaseSession, text: string, files: TurnFileRef[], hiddenContext: string,
  agentCardChatId: string | undefined, initialMessageId: string | undefined,
): BaseSession {
  const startupOrigin = 'session-page' as const;
  return baseSession.type === 'acp'
    ? {
        ...baseSession,
        startupOrigin,
        initialMessageId,
        ...(agentCardChatId && initialMessageId ? { taskChatId: agentCardChatId } : {}),
        initialQueue: text || files.length
          ? [{
              text,
              ...(files.length ? { files } : {}),
              ...(hiddenContext ? { hiddenContext } : {}),
              origin: 'manual' as const,
            }]
          : undefined,
      }
    : {
        ...baseSession,
        startupOrigin,
        initialMessageId,
        ...(agentCardChatId && initialMessageId ? { taskChatId: agentCardChatId } : {}),
        initialPrompt: text || undefined,
      };
}

function prepareNewSession(
  { state, birthChatId, agentCardChatId, draft }: SessionCreationActions,
  selectedProjectId: string,
  sessionId: string,
  input: InitialSessionState,
  named: readonly TurnFileRef[],
  baseSession: BaseSession,
  transport: FirstTurnTransport,
  pendingAttachmentCount: number,
  submittedPrompt: string,
) {
  const deviceId = machineRegistry.machineOf(selectedProjectId);
  // #1570 The session page opens before this session's platform preselection has been read (about half a second), and
  // until then its composer shows a blank model button and no context ring. What was just picked here is that
  // preselection: put it under the new id now; once the session exists it is read again and the answer replaces it.
  // Only for a signed-in account (`key` is null without one): the entry belongs to an account, and a display aid never
  // stands in the way of creating the session.
  const selectionArgs = baseSession.type === 'acp' && input.provider
    ? [sessionId, input.provider, 'acp', deviceId] as Parameters<typeof sessionPlatformSelection.set>[0]
    : null;
  const selectionKey = selectionArgs && sessionPlatformSelection.key(...selectionArgs) ? selectionArgs : null;
  if (selectionKey) {
    sessionPlatformSelection.set(selectionKey, { agentDefault: null, sessionSelection: input.platformModel ? { modelId: input.platformModel } : null });
  }
  const { files, text, session } = prepareFirstTurn(baseSession, input, named, deviceId, transport, agentCardChatId, draft);
  const message = (text || pendingAttachmentCount > 0) && transport === 'local-session'
    ? {
        projectId: selectedProjectId,
        sessionId,
        clientMessageId: crypto.randomUUID(),
        prompt: submittedPrompt,
        text,
        ...(baseSession.type === 'acp' && files.length ? { files } : {}),
      } satisfies PendingMessage
    : null;
  const resolvedWorkspaceConfig = state.workspaceConfig.resolvedConfig;
  if (!resolvedWorkspaceConfig) {
    throw new Error(`project ${selectedProjectId} has no workspace to run this session in`);
  }
  const createInput = {
    projectId: selectedProjectId,
    sessionConfig: {
      version: '1' as const,
      name: state.sessionName.effectiveSessionName,
      linkedIssue: state.linkedType === 'issue' ? (state.linkedIssue ?? undefined) : undefined,
      initialSession: session,
    },
    workspaceConfig: resolvedWorkspaceConfig,
    // 对话里派的新任务(agentCardChatId)进群坐任务座位:不发入群提示。群里「+ → 新建 Agent」也走派任务,同样是任务座位;
    // 只给出生群、不带 agentCardChatId 的调用方现在没有,那时按普通座位进群(发入群提示)。
    ...(birthChatId ? { birthGroup: { chatId: birthChatId, asTask: Boolean(agentCardChatId) } } : {}),
  };

  // #2558 The first turn is queued at creation with its files named; while this page places them the host holds its
  // dispatch (not the turn itself), so the agent starts at once and the page draws the message from the queue.
  const placingFiles = baseSession.type === 'acp' && files.length > 0;
  return { createInput, deviceId, placingFiles, message, selectionKey };
}

type PreparedNewSession = ReturnType<typeof prepareNewSession>;

async function finishCreatedMessage(
  { selectionKey, placingFiles, deviceId, message }: PreparedNewSession,
  input: InitialSessionState,
  named: readonly TurnFileRef[],
  submission: Submission | undefined,
  selectedProjectId: string,
  sessionId: string,
  setPendingMessage: SessionCreationActions['setPendingMessage'],
): Promise<void> {
  if (submission) submission.created = true;
  if (selectionKey) void sessionPlatformSelection.refresh(...selectionKey);
  input.clearSubmittedContextChoice?.();
  // The new-session memory never stands in the way (L11 复核 58): the session is made, its first line sent and the
  // box closed even when this computer cannot save what was picked — said in the log and in a light notice. Written
  // once the session exists, not awaited: a first line that fails still leaves a started session to remember, so its
  // retry needs no second write.
  void input.rememberStartedConfiguration(sessionId).catch((error: unknown) => {
    log.error('remember the started configuration failed', { error: error instanceof Error ? error.message : String(error) });
    toast({ title: translateSessionMessage('session.newSessionMemoryNotSaved'), description: messageForUser(error), tier: 'warning' });
  });
  // The first ACP turn is already queued; its dispatch waits until DM placement (including SSH upload) has finished.
  try {
    if (named.length > 0) {
      const placed = await input.placeAttachments(async () => {
        const owner = getRendererSession()?.user.id;
        if (!owner) throw new Error('attachments: not signed in');
        return { chatId: (await shellPort().ensureAgentAddress({ projectId: selectedProjectId, sessionId })).chatId, owner, sessionId,
          deviceId: machineRegistry.machineOf(selectedProjectId), projectId: selectedProjectId,
          workspaceId: asProvisioned(getSessionPageStore(selectedProjectId, sessionId))?.workspaceId };
      });
      // ❌ 不 throw:任务已经建好,重试那条路会再建一个。没放成的那几件在日志与提示里说出来。
      if (!placed) {
        log.warn('new task attachments were not all placed in the agent folder', { sessionId });
        toast({ title: translateSessionMessage('composer.attachmentUploadFailed'), tier: 'warning' });
      }
      for (const { id } of input.pendingAttachmentFiles()) input.dropAttachment(id);
    }
  } catch (error) {
    log.warn('new task attachment placement failed', { sessionId, error: String(error) });
    toast({ title: translateSessionMessage('composer.attachmentUploadFailed'), tier: 'warning' });
  } finally {
    // Placement errors still send the caption; the host gives the agent a not-saved line for each missing file. If
    // this call is lost, the host lets the turn go when this page's window or connection goes away.
    if (placingFiles) {
      try { await rpcOn(deviceId ?? null).sessionCreate.admitFirstMessages(sessionId); }
      catch (error) { log.warn('release the first task turn failed', { sessionId, error: String(error) }); }
    }
  }
  if (message) {
    setPendingMessage(message);
    await sendOrdinaryMessage(message);
    setPendingMessage(null);
  }
}

function settleCreatedSession(
  { draft, navigate, onClose, onCreated, agentCardChatId, finishSubmission, setDeliveryError }: SessionCreationActions,
  input: InitialSessionState, submittedPrompt: string, submission: Submission | undefined,
  selectedProjectId: string, sessionId: string, openedOptimistically: boolean,
): void {
  if (!submission) input.setPrompt((current) => retainNewerInput(submittedPrompt, current));
  finishSubmission(submission);
  setDeliveryError(null);
  draft?.completeHandoff();
  onCreated?.({ projectId: selectedProjectId, sessionId });
  // @@@start-failure-exit - A task dispatched from a chat stays in the chat because its card lands there; a task
  // whose workspace could not be prepared never lands one. Staying would leave the person with no card, no task and
  // no reason, so it opens like any other new task: the session's own failure screen says why and retries.
  if (agentCardChatId && sessionViewKind(getSessionPageStore(selectedProjectId, sessionId), selectedProjectId) === 'provision-error') {
    navigate('session', { projectId: selectedProjectId, sessionId });
  } else if (agentCardChatId) {
    void rpcOn(machineRegistry.machineOf(selectedProjectId) ?? null).sessionTimeline.sessionStart({ conversationId: sessionId }).then((started) => {
      if (!started.ok) log.warn('start a session nobody opens failed', { sessionId, error: started.error });
    });
  }
  if (!openedOptimistically) onClose();
}

function handleCreationFailure(
  { navigate, finishSubmission, pendingMessage, setDeliveryError }: SessionCreationActions,
  error: unknown, submission: Submission | undefined, openedOptimistically: boolean,
): void {
  // @@@5173 已知的建任务失败带着领域语义过来 ⇒ 成句在这里发生,给用户看的是产品文案。
  // ❌ 别再把 `createSession failed: <type>` 这种开发者诊断串铺给用户 —— 那条路上文案分岔
  // (「正在被替换,稍后重试」vs「没装,去装」)会被整个抹平成同一句看不懂的话。
  //
  const failure: SessionFailure = error instanceof SessionCreationFailedError
    ? error.failure
    : rawSessionFailure(error);
  finishSubmission(submission, true);
  if (openedOptimistically && !submission?.created) navigate('new-session');
  setDeliveryError(failure);
  log.error(pendingMessage() ? 'send message to created session failed' : 'create session failed', error);
}

function launchSessionCreation(
  sessionManager: SessionManager,
  prepared: PreparedNewSession,
  selectedProjectId: string,
  sessionId: string,
  input: InitialSessionState,
  named: readonly TurnFileRef[],
  submission: Submission | undefined,
  submittedPrompt: string,
  actions: SessionCreationActions,
): void {
  const { beforeCreate, agentCardChatId, navigate, onClose, draft, setPendingMessage, setDeliveryError, pendingMessage, setIsCreating } = actions;
  const { createInput, placingFiles } = prepared;
  // #6264 别的机器上还没装所选的家:先在那台机器上装好再建(装不上就不建,原因说出来)。
  let openedOptimistically = false;
  void (beforeCreate ? beforeCreate() : Promise.resolve()).then(() => sessionManager.createSession(createInput, {
    ...(placingFiles ? { placingFiles: true } : {}),
    onOptimistic: () => {
      if (agentCardChatId) return;
      openedOptimistically = true;
      navigate('session', { projectId: selectedProjectId, sessionId });
      onClose();
    },
  })).then(() => finishCreatedMessage(prepared, input, named, submission, selectedProjectId, sessionId, setPendingMessage))
    .then(
      () => settleCreatedSession(actions, input, submittedPrompt, submission, selectedProjectId, sessionId, openedOptimistically),
      (error: unknown) => handleCreationFailure(actions, error, submission, openedOptimistically),
    ).catch((error: unknown) => {
      if (draft) log.error('finish created session failed', error);
      else {
        const failure: SessionFailure = error instanceof SessionCreationFailedError
          ? error.failure
          : rawSessionFailure(error);
        setDeliveryError(failure);
        log.error(pendingMessage() ? 'send message to created session failed' : 'create session failed', error);
      }
    }).finally(() => {
      setIsCreating(false);
    });
}

function useCreationState(initialSession: InitialSessionState, selectedProjectId: string | undefined) {
  const creatingRef = useRef(false);
  const pendingMessageRef = useRef<PendingMessage | null>(null);
  const draft = initialSession.draft;
  const [localIsCreating, setLocalIsCreating] = useState(false);
  const isCreating = draft ? draft.creating : localIsCreating;
  const creating = useCallback(() => draft ? draft.creating : creatingRef.current, [draft]);
  const setIsCreating = useCallback((value: boolean) => {
    if (draft) draft.setCreating(value);
    else { creatingRef.current = value; setLocalIsCreating(value); }
  }, [draft]);
  const pendingMessage = useCallback(() => draft ? draft.pendingMessage : pendingMessageRef.current, [draft]);
  const setPendingMessage = useCallback((message: PendingMessage | null) => {
    if (draft) draft.setPendingMessage(message);
    else pendingMessageRef.current = message;
  }, [draft]);
  // 投递失败必须说出来:未送出的正文与附件都还在 composer 里,用户看不到原因就只能猜(#4325 ③)。
  const [localDeliveryError, setLocalDeliveryError] = useState<SessionFailure | null>(null);
  const deliveryError = draft ? draft.deliveryError : localDeliveryError;
  const deliveryMachine = selectedProjectId ? machineRegistry.machineOf(selectedProjectId) ?? null : null;
  const deliveryLeg = sessionpageLegOfView(initialSession.sessionView);
  const setDeliveryError = useCallback((failure: SessionFailure | null) => {
    if (failure?.kind === 'harness-unavailable' || failure?.kind === 'raw' && isCodexStartupFailure(failure)) {
      failure = { ...failure, target: {
        machineId: deliveryMachine,
        leg: deliveryLeg,
      } };
    }
    if (draft) draft.setDeliveryError(failure);
    else setLocalDeliveryError(failure);
  }, [draft, deliveryMachine, deliveryLeg]);

  return { draft, isCreating, creating, setIsCreating, pendingMessage, setPendingMessage, deliveryError, setDeliveryError };
}

function retryOrCreateSession(
  actions: SessionCreationActions,
  selectedProjectId: string | undefined,
  initialSession: InitialSessionState,
  named: readonly TurnFileRef[],
  firstTurnTransport: FirstTurnTransport,
  pendingAttachmentCount: number,
  submission?: Submission,
): void {
  const { pendingMessage, finishSubmission, setIsCreating } = actions;
  const input = submission?.input ?? initialSession;
  const submittedPrompt = input.prompt;
  const retry = pendingMessage();
  if (retry) {
    retryCreatedSession(retry, input, actions);
    return;
  }

  if (!selectedProjectId) { finishSubmission(submission, true); setIsCreating(false); return; }
  const sessionManager = getSessionManagerStore(selectedProjectId);
  if (!sessionManager) { finishSubmission(submission, true); setIsCreating(false); return; }
  // 权限档不在这里分面:聊天页那一面的**默认**已经由 useInitialSessionState 解析进
  // `input.permissionMode`,所以 composer 上显示的就是落库的(@@@5597-draft-decides)。
  const sessionId = crypto.randomUUID();
  const baseSession = buildInitialSession(input, {
    startupOrigin: 'session-page',
    id: sessionId,
  });
  if (!baseSession) { finishSubmission(submission, true); setIsCreating(false); return; }
  const prepared = prepareNewSession(actions, selectedProjectId, sessionId, input, named, baseSession, firstTurnTransport, pendingAttachmentCount, submittedPrompt);
  launchSessionCreation(sessionManager, prepared, selectedProjectId, sessionId, input, named, submission, submittedPrompt, actions);
}

export function useCreateSessionCallback({
  selectedProjectId,
  state,
  initialSession,
  navigate,
  onClose,
  onCreated,
  birthChatId,
  agentCardChatId,
  beforeCreate,
}: UseCreateSessionCallbackParams): {
  handleCreateSession: () => void;
  canCreate: boolean;
  /**
   * @@@5173 领域语义,❌ 不是成好句的文案。成句发生在渲染边界(见 session-failure.ts 的开篇约定):
   * 这样切换语言时一条**已经显示出来的**错误会跟着变,而且这个 hook 不必持有 translator ——
   * 一旦持有,它就要求调用方套 MessageProvider,而它的 21 条既有用例都是裸渲染的。
   */
  deliveryError: SessionFailure | null;
} {
  const { draft, isCreating, creating, setIsCreating, pendingMessage, setPendingMessage, deliveryError, setDeliveryError } =
    useCreationState(initialSession, selectedProjectId);

  const submittedText = initialSession.prompt.trim();
  // 首轮的投递通道:唯一定义在 firstTurnTransportOf。
  const firstTurnTransport = firstTurnTransportOf({
    sessionView: initialSession.sessionView,
    prompt: initialSession.promptCapability,
  });
  // 「这一轮带了内容」= 有文字**或**有待发附件。纯附件也是首轮 —— 判据不看「打了字没有」。
  const pendingAttachmentCount = initialSession.attachments.length;
  const hasTurnContent = submittedText.length > 0 || pendingAttachmentCount > 0;
  const canRetry = Boolean(pendingMessage() && hasTurnContent);
  // 用户改了内容之后那条失败原因就不再描述屏幕上这一轮了,留着它是在断言一件已经不成立的事。
  // ⚠️ 附件那一维读 attachmentEditSeq(只记用户的增删),❌ 不读 attachments.length —— 后者
  //    发送端自己也在改,会让最后一件的失败原因被前几件的成功抹掉(见该字段的定义处)。
  const deliveryErrorSubject = `${submittedText}\u0000${initialSession.attachmentEditSeq}`;
  const deliveryErrorSubjectRef = useRef(deliveryErrorSubject);
  if (!draft && deliveryErrorSubjectRef.current !== deliveryErrorSubject) {
    deliveryErrorSubjectRef.current = deliveryErrorSubject;
    if (deliveryError) setDeliveryError(null);
  }
  // spec session-resume:新建会话必须带首轮 —— 没有第一句话的会话在引擎侧什么都不是,
  // 重开时既恢复不了(没有历史)也重来不了(连可重来的那句话都没有)。所以这里不是「建议填」,
  // 是**建不出来**:❌ 不给用户造出一具他以后打不开的空壳。主进程的闸是第二道。
  //
  // 判据是「这一轮带了内容」,❌ 不是「打了字」:**纯图片也是首轮**,所以这里读的是 hasTurnContent。
  const canCreate = !isCreating && (canRetry || eligibleForNewSession(selectedProjectId, hasTurnContent, state, initialSession));

  const finishSubmission = useCallback((submission: Submission | undefined, failed = false) => {
    finishDraftSubmission(draft, submission, failed);
  }, [draft]);

  const createSessionNow = useCallback((named: readonly TurnFileRef[], submission?: Submission) => {
    const actions: SessionCreationActions = {
      state, birthChatId, agentCardChatId, beforeCreate, navigate, onClose, onCreated,
      draft, pendingMessage, setPendingMessage, setIsCreating, setDeliveryError, finishSubmission,
    };
    retryOrCreateSession(actions, selectedProjectId, initialSession, named, firstTurnTransport, pendingAttachmentCount, submission);
  }, [
    selectedProjectId,
    pendingMessage,
    setPendingMessage,
    setIsCreating,
    setDeliveryError,
    finishSubmission,
    beforeCreate,
    birthChatId,
    agentCardChatId,
    state,
    initialSession,
    draft,
    firstTurnTransport,
    pendingAttachmentCount,
    onCreated,
    navigate,
    onClose,
  ]);

  const handleCreateSession = useCallback(() => {
    if (creating() || !canCreate) return;
    // Reject unsupported hosts before consuming any input.
    if (!allowsAttachmentProtocol(pendingAttachmentCount, pendingMessage, selectedProjectId, setDeliveryError)) return;
    setIsCreating(true);
    // A retry is not recovery: retain this failure episode until the send succeeds.
    // A retry already owns its placed files. Keep the live draft for retainNewerInput on success.
    if (pendingMessage()) { createSessionNow([]); return; }
    const submission = takeDraftSubmission(draft, initialSession);
    const input = submission?.input ?? initialSession;
    void Promise.resolve().then(() => input.attachments.length ? input.prepareAttachments() : []).then((named) => {
      if (!named) throw new Error('Attachments of a new task are placed from a desktop');
      createSessionNow(named, submission);
    }).catch((error: unknown) => {
      finishSubmission(submission, true);
      setIsCreating(false);
      setDeliveryError(rawSessionFailure(error));
    });
  }, [canCreate, creating, createSessionNow, draft, initialSession, pendingAttachmentCount, pendingMessage, selectedProjectId, setIsCreating, setDeliveryError, finishSubmission]);

  return { handleCreateSession, canCreate, deliveryError };
}
