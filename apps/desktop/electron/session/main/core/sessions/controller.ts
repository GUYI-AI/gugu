import type { ArchivedSessionRef } from '@shared/core/sessions/sessions';
import { openRuntimeFork, runtimeFork, type RuntimeFork } from './session-life-forks';
import { createRPCController } from '@shared/lib/ipc/rpc';
import { archiveSession, restoreSession } from './archiveSession';
import { permanentlyDeleteSessions } from './permanently-delete-session';
import { getSessions } from './getSessions';
import { getSessionsForProject } from './getSessionsForProject';
import { getUnarchivedSession } from './getUnarchivedSession';
import { forkSession } from './fork-session';
import { getOutline } from './session-outline';
import { hydrateSession } from './hydrateSession';
import { markSessionSeen } from './markSessionSeen';
import { attentionEvents } from './attention-events';
import { renameSession } from './renameSession';
import { restartSession } from './restart-session';
import { setSessionPinned, setSessionPinnedToSidebar } from './session-pin-write';
import { setSessionParent } from './session-family';
import { switchSessionRuntime } from './switch-session-runtime';
import { sendMessage } from './sendMessage';
import { sessionLife } from './session-life';
import { nativePendingInputLookup } from './session-pending-history';
import { stopSessionByPerson } from './session-transport-stop';
import { ensurePlatformSessionReady } from './platform-recovery-gate';
import { recordLiveSessionSetting } from './record-live-session-setting';
import { recordLiveModelSwitch } from './live-model-switch';
import { getRuntimeUpgradeRequirement, startupFailureForUser } from './spawn-failure';
import { setSessionsOnScreen } from './sessions-on-screen';

/**
 * ❌ 这里**没有** createConversation —— 对外只有一个创建动词 `sessionCreate.createSession`
 * (spec session-resume:新建会话必须带首轮)。「在已有工作区里再起一条会话」是内部动作
 * (attachAgentToSession),只服务分叉和 agent.create,不上这张面:堵洞靠「够不着」,
 * 而不是靠再加一道拦。
 *
 * 留在面上的三个动词各自能表达的东西都很窄:分叉/侧边会话只能说「照抄哪条会话」,
 * 重来只能说「哪条会话重开」—— 没有一个能拿来造出一条凭空的、没有首轮的会话。
 */
export const sessionController = createRPCController({
  getSessions,
  getOutline,
  forkSession,
  restartSession,
  switchSessionRuntime,
  // 人手动收起与自动清理共用归档;任务历史与绑定保留。
  // A distinct method keeps old hosts from interpreting detach as permanent identity removal.
  archiveRetainingIdentity: (projectId: string, sessionId: string, options?: { withChildren?: boolean }) =>
    archiveSession(projectId, sessionId, { withChildren: options?.withChildren, removeSocialIdentity: true }),
  archiveSession: (projectId: string, sessionId: string, options?: Parameters<typeof archiveSession>[2]) =>
    archiveSession(projectId, sessionId, options),
  // spec session-graph:UI 上没有恢复入口(owner 2026-09-11),但接口在 —— 归档不是删除,
  // 「数据回得来」这件事必须有代码作证。摆不摆入口是另一个决定。
  restoreSession,
  // owner 2026-11-26:「已归档」里的永久删除,只删已归档的行;一条失败不拦别的,回执里逐条说清。
  permanentlyDeleteSessions: (targets: ArchivedSessionRef[], options?: { withChildren?: boolean }) =>
    permanentlyDeleteSessions(targets, options),
  // #7103 起任务失败到界面之前按层分:咕咕这一侧的只交原因码,harness 自己说的照原话(startupFailureForUser)。
  hydrateSession: (projectId: string, sessionId: string, origin?: 'retry') =>
    hydrateSession(projectId, sessionId, origin).catch((error: unknown) => {
      throw startupFailureForUser(error);
    }),
  renameSession,
  // The Agents a password of this computer's vault can be given to: read where the sessions are, the vault is the window's.
  setSessionPinned,
  setSessionPinnedToSidebar,
  // 人在侧栏把一条会话拖到另一条上 = 挂到它下面:与 agent 的 `session_set_parent` 同一个动作(校验、落库、事件都在
  // setSessionParent 里)。同样在 child 所在的机器上做 —— agent 那边由宿主按 child 的地址转,人这边由会话页按 child 的机器选线。
  setSessionParent,
  getUnarchivedSession,
  getSessionsForProject,
  markSessionSeen,
  // The bell: each failure and wait from this machine's journal, once (attention-events.ts).
  attentionEvents,
  sendMessage,
  ensurePlatformSessionReady,
  recordLiveSessionSetting,
  recordLiveModelSwitch,
  // #6341 hydrate 被拒之后,renderer 按会话 id 取「是不是 harness 版本太低」—— 有就给出升级出口。
  getRuntimeUpgradeRequirement,
  // 屏上的会话由渲染层报(主进程看不见界面),闲置回收据此不停人正看着的会话(renderer/app/sessions-on-screen.ts)。
  reportSessionsOnScreen: async (sessionIds: string[]) => {
    setSessionsOnScreen(sessionIds);
  },
  // session-life: the ACP lifecycle projection (later changes arrive on sessionLifeViewChannel) and the person's
  // explicit start — the only way a page brings an ACP session up.
  lifeView: async (sessionId: string) => {
    await sessionLife().reconcileUnknownRows(sessionId, nativePendingInputLookup(sessionId));
    return sessionLife().read(sessionId);
  },
  lifeStart: async (sessionId: string, origin?: 'retry') => { sessionLife().start(sessionId, origin === 'retry' ? 'retry' : 'user-open'); },
  lifeRetryUnknown: (sessionId: string, messageId: string, options?: import('@shared/core/sessions/session-life').NativeInputRetryOptions) => sessionLife().retryUnknownRow(sessionId, messageId, nativePendingInputLookup(sessionId), options),
  lifeStop: (sessionId: string, confirmedVersion?: number) => stopSessionByPerson(sessionId, confirmedVersion),
  lifeDiscard: async (sessionId: string, messageId: string) => { await sessionLife().discardRow(sessionId, messageId); },
  // A side chat is a fork entry of Life: opened by its page, fed through the same custody send, ended when the
  // page closes it or its session ends.
  lifeFork: async (fork: RuntimeFork) => openRuntimeFork(fork),
  lifeEnd: (forkId: string) => {
    if (!runtimeFork(forkId)) throw new Error(`Session ${forkId} is not a side chat; it ends by archive or delete`);
    return sessionLife().interrupt(forkId, { k: 'interrupt', reason: 'delete' });
  },
});
