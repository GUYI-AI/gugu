import { type LifecycleSession, type SessionMessage } from '@shared/core/sessions/sessions';

export type SessionKey = { projectId: string; sessionId: string };

export interface SessionProvider {
  startSession(
    session: LifecycleSession,
    initialSize?: { cols: number; rows: number },
    isResuming?: boolean,
    initialPrompt?: string,
    /** spec session-fork-share: source provider session id, passed only to the initial
     * fork spawn. Later spawns resume the forked child session. */
    forkFromProviderSessionId?: string,
    /** A person asked for this very start (Retry), not a page that is there or a message that came. */
    byPerson?: boolean
  ): Promise<void>;
  /** Accept an exact ordinary-message command; not-ready proves that no bytes were accepted. */
  sendMessage?(
    session: LifecycleSession,
    message: SessionMessage,
  ): Promise<{ status: 'not-ready' } | { status: 'accepted'; messageId: string }>;
  detachSession(sessionId: string): Promise<void>;
  stopSession(sessionId: string): Promise<void>;
  /**
   * 这条会话的运行时归不归我管 —— 在跑,**或者还在起**(#6183)。
   * 停止要问的就是这个事实:起的那一段还没有 PTY 注册,按 PTY 注册表去猜「是不是会话」会把一次
   * 正在起的会话当成普通终端,「取消」于是什么都没做(真机实测:版本探针卡住,点取消 60s 无反应)。
   */
  ownsSession(sessionId: string): boolean;
  destroyAll(): Promise<void>;
  detachAll(): Promise<void>;
}
