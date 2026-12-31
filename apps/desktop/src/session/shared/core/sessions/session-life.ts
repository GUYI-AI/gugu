import type { Hold, Receipt, SerializedError, StageName } from '@gugu/core/local/session-life/types';
import type { AgentStartPhase, AgentStatus } from '@gugu/core/shared/agentStatus';
import type { AcpStartStage } from '@gugu/session-core/acp';
import type { StartPhase, StartWord } from '@gugu/session-chat-ui';
import type { Session } from '@shared/core/sessions/sessions';
import type { InHistory, InsertDelivery, TimelineInsert } from '@gugu/session-core/session-record/contract';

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
  /**
   * step: inside `channel`, the step the engine runtime reports it is on (its summary's `startProgress`), since when.
   * null = none reported for this stage yet; absent on older hosts.
   */
  readonly stage: { readonly at: StageName; readonly index: number; readonly total: 7; readonly since: number;
    readonly step?: { readonly at: AcpStartStage; readonly since: number } | null } | null;
  readonly pending: {
    readonly count: number;
    /** kind: who wrote the row (the person's own input is ordinary / session-direct; inbox-batch is the agent's mail). */
    readonly items: readonly { seq: number; messageId: string; preview: string; text: string; kind: 'ordinary' | 'session-direct' | 'inbox-batch'; /** Absent from a host older than this client. */ sentAt?: number; discardable?: boolean; /** The person's own, still queued, and only words: cancelling it loses nothing. Absent on older hosts. */ returnable?: true; /** Explicit unknown-input recovery; absent on older hosts. */ resendable?: boolean; /** The comments sent with it, as the person sees them. */ annotations?: readonly import('@gugu/session-core/acp/client').TurnAnnotation[]; /** Sent while the agent worked: shown in the queue above the composer while queued. */ waits?: true; /** The person is editing it there. */ queueEdit?: import('@gugu/session-core/acp/client').QueuedPromptEdit; /** Inserted: goes next, mid-reply where the harness takes it. */ inserted?: true; /** A confirmed refusal to cancel the same running turn permits a retry of cancellation only. */ insertCancellationRetry?: true; /** Held by the person's stop until they send or delete it (the reducer's own rule, per row). */ held?: true; /** What the session's open history says of a failed or unknown row; absent: nothing, or an older host. */ inHistory?: InHistory; state: Receipt['state']; failure: string | null }[];
  };
  /** A start continues the engine's own session (said as restoring), not a new one; absent on older hosts. */
  readonly resumes?: boolean;
  /** A start failure held until the person chooses a recovery action. */
  readonly awaitsPerson?: true;
  readonly hold: Hold['reason'] | null;
  /**
   * at = the failed startup stage; null = an effect fault outside any stage. step = inside `channel`, the engine step it
   * failed on (null = none reported, or lost to a host restart; absent on older hosts). cause = what the leg reported.
   */
  readonly failure: { readonly at: StageName | null; readonly step?: AcpStartStage | null; readonly message: string; readonly cause: SerializedError } | null;
  readonly lastExit: string | null;
  /** The lifecycle owner observed a process exit; absent on older hosts. */
  readonly processExited?: boolean;
  /** Only for an attempt started by a reconfigure: did it continue the provider session or start a new one. */
  readonly nativeSession: 'preserved' | 'replaced' | 'route-switched' | null;
}

/**
 * A message waiting in the queue above the composer: the person's own, still queued, sent while the agent worked
 * (`waits`) or held by their stop (spec GUYI-AI/gugu-dev product-docs/behavior/agent-dm-rendering §二, yangchichi #224:
 * what a stop holds stays in the pending area). The one rule for the host's queue actions, its queue feed and the page.
 * During a failed start each queued row appears once in the conversation, waiting for the session to restart.
 */
export function waitingMessage(row: LifeView['pending']['items'][number], hold: LifeView['hold']): boolean {
  return row.state === 'queued' && (row.waits === true || row.held === true) && !lifeHoldIsFailure(hold);
}

/** What the queue above the composer lists of a session's view: every host feeds its timeline's queue with this. */
export function waitingPrompts(view: Pick<LifeView, 'pending' | 'hold'>) {
  return view.pending.items.filter(row => waitingMessage(row, view.hold))
    .map(row => ({ id: row.messageId, text: row.text, origin: 'manual' as const, ...(row.queueEdit ? { queueEdit: row.queueEdit } : {}) }));
}

/**
 * The rows the conversation draws (`SessionTimeline.syncInserts`), oldest first: every row the host holds but the ones
 * waiting in the queue above the composer (`waitingMessage`), which are not sent yet.
 */
export function lifeInserts(view: Pick<LifeView, 'pending' | 'hold'>): TimelineInsert[] {
  return view.pending.items.filter(row => !waitingMessage(row, view.hold)).sort((a, b) => a.seq - b.seq)
    .map(row => ({ id: row.messageId, text: row.text, ...(row.sentAt !== undefined ? { sentAt: row.sentAt } : {}), ...(row.annotations?.length ? { annotations: row.annotations } : {}),
      delivery: rowDelivery(row, view.hold), ...(row.state === 'dispatching' ? { sending: true as const } : {}),
      ...(row.inHistory ? { inHistory: row.inHistory } : {}) }));
}

/** Where a held row's delivery stands, as the page draws it. A failed start is the session's failure, said once by the
 * session (`LifeView.failure`): what it holds waits for the person's retry or choice there (`awaiting-choice`), and goes
 * when the start succeeds. Only a row the agent's side refused is failed, in its own words. */
export function rowDelivery(row: LifeView['pending']['items'][number], hold: LifeView['hold']): InsertDelivery {
  const discardable = row.discardable ? { discardable: true as const } : {};
  if (row.state === 'unknown') return { state: 'unknown', resendable: row.resendable === true, ...discardable, failure: row.failure };
  if (lifeHoldIsFailure(hold) && (row.state === 'queued' || row.state === 'dispatching')) return { state: 'awaiting-choice', ...(row.returnable ? { returnable: true as const } : {}) };
  if (row.state === 'failed') return { state: 'failed', resendable: row.resendable === true, ...discardable, failure: row.failure ?? '' };
  return { state: 'receiving' };
}

/** Inputs held by a failed start stay queued until the person retries. Sign-out is not a send failure. */
export function lifeHoldIsFailure(hold: LifeView['hold']): boolean {
  return hold === 'start-failed' || hold === 'effect-fault';
}

/** The session is starting, or is about to for a row it can start for. Held (a stop, sign-out, failure) is not starting. */
export function lifeIsStarting(view: Pick<LifeView, 'kind' | 'hold'> & { pending: Pick<LifeView['pending'], 'count'> }): boolean {
  return view.kind === 'starting' || (view.kind === 'dormant' && view.hold === null && view.pending.count > 0);
}

/** The host runs, starts and stops nothing for the session: no turn of it is on its way. */
export function lifeAtRest(view: Pick<LifeView, 'kind'>): boolean {
  return view.kind === 'dormant' || view.kind === 'failed' || view.kind === 'archived';
}

/**
 * The word for where a start is (or failed): the seven stages and the engine's own steps fold into four. null = `platform`,
 * which is said as connecting to the model service. The words only move forward through a start: the engine is checked
 * until the channel's own step says it is starting (the host's `process` stage and a channel that reported no step yet
 * have not started it), then the session opens.
 */
export function startWordOf(at: StageName, step?: AcpStartStage | null): StartWord | null {
  switch (at) {
    case 'identity': case 'workspace': case 'capabilities': return 'prepare';
    case 'platform': return null;
    case 'cli': case 'process': return 'engine-check';
    case 'channel': switch (step) {
      case 'starting-engine': return 'engine';
      case 'opening-session': return 'session';
      default: return 'engine-check';
    }
  }
}

/**
 * The one start phase every surface (desktop chat, phone, the loading overlay) draws for a starting session. The platform
 * stage is the model-access request (ticket), said as connecting so a slow or stuck one is visible and stoppable;
 * otherwise starting or restoring with the word for its step. undefined = not starting.
 */
export function startPhase(view: LifeView | null): StartPhase | undefined {
  if (view === null || !lifeIsStarting(view)) return undefined;
  const head = view.resumes ? 'restoring' : 'starting';
  if (!view.stage) return head;
  const word = startWordOf(view.stage.at, view.stage.step?.at);
  return word === null ? 'connecting' : `${head}:${word}`;
}

/** What the agent status feed carries of a session's LifeView (the chat-page pill). */
export type LifeStatus = Pick<LifeView, 'kind' | 'stage' | 'resumes' | 'processExited' | 'awaitsPerson'>;

/**
 * The one composition of a session-life session's status (session_get, session_peers, the pill): its lifecycle answers
 * first (archived, starting, failed), otherwise the activity the status writer recorded. A failure that waits for its
 * person is what the writer says of it: an error until the person stops it, then stopped (idle).
 */
export function displayStatus(life: Pick<LifeStatus, 'kind' | 'processExited' | 'resumes' | 'awaitsPerson'>, activity: AgentStatus | null): AgentStatus | 'starting' | 'archived' | 'offline' | null {
  switch (life.kind) {
    case 'archived': return 'archived';
    case 'starting': return 'starting';
    case 'failed': return life.awaitsPerson && activity === 'idle' ? 'idle' : 'error';
    // Only the lifecycle owner's observed exit overrides activity. Silence, pending inputs and an
    // unstarted session (including an older host without this fact) are not evidence of an exit.
    // A recorded failure stays: the exit ended the process, not the failure the person has to see.
    // Working before it ever had an engine session (`resumes` is false until it has one) is a session born with its first
    // turn that has not started: it is starting, as its live line says. ❌ Working, then back to starting (gd#2493).
    case 'dormant':
      if (life.processExited === true && activity !== 'error') return 'offline';
      return activity === 'working' && !life.resumes ? 'starting' : activity;
    case 'ready': case 'stopping': return activity;
  }
}

/* A resumed engine need not replay any history. Only the host lifecycle knows which start it is. */
export function agentStartPhase(life: LifeStatus | null, status: AgentStatus | null): AgentStartPhase | null {
  if (!life) return null;
  const shown = displayStatus(life, status);
  if (shown === 'starting') return life.resumes ? 'resuming' : 'starting';
  return life.kind === 'failed' && shown === 'error' ? 'failed' : null;
}

/**
 * A creation turn's message id, the same on the host (its first pending rows) and on the page that created the session
 * (its first message drawn before the host has the row). The first keeps the stable id its creation surface minted (the
 * landed gugu message uses it too).
 */
export function creationMessageId(session: Pick<Session, 'id' | 'initialMessageId'>, index: number): string {
  return index === 0 && session.initialMessageId ? session.initialMessageId : `${session.id}:creation:${index}`;
}
