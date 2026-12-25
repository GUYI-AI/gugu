import { remoteErrorCode } from '@renderer/features/remote-hosts/remote-failure-copy';
import { rawSessionFailure } from '../stores/raw-session-failure';
import { isCodexStartupFailure } from '../session-input-failure-copy';
import { sessionpageLegOfView } from '@shared/core/sessions/sessions';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { messageForUser } from '@/lib/userFacingError';
import { productEventReporter } from '@/lib/diagnostics/productEvents';
import { awaitFirstTurn } from '../first-turn-event';
import { useCallback, useRef, useState } from 'react';
import { getSessionPageStore, getSessionManagerStore, sessionViewKind } from '@renderer/features/sessions/stores/session-selectors';
import {
  SessionCreationFailedError,
  type SessionFailure,
} from '@renderer/features/sessions/stores/session-failure';
import type { InitialSessionState } from '@renderer/features/sessions/session-config/initial-session-section';
import { lookupPageSessions } from '@renderer/features/sessions/stores/page-sessions-lookup';
import { rpcOn } from '@renderer/lib/ipc';
import { enqueueSessionInput, holdTurnFile } from '@/lib/outbox/kinds/sessionInput';
import { getRendererSession } from '@/lib/sessionPublication';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { sessionPlatformSelection } from '@renderer/features/sessions/session-config/platform-model-catalog';
import type { NavigateFnTyped } from '@renderer/lib/layout/navigation-provider';
import { log } from '@renderer/utils/logger';
import { shellPort } from '@renderer/lib/shell-port';
import { toast } from '@renderer/lib/hooks/use-toast';
import { buildInitialSession } from './build-create-session-params';
import type { CreateSessionParams } from '@shared/core/sessions/create-session';
import { firstTurnTransportOf } from './first-turn-transport';
import { withFileLinkLines, type LinkedFolderFile } from '@gugu/core/shared/ui/fileLinkLines';
import { creationMessageId } from '@shared/core/sessions/session-life';
import { inputShown } from '@session-chat/state/pending-prompt';
import { withTimeout } from '@gugu/session-shared';
import { leaveSessionView } from '../leave-session-view';
import type { CreateSessionState } from './use-create-session-state';
import { composerDrafts, type SubmittedComposerDraft, type UnsentAgent } from '../composer-drafts';
import { createComposerFileUploads } from '../acp/use-composer-file-uploads';
import type { Expert } from '@/lib/experts';
import { teamMemberCreation } from '../expert-team-members';
import { giveExpertFaceAtBirth } from '../expert-agent-face';
import { groupSettings } from '@/components/chat/useGroupChatSettings';
import { groupRoster } from '@/hooks/useRoomCollab';
import { addPendingAgentCard, announceAgentCardLaunch, removePendingAgentCard, type PendingAgentCard } from '@/lib/messages/pendingAgentCardBridge';

/** The card a send into a chat puts in its place (@@@pending-agent-card): its id is the session's first message's. */
function pendingCardOf(chatId: string | null | undefined, id: string | undefined, sessionId: string, text: string, agentType: string | null | undefined): Omit<PendingAgentCard, 'createdAt'> | null {
  return chatId && id ? { id, chatId, sessionId, text, ...(agentType ? { agentType } : {}) } : null;
}

/** Which kind of failure it was, for product events: never its words. */
function creationFailureReason(error: unknown): string {
  if (!(error instanceof SessionCreationFailedError)) return 'unknown';
  const { failure } = error;
  return failure.kind === 'harness-unavailable' ? `harness-${failure.reason}` : error.errorType;
}

export interface CreatedSession {
  projectId: string;
  sessionId: string;
  cardId?: string;
}

type SessionDraft = InitialSessionState['draft'];
type Submission = {
  draft: SubmittedComposerDraft;
  input: InitialSessionState;
  uploads: ReturnType<typeof createComposerFileUploads>;
  created: boolean;
  /** The session exists but its first turn, with these files, is not sent yet: a failure gives the files back. */
  filesUnsent: boolean;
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
  birthFolder?: import('@shared/core/sessions/create-session').BirthGroup['folder'];
  /**
   * gugu-dev#181 派任务:这一轮由哪个对话的输入框派出。首句由宿主落成那里的一张 Agent 卡(agent-card-first-turn.ts),
   * 结果回那里。卡上的附件在建任务之前放进那个对话的文件夹,随首句走。
   * The sender stays where it is only because the card lands there (the session is started here); without a chat there is
   * no card, so the new task opens like any other (❌ created where nobody sees it).
   */
  agentCardChatId?: string;
  /** #6264 建任务之前先做的一步(别的机器上还没装所选的家:先在那台机器上装好)。失败 = 不建,原因说出来。 */
  beforeCreate?: () => Promise<void>;
  onHostLost?: (attempt: (CreatedSession & { cardId: string }) | false, confirm?: () => void) => void;
  onConfirmedCreationFailure?: (retry: () => void) => void;
  /**
   * The expert the new agent carries, or the team it leads: a team's members are created beside it, in its group, each
   * with `memberFirstTurn` as its first turn. A team is created in a group only (a private page hands it to a new group).
   */
  expert?: ExpertCreation | null;
}

/** `lead` is the team's lead expert (null for a single expert): the lead agent is called by its name, as the members are told. */
export type ExpertCreation = { expert: Expert; lead: Expert | null; members: readonly Expert[]; memberFirstTurn: (member: Expert) => string };

function retainNewerInput(submitted: string, current: string): string {
  if (current === submitted) return '';
  if (current.startsWith(submitted)) return current.slice(submitted.length).replace(/^\n/, '');
  return current;
}

/** Where a person puts files for a session: a chat's folder, as themselves. */
async function folderFileTarget(chatId: () => Promise<string>) {
  const owner = getRendererSession()?.user.id;
  if (!owner) throw new Error('attachments: not signed in');
  return { chatId: await chatId(), owner };
}

const firstMessageId = (sessionId: string) => creationMessageId({ id: sessionId, initialMessageId: undefined }, 0);

/**
 * The first turn sent as the session's first input, once the session exists: it goes out as every other input does (the
 * outbox, to the host's queue), as the message the page already draws (`creationMessageId`). Its files were held when it
 * was submitted (`holdTurnFile`) and its words link them, so the page draws them from the first frame; they go into the
 * agent's folder as it is sent (`agentFolderChat`: the group it is born in — known here before any list names the new
 * session — else its private chat). Once it is queued its chips leave the composer (`taken`); the outbox shows and sends
 * again whatever its host does not take.
 */
async function sendFirstMessage(message: { projectId: string; sessionId: string; text: string }, input: InitialSessionState, birthChatId: string | undefined, taken: () => void): Promise<void> {
  const pending = input.pendingAttachmentFiles();
  const folderChatId = pending.length
    ? birthChatId ?? (await shellPort().ensureAgentAddress({ projectId: message.projectId, sessionId: message.sessionId })).chatId
    : undefined;
  await enqueueSessionInput({ deviceId: machineRegistry.machineOf(message.projectId), sessionId: message.sessionId, text: message.text, queued: false,
    id: firstMessageId(message.sessionId), ...(folderChatId ? { folderChatId } : {}) });
  for (const { id } of pending) input.dropAttachment(id);
  taken();
}

/** What its machine holds of an agent whose first message never went; null: that cannot be read, or not within 5 s (the send waits for it). */
async function recordOf({ projectId, sessionId }: UnsentAgent) {
  try {
    const read = await withTimeout(rpcOn(machineRegistry.machineOf(projectId) ?? null).sessionTimeline.sessionSnapshot({ conversationId: sessionId }), 5_000);
    return read.ok ? read.value : null;
  } catch { return null; }
}

/** Another agent took the words: this one goes, unless something was said to it since, or that is not known. */
async function archiveUnsent(agent: UnsentAgent): Promise<void> {
  const record = await recordOf(agent);
  if (record && !record.turns.length && !record.hasOlder) await lookupPageSessions(agent.sessionId)?.archiveSession(agent.sessionId);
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
      placeAttachments: async (to, placed) => {
        target = to;
        return uploads.placeEach(taken.pending, placed);
      },
      pendingAttachmentFiles: () => taken.pending.map(({ chip, file }) => ({ id: chip.id, file })),
      dropAttachment: () => {},
    };
    return { draft: taken, input, uploads, created: false, filesUnsent: false };
  }
}

/**
 * A team's members, once its lead exists: each one more agent in the lead's group and folder, started here because nobody
 * opens it. They are created together, not one after another; one that fails is said (the others and the lead stay).
 */
function createTeamMembers(lead: CreateSessionParams, creation: ExpertCreation | null | undefined, projectId: string) {
  if (creation?.expert.kind !== 'team') return;
  const { expert: team, members, memberFirstTurn } = creation;
  const sessionManager = getSessionManagerStore(projectId);
  const machine = machineRegistry.machineOf(projectId) ?? null;
  void Promise.allSettled(members.map(async (member) => {
    const sessionId = crypto.randomUUID();
    giveExpertFaceAtBirth(sessionId, member);
    await sessionManager!.createSession(teamMemberCreation(lead, team, member, sessionId, memberFirstTurn(member)));
    const started = await rpcOn(machine).sessionTimeline.sessionStart({ conversationId: sessionId });
    if (!started.ok) throw new Error(`start ${member.name} failed: ${String(started.error)}`);
  })).then((results) => {
    const failed = results.flatMap((result, index) => result.status === 'rejected' ? [{ member: members[index]!.name, error: result.reason }] : []);
    if (!failed.length) return;
    log.error('create team members failed', { team: team.id, failed });
    toast({ title: translateSessionMessage('expert.teamCreateFailed', { names: failed.map(({ member }) => member).join('、') }), tier: 'warning' });
  });
}

/**
 * What an expert changes in the created agent's own creation: it carries the expert; a team's agent is its lead, named
 * after the lead expert and carrying it as the team's lead, and it needs a group for the members to join.
 */
/**
 * Whether this device last read the group full: its seated members (as the cloud counts them, without removed agents;
 * archived ones are not on the roster) reach its limit. Both have to have been read; the cloud's answer decides anyway.
 */
function seenFull(chatId: string): boolean {
  const settings = groupSettings.peekValue(chatId);
  const roster = groupRoster.peekValue(chatId, 'group');
  if (!settings || !roster) return false;
  return [...roster.humans, ...roster.agents].filter((member) => member.account_status !== 'removed').length >= settings.max_members;
}

function expertBirth<S extends object>(creation: ExpertCreation | null | undefined, birthChatId: string | undefined, session: S) {
  if (!creation) return { initialSession: session };
  const { expert, lead } = creation;
  if (expert.kind !== 'team') return { initialSession: session, birthExpert: { expertId: expert.id } };
  if (!birthChatId) throw new Error(`the team ${expert.id} is created in a group, and this composer has none`);
  if (!lead) throw new Error(`the team ${expert.id} has no lead`);
  return { initialSession: { ...session, title: lead.name }, birthExpert: { expertId: lead.id, teamId: expert.id } };
}

/** The expert whose face the created agent takes: a team's agent is its lead. */
const carriedExpert = (creation: ExpertCreation | null | undefined) => (creation?.expert.kind === 'team' ? creation.lead : creation?.expert) ?? null;

export function useCreateSessionCallback({
  selectedProjectId,
  state,
  initialSession,
  navigate,
  onClose,
  onCreated,
  birthChatId,
  birthFolder,
  agentCardChatId,
  beforeCreate,
  onConfirmedCreationFailure, onHostLost,
  expert,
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
  const creatingRef = useRef(false);
  const failedCreationRef = useRef<string | null>(null);
  const localUnsent = useRef<UnsentAgent[]>([]).current;
  const draft = initialSession.draft;
  const [localIsCreating, setLocalIsCreating] = useState(false);
  const isCreating = draft ? draft.creating : localIsCreating;
  const creating = useCallback(() => draft ? draft.creating : creatingRef.current, [draft]);
  const setIsCreating = useCallback((value: boolean) => {
    if (draft) draft.setCreating(value);
    else { creatingRef.current = value; setLocalIsCreating(value); }
  }, [draft]);
  const unsent = draft ? draft.unsent : localUnsent;
  const localCardFiles = useRef(new Map<string, Map<File, LinkedFolderFile>>());
  const cardFilesIn = useCallback((chatId: string) => {
    if (draft) return draft.cardFilesIn(chatId);
    let files = localCardFiles.current.get(chatId);
    if (!files) { files = new Map(); localCardFiles.current.set(chatId, files); }
    return files;
  }, [draft]);
  // 投递失败必须说出来:未送出的正文与附件都还在 composer 里,用户看不到原因就只能猜(#4325 ③)。
  const [localDeliveryError, setLocalDeliveryError] = useState<SessionFailure | null>(null);
  const deliveryError = draft ? draft.deliveryError : localDeliveryError;
  const deliveryMachine = selectedProjectId ? machineRegistry.machineOf(selectedProjectId) ?? null : null;
  const deliveryLeg = sessionpageLegOfView(initialSession.sessionView);
  const setDeliveryError = useCallback((failure: SessionFailure | null) => {
    if (failure && (failure.kind === 'harness-unavailable' || failure.kind === 'raw' && isCodexStartupFailure(failure))) {
      failure = { ...failure, target: {
        machineId: deliveryMachine,
        leg: deliveryLeg,
      } };
    }
    if (draft) draft.setDeliveryError(failure);
    else setLocalDeliveryError(failure);
  }, [draft, deliveryMachine, deliveryLeg]);

  const submittedText = initialSession.prompt.trim();
  // 首轮的投递通道:唯一定义在 firstTurnTransportOf。
  const firstTurnTransport = firstTurnTransportOf({
    sessionView: initialSession.sessionView,
    prompt: initialSession.promptCapability,
  });
  // 「这一轮带了内容」= 有文字**或**有待发附件。纯附件也是首轮 —— 判据不看「打了字没有」。
  const pendingAttachmentCount = initialSession.attachments.length;
  const hasTurnContent = submittedText.length > 0 || pendingAttachmentCount > 0;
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
  // Keep the refused input with the draft across page remounts. Only actual choices belong here:
  // a fresh runtime id or suggested name on a render would rearm the very same request.
  const creationInput = JSON.stringify([
    selectedProjectId, birthChatId, birthFolder?.deviceId, birthFolder?.path, agentCardChatId,
    state.workspaceConfig.resolvedConfig, state.sessionName.sessionName, state.linkedType, state.linkedIssue, state.linkedPR,
    submittedText, draft?.attachmentRevision ?? initialSession.attachmentEditSeq,
    initialSession.provider, initialSession.model, initialSession.platformModel, initialSession.effort,
    initialSession.permissionMode, initialSession.sessionView, initialSession.fastMode, initialSession.contextChoice,
    initialSession.mentionContext, expert?.expert.id,
  ]);
  const refused = useCallback(() => (draft ? draft.failedCreationInput : failedCreationRef.current) === creationInput, [draft, creationInput]);
  const canCreate = !isCreating
    && !!selectedProjectId
    && !refused()
    && hasTurnContent
    && state.isValid
    // 「还没选智能体」不是错误。未选 agent 时也必须挡住建任务。
    && !!initialSession.provider
    && !initialSession.providerError
    && !!getSessionManagerStore(selectedProjectId);

  const finishSubmission = useCallback((submission: Submission | undefined, failed = false) => {
    if (!submission || !draft) return;
    const restore = failed && composerDrafts.has(draft);
    const withFiles = !submission.created || submission.filesUnsent;
    if (restore) draft.restore(submission.draft, withFiles);
    if (!restore || !withFiles) for (const { chip } of submission.draft.pending) {
      if (chip.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(chip.previewUrl);
    }
    submission.uploads.clear();
  }, [draft]);

  const createSessionNow = useCallback(async (cardFiles: readonly LinkedFolderFile[], submission?: Submission) => {
    const input = submission?.input ?? initialSession;
    const submittedPrompt = input.prompt;
    const picks = submission?.draft.picks ?? draft?.picks;

    if (!selectedProjectId) { finishSubmission(submission, true); setIsCreating(false); return; }
    const sessionManager = getSessionManagerStore(selectedProjectId);
    if (!sessionManager) { finishSubmission(submission, true); setIsCreating(false); return; }
    // 权限档不在这里分面:聊天页那一面的**默认**已经由 useInitialSessionState 解析进
    // `input.permissionMode`,所以 composer 上显示的就是落库的(@@@5597-draft-decides)。
    const sessionId = crypto.randomUUID();
    /**
     * The first turn as the new session carries it. Its files (`cardFiles`) are already in the folder of the chat it lands
     * in as a card; any other first turn with files is not queued at creation (`filesAfterCreation`): its files are held
     * here now and its words link them, so the page that opens draws them at once; it is sent once the session exists
     * (`sendFirstMessage`).
     */
    const filesAfterCreation = pendingAttachmentCount > 0 && cardFiles.length === 0;
    const firstWords = filesAfterCreation
      ? withFileLinkLines(input.prompt.trim(), await Promise.all(input.pendingAttachmentFiles().map(({ file }) => holdTurnFile(file, birthChatId ? { folderChatId: birthChatId } : {}))))
      : input.prompt;
    const baseSession = buildInitialSession({ ...input, prompt: firstWords }, {
      startupOrigin: 'session-page',
      id: sessionId,
    });
    if (!baseSession) { finishSubmission(submission, true); setIsCreating(false); return; }
    const deviceId = machineRegistry.machineOf(selectedProjectId);
    const destination = { projectId: selectedProjectId, sessionId };
    const queued = firstTurnTransport === 'startup' && !filesAfterCreation;
    const prepareTurn = () => {
      // The card's files are linked after the words (`fileLinkLines`).
      const text = withFileLinkLines(input.prompt.trim(), cardFiles);
      // #2569 Context handed over with this draft rides beside the words where the first turn has room for host context (an
      // ACP startup queue), as mention context does. Every other first turn carries the person's words only: the context is
      // left out, ❌ appended to what the person sees as their message (#2589). The sample's files are in the project folder.
      const handedContext = draft?.handoff?.hiddenContext;
      const contextBeside = queued && baseSession.type === 'acp';
      if (handedContext && !contextBeside) log.warn('a handed-over first turn has no channel for its hidden context; sending the words only', { transport: firstTurnTransport });
      const hiddenContext = [input.mentionContext, contextBeside ? handedContext : undefined].filter(Boolean).join('\n\n');
      const initialMessageId = queued && agentCardChatId && text ? crypto.randomUUID() : undefined;
      const startup = { startupOrigin: 'session-page' as const, initialMessageId,
        ...(agentCardChatId && initialMessageId ? { taskChatId: agentCardChatId } : {}) };
      const session = !queued ? baseSession : baseSession.type === 'acp'
        ? {
            ...baseSession,
            ...startup,
            initialQueue: text ? [{
              text, ...(hiddenContext ? { hiddenContext } : {}), origin: 'manual' as const,
            }] : undefined,
          }
        : { ...baseSession, ...startup, initialPrompt: text || undefined };
      return { text, session, cardId: agentCardChatId ? initialMessageId : undefined };
    };
    const prepare = () => {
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
      const { text, session, cardId } = prepareTurn();
      const message = (text || filesAfterCreation) && (firstTurnTransport === 'local-session' || filesAfterCreation)
        ? {
            ...destination,
            text: filesAfterCreation ? firstWords : text,
          }
        : null;
      const resolvedWorkspaceConfig = state.workspaceConfig.resolvedConfig;
      const { initialSession: carryingSession, ...birthExpert } = expertBirth(expert, birthChatId, session);
      if (!resolvedWorkspaceConfig) throw new Error(`project ${selectedProjectId} has no workspace to run this session in`);
      const createInput = {
        projectId: selectedProjectId,
        sessionConfig: {
          version: '1' as const,
          name: state.sessionName.effectiveSessionName,
          linkedIssue: state.linkedType === 'issue' ? (state.linkedIssue ?? undefined) : undefined,
          initialSession: carryingSession,
        },
        workspaceConfig: resolvedWorkspaceConfig,
        // 对话里派的新任务(agentCardChatId)进群坐任务座位:不发入群提示。群里「+ → 新建 Agent」也走派任务,同样是任务座位;
        // 只给出生群、不带 agentCardChatId 的调用方现在没有,那时按普通座位进群(发入群提示)。
        ...(birthChatId ? { birthGroup: { chatId: birthChatId, asTask: Boolean(agentCardChatId), ...(birthFolder && { folder: birthFolder }), ...(seenFull(birthChatId) && { seenFull: true as const }) } } : {}),
        ...birthExpert,
      };
      return { createInput, message, selectionKey, card: pendingCardOf(agentCardChatId, cardId, sessionId, text, input.provider) };
    };
    const { createInput, message, selectionKey, card } = prepare();
    // #6264 别的机器上还没装所选的家:先在那台机器上装好再建(装不上就不建,原因说出来)。
    const reportFailure = (error: unknown) => {
      // @@@5173 已知的建任务失败带着领域语义过来 ⇒ 成句在这里发生,给用户看的是产品文案。
      // ❌ 别再把 `createSession failed: <type>` 这种开发者诊断串铺给用户 —— 那条路上文案分岔
      // (「正在被替换,稍后重试」vs「没装,去装」)会被整个抹平成同一句看不懂的话。
      //
      setDeliveryError(error instanceof SessionCreationFailedError ? error.failure : rawSessionFailure(error));
      log.error(created ? 'send message to created session failed' : 'create session failed', error);
    };
    let openedOptimistically = false;
    let requested = false;
    const startedAt = performance.now();
    const tell = productEventReporter();
    const creationEnded = (result: 'ok' | 'failed', reason?: string) => tell({ event: 'agent_create', result,
      ...(input.provider ? { engine: input.provider } : {}), ...(reason ? { reason } : {}), duration_ms: performance.now() - startedAt });
    // The session exists, but its folder could not be prepared: written in its state, ❌ thrown by createSession.
    const provisionFailed = () => sessionViewKind(getSessionPageStore(selectedProjectId, sessionId), selectedProjectId) === 'provision-error';
    let created = false;
    /** What this send put back in the box is taken out: it went after all. Anything written since stays. */
    const clearSent = () => {
      if (draft && submission) draft.confirmRestored(submission.draft);
      else input.setPrompt((current) => retainNewerInput(submittedPrompt, current));
    };
    void (beforeCreate ? beforeCreate() : Promise.resolve()).then(async () => {
      try {
        giveExpertFaceAtBirth(sessionId, carriedExpert(expert));
        requested = true;
        awaitFirstTurn(sessionId, tell);
        await sessionManager.createSession(createInput, {
          onOptimistic: () => {
            // @@@pending-agent-card - a card for a chat: the chat draws it now, as the host's row of this id will be.
            if (card) addPendingAgentCard({ ...card, createdAt: new Date().toISOString() });
            if (agentCardChatId) return;
            openedOptimistically = true;
            navigate('session', { projectId: selectedProjectId, sessionId });
            onClose();
          },
        });
        created = true;
        if (provisionFailed()) creationEnded('failed', 'workspace-not-ready');
        else creationEnded('ok');
      } catch (error) {
        if (card) removePendingAgentCard(card.id);
        const retryable = error instanceof SessionCreationFailedError && error.failure.kind === 'harness-unavailable' && error.failure.reason === 'install-failed';
        if (draft) draft.setFailedCreationInput(retryable ? null : creationInput);
        else failedCreationRef.current = retryable ? null : creationInput;
        throw error;
      }
    }).then(async () => {
      if (submission) { submission.created = true; submission.filesUnsent = filesAfterCreation; }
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
      if (message) {
        // Not taken by the outbox, it never went: the words go back to the box and the next send makes another agent.
        await sendFirstMessage(message, input, birthChatId, () => { if (submission) submission.filesUnsent = false; })
          .catch((error: unknown) => { unsent.push({ ...destination, clear: clearSent }); throw error; });
      } else for (const { id } of input.pendingAttachmentFiles()) input.dropAttachment(id);
    }).then(() => {
      if (!submission) input.setPrompt((current) => retainNewerInput(submittedPrompt, current));
      finishSubmission(submission);
      setDeliveryError(null);
      for (const agent of unsent.splice(0)) void archiveUnsent(agent).catch((error: unknown) => log.error('archive the agent whose first message never went failed', error));
      if (picks) draft?.completeHandoff(picks);
      createTeamMembers(createInput, expert, selectedProjectId);
      const cardLost = agentCardChatId && provisionFailed();
      onCreated?.(card && !cardLost ? { ...destination, cardId: card.id } : destination);
      // @@@start-failure-exit - A task dispatched from a chat stays in the chat because its card lands there; a task
      // whose workspace could not be prepared never lands one. Staying would leave the person with no card, no task and
      // no reason, so it opens like any other new task: the session's own failure screen says why and retries.
      if (agentCardChatId) {
        if (cardLost) {
          if (card) removePendingAgentCard(card.id);
          navigate('session', destination);
        }
        else void rpcOn(machineRegistry.machineOf(selectedProjectId) ?? null).sessionTimeline.sessionStart({ conversationId: sessionId }).then((started) => {
          if (!started.ok) log.warn('start a session nobody opens failed', { sessionId, error: started.error });
        });
      }
      if (!openedOptimistically) onClose();
    }, (error: unknown) => {
      finishSubmission(submission, true);
      if (!created) creationEnded('failed', requested ? creationFailureReason(error) : 'engine-not-installed');
      if (openedOptimistically) leaveSessionView(sessionId, 'new-session');
      const disconnected = onHostLost && remoteErrorCode(error) === 'unreachable';
      const unsentInstall = disconnected && !requested;
      if (disconnected && card && !submission?.created) {
        if (!requested) onHostLost(false);
        else onHostLost({ ...destination, cardId: card.id }, () => {
          // Only the original host registration confirms this card. Do not send it again.
          clearSent();
          input.clearSubmittedContextChoice?.();
          setDeliveryError(null);
        });
      }
      reportFailure(error);
      if (onConfirmedCreationFailure && !submission?.created && (!requested || unsentInstall || error instanceof SessionCreationFailedError)) {
        let used = false;
        onConfirmedCreationFailure(() => {
          if (used || creating() || unsent.length) return;
          used = true;
          setDeliveryError(null);
          setIsCreating(true);
          if (draft && submission) {
            draft.setPrompt(retainNewerInput(submission.draft.prompt, draft.prompt));
            draft.setPending(draft.pending.filter(file => !submission.draft.pending.includes(file)));
          }
          if (agentCardChatId) announceAgentCardLaunch(agentCardChatId);
          void createSessionNow(cardFiles, submission);
        });
      }
    }).catch((error: unknown) => {
      if (draft) log.error('finish created session failed', error);
      else reportFailure(error);
    }).finally(() => {
      setIsCreating(false);
    });
  }, [
    selectedProjectId,
    creating,
    onConfirmedCreationFailure, onHostLost,
    unsent,
    setIsCreating,
    setDeliveryError,
    finishSubmission,
    beforeCreate,
    birthChatId,
    birthFolder,
    agentCardChatId,
    state,
    initialSession,
    draft,
    firstTurnTransport,
    pendingAttachmentCount,
    creationInput,
    onCreated,
    navigate,
    onClose,
    expert,
  ]);

  const send = useCallback(async () => {
    if (creating() || !canCreate || refused()) return;
    // @@@pending-agent-card - the chat's page leaves from what it shows now, before its draft is taken below.
    if (agentCardChatId) announceAgentCardLaunch(agentCardChatId);
    setIsCreating(true);
    // An agent the words did reach after all opens, ❌ a second one on the same work.
    if (unsent.length) {
      const reads = await Promise.all(unsent.map(recordOf));
      const reached = unsent.find(({ sessionId }, i) => inputShown(firstMessageId(sessionId), reads[i]?.turns ?? []));
      if (reached) {
        unsent.splice(unsent.indexOf(reached), 1);
        const agent = { projectId: reached.projectId, sessionId: reached.sessionId };
        reached.clear();
        setIsCreating(false);
        onCreated?.(agent);
        navigate('session', agent);
        return onClose();
      }
    }
    if (draft) draft.setFailedCreationInput(null);
    else failedCreationRef.current = null;
    setDeliveryError(null);
    const submission = takeDraftSubmission(draft, initialSession);
    const input = submission?.input ?? initialSession;
    // A first turn that lands as a card in a chat carries its files into that chat's folder first; a file already there
    // from an earlier try that did not create the task is not placed again (`cardFilesIn`).
    const card = firstTurnTransport === 'startup' && agentCardChatId && input.prompt.trim() && input.attachments.length > 0 ? agentCardChatId : null;
    void Promise.resolve().then(() => card ? input.placeAttachments(() => folderFileTarget(async () => card), cardFilesIn(card)) : []).then((cardFiles) => {
      if (!cardFiles) throw new Error('Not every attachment went into the chat\'s folder');
      return createSessionNow(cardFiles, submission);
    }).catch((error: unknown) => {
      finishSubmission(submission, true);
      setIsCreating(false);
      setDeliveryError(rawSessionFailure(error));
    });
  }, [canCreate, creating, refused, createSessionNow, draft, initialSession, firstTurnTransport, agentCardChatId, unsent, onCreated, navigate, onClose, setIsCreating, setDeliveryError, finishSubmission, cardFilesIn]);
  const handleCreateSession = useCallback(() => { void send(); }, [send]);

  return { handleCreateSession, canCreate, deliveryError };
}
