import type { Hold, Receipt, SerializedError, StageName } from '@gugu/core/local/session-life/types';
import type { AgentStatus } from '@gugu/core/shared/agentStatus';

/** A start the ACP runtime refused: the failure cause carries its AcpRuntimeError as JSON `data`. */
export const ACP_START_FAILED = 'AcpStartFailed';

/** Only a person's resend negotiates confirmation; older callers keep the fail-closed behavior. */
export interface NativeInputRetryOptions {
  allowConfirmation?: true;
  confirmation?: string;
}
export type NativeInputRetryResult = { kind: 'done' } | {
  kind: 'confirmation-required'; confirmation: string; reason: string; detail?: string;
};

/** A projection of the host owner, never persisted or used as a runtime authority. */
export interface LifeView {
  readonly sessionId: string;
  readonly version: number;
  readonly kind: 'dormant' | 'starting' | 'ready' | 'stopping' | 'failed' | 'archived';
  readonly stage: { readonly at: StageName; readonly index: number; readonly total: 7; readonly since: number } | null;
  readonly pending: {
    readonly count: number;
    /** kind: who wrote the row (the person's own input is ordinary / session-direct; inbox-batch is the agent's mail). */
    readonly items: readonly { seq: number; messageId: string; preview: string; text: string; kind: 'ordinary' | 'session-direct' | 'inbox-batch'; /** Absent from a host older than this client. */ sentAt?: number; discardable?: boolean; /** Explicit unknown-input recovery; absent on older hosts. */ resendable?: boolean; /** The folder files sent with it (a first message that is a picture alone): drawn with its words while it waits. */ files?: readonly import('@gugu/session-core/session-record/contract').TurnFileRef[]; /** The comments sent with it, as the person sees them. */ annotations?: readonly import('@gugu/session-core/acp/client').TurnAnnotation[]; state: Receipt['state']; failure: string | null }[];
  };
  readonly hold: Hold['reason'] | null;
  /**
   * The failed start said only the person can resolve it (the engine no longer has the session's record): new input waits
   * for their choice (retry, or a new engine session) instead of failing. Absent on hosts older than this client.
   */
  readonly awaitsPerson?: true;
  /** at = the failed startup stage; null = an effect fault outside any stage. cause = what the leg reported. */
  readonly failure: { readonly at: StageName | null; readonly message: string; readonly cause: SerializedError } | null;
  readonly lastExit: string | null;
  /** The lifecycle owner observed a process exit; absent on older hosts. */
  readonly processExited?: boolean;
  /** Only for an attempt started by a reconfigure: did it continue the provider session or start a new one. */
  readonly nativeSession: 'preserved' | 'replaced' | 'route-switched' | null;
}

/** Inputs held by a failed start stay queued until the person retries. Sign-out is not a send failure. */
export function lifeHoldIsFailure(hold: LifeView['hold']): boolean {
  return hold === 'start-failed' || hold === 'effect-fault';
}

/** The session is starting, or is about to for a row it can start for. Held (a stop, sign-out, failure) is not starting. */
export function lifeIsStarting(view: Pick<LifeView, 'kind' | 'hold'> & { pending: Pick<LifeView['pending'], 'count'> }): boolean {
  return view.kind === 'starting' || (view.kind === 'dormant' && view.hold === null && view.pending.count > 0);
}

/** What the agent status feed carries of a session's LifeView (the chat-page pill). */
export type LifeStatus = Pick<LifeView, 'kind' | 'stage' | 'processExited'>;

/**
 * The one composition of a session-life session's status (session_get, session_peers, the pill): its lifecycle answers
 * first (archived, starting, failed), otherwise the activity the status writer recorded.
 */
export function displayStatus(life: Pick<LifeStatus, 'kind' | 'processExited'>, activity: AgentStatus | null): AgentStatus | 'starting' | 'archived' | 'offline' | null {
  switch (life.kind) {
    case 'archived': return 'archived';
    case 'starting': return 'starting';
    case 'failed': return 'error';
    // Only the lifecycle owner's observed exit overrides activity. Silence, pending inputs and an
    // unstarted session (including an older host without this fact) are not evidence of an exit.
    // A recorded failure stays: the exit ended the process, not the failure the person has to see.
    case 'dormant': return life.processExited === true && activity !== 'error' ? 'offline' : activity;
    case 'ready': case 'stopping': return activity;
  }
}
