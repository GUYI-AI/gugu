import { heldRows, hydrateLife, OUTCOME_UNKNOWN, retryBackoffMs, shouldStartAfterOutage, shouldStartOnHydrate, START_RETRIES, step } from '@gugu/core/local/session-life/step';
import { STAGES } from '@gugu/core/local/session-life/types';
import { SessionInputAdmissionError } from '@gugu/core/shared/sessionInputAdmission';
import { isSqliteBusy } from '@gugu/core/shared/sqliteBusy';
import { readMessageQuote } from '@gugu/core/shared/ui/messageQuote';
import { guguCatalogReasonCode } from '@gugu/session-core/session-record/contract';
import { CONTEXT_COMMAND } from '@gugu/session-core/acp/commands';
import { toSerializedError } from '@gugu/session-shared/result';
import { randomUUID } from 'node:crypto';
import type {
  Attempt, Effect, Event, Gen, Hold, InterruptEvent, Life,
  PendingView, Receipt, RunStageEffect, Seq, SerializedError, StageOut, StageResult,
  StageName,
} from '@gugu/core/local/session-life/types';
import type { Logger } from '@gugu/session-shared/logger';
import { CONNECTION_CHANGED } from '../agents/connection-launches';
import type { LifeStatus, LifeView, NativeInputRetryOptions, NativeInputRetryResult } from '@shared/core/sessions/session-life';
import { discardable, isCompact, isContinuation, isInserted, type LegAdapter, type LegStartStep, type PendingRow, type QueuedRevision } from './session-life-adapter';
import type { EnqueuePending } from './session-pending';
import { LifeEvents, UncommittedLifeEvent } from './session-life-events';
import { isInputEcho } from '@gugu/core/local/agent/deliveryIdentity';
import type { HeardInput, HearInput, InHistory, SaidInput } from '@gugu/session-core/session-record';

export interface LifeStore {
  /** resumes: a start would continue the engine's own session (it has a native session id, or forks one), not open a new one. */
  read(sessionId: string): { archived: boolean; hold: Hold | null; resumes: boolean };
  pending(sessionId: string): PendingView;
  row(sessionId: string, seq: Seq): PendingRow;
  /** The rows not yet accepted (the projection's pending items); accepted ones are the transcript's. */
  unaccepted(sessionId: string): readonly PendingRow[];
  /** One transaction: body, queue row and frozen batch membership; a duplicate returns the existing row. */
  enqueue(input: EnqueuePending): { inserted: boolean; seq: Seq; state: PendingRow['state'] };
  commit(sessionId: string, effects: readonly Effect[]): void;
  /** Change rows still queued, in one transaction; false when one of them is no longer queued (it already went). */
  reviseQueued(sessionId: string, revision: QueuedRevision): boolean;
  /** Claim only this session's interrupted dispatches (now unknown, never replayed); returns the rows it claimed. */
  claim(sessionId: string): readonly Seq[];
  acceptedUnsettled(sessionId: string): readonly Seq[];
  settleRead(sessionId: string, seq: Seq): void;
  remove(sessionId: string): void;
}

export interface SessionLifePorts {
  /** The persisted sessions boot hydrate walks; a runtime fork is never among them. */
  sessions(): readonly string[];
  /** A persisted session lives in the database store, a runtime fork (side chat) in the memory store. */
  store(sessionId: string): LifeStore;
  adapter(sessionId: string): LegAdapter;
  /** The runtime forks whose life depends on this session; a fork's own parent, or null for a persisted session. */
  forks(sessionId: string): readonly string[];
  parentOf(sessionId: string): string | null;
  /** Hydrate and receipt recovery require the canonical binding to name this account (unknown owner = false). */
  ownedBy(sessionId: string, userId: string): Promise<boolean>;
  markRead(row: PendingRow): Promise<void>;
  reportFailure(rows: readonly PendingRow[], cause: SerializedError): Promise<void>;
  /** A person let a settled row go: its sources are settled first, so no pull hands them over again. */
  letGo(row: PendingRow): Promise<void>;
  /** Which of these the session's history holds (@@@one-echo-judgement). It never starts an executor. */
  hear?(sessionId: string, inputs: readonly HearInput[]): Promise<readonly HeardInput[]>;
  publish(view: LifeView): void;
  removed(sessionId: string): void;
  failed(sessionId: string, error: unknown): void;
  /** Row receipts and lifecycle transitions, one line each, so a message's fate can be read from the host log. */
  logger: Pick<Logger, 'info'>;
  now(): number;
}

export type QueuedDeliveryRecovery =
  | { state: 'waiting' }
  | { state: 'needed' | 'started' | 'blocked'; cause: string };

interface Run {
  readonly gen: Gen;
  readonly abort: AbortController;
  readonly adapter: LegAdapter;
  unlisten: (() => void) | null;
}

interface Entry {
  events: LifeEvents;
  life: Life;
  /**
   * The current attempt was started by a reconfigure and no turn has gone out on it yet: its LifeView reports
   * preserved/replaced. It is news about the gap before the next turn; the next dispatch retires it.
   */
  reconfigured: boolean;
  attempt: number;
  version: number;
  /** Invalidates in-flight recovery intents even when an interrupt returns to the same state. */
  recoveryEpoch: number;
  /** Ephemeral, one-use consent. Restart, account change, stop or replacing the row invalidates it. */
  resendConfirmations: Map<string, ResendConfirmation>;
  busyTurn?: symbol;
  /** A cancellation refusal belongs to this live entry, not to the persisted insert intent. */
  insertCancellations?: Map<string, { turnId: string; retry: boolean }>;
  since: number;
  /** The store's `resumes`, read when the entry is made and again as each run starts (a first start records its native id). */
  resumes: boolean;
  /** What the leg reported of the stage in `since`; cleared whenever the stage changes. */
  step: LegStartStep | null;
  run: Run | null;
  /** What a reconfigure under way will say to carry on the reply it ends, until the person says something instead. */
  continuation?: ReplyContinuation;
  /** IO ownership only. Life, not this promise, answers whether a session can accept a message. */
  effects: Promise<void>;
}

type ReplyContinuation = Readonly<{ text: string; messageId: string }>;

interface ResendConfirmation {
  token: string;
  account: string;
  recoveryEpoch: number;
  seq: Seq;
}

interface RecoveryScope {
  account: string | null;
  recoveryEpoch: number;
  observed: Entry | undefined;
}

function same(a: Gen, b: Gen): boolean { return a.attempt === b.attempt; }
/** A creation's start (its run `gen`, once seen) read from `life`: bound, ended, its identity's failure, or null meanwhile. */
function startIdentity(life: Life, gen: Gen | null): 'bound' | 'ended' | Error | null {
  if (life.kind === 'starting' || life.kind === 'ready') {
    if (life.gen !== gen) return 'ended';
    return life.kind === 'ready' || life.progress.at !== 'identity' ? 'bound' : null;
  }
  if (life.kind === 'failed') return life.hold.reason === 'start-failed' && life.hold.stage !== 'identity' ? 'bound'
    : Object.assign(new Error(life.hold.cause.message), { name: life.hold.cause.name, cause: life.hold.cause });
  // The creation's start may not be applied yet; a stopping run settles in what it stops into.
  return life.kind === 'stopping' || life.kind === 'dormant' && life.hold === null && gen === null ? null : 'ended';
}
function terminal(life: Life): boolean { return life.kind === 'dormant' || life.kind === 'failed' || life.kind === 'archived'; }
/**
 * A failed or unknown row is settled: nothing sends it again and its source already heard the outcome. A person may let it
 * go; a first turn stays out (the run needs it). An inbox batch is let go too, ❌ kept for good: its sources were told it
 * failed, so only its resend stays out (`resendable`), and the row has no other way to leave.
 */
function settledByHand(row: PendingRow): boolean {
  return (row.state === 'failed' || row.state === 'unknown') && row.turn.kind === 'prompt';
}
/** A failed row never reached the provider, so a person may send it again; an inbox batch's sources already heard it failed. */
function resendableFailure(row: PendingRow): boolean {
  return row.state === 'failed' && settledByHand(row) && row.kind !== 'inbox-batch';
}

function claimResendConfirmation(scope: RecoveryScope, messageId: string, options: NativeInputRetryOptions): ResendConfirmation | undefined {
  if (options.confirmation === undefined) return undefined;
  const { observed, account, recoveryEpoch } = scope;
  const confirmation = observed?.resendConfirmations.get(messageId);
  if (!confirmation || confirmation.token !== options.confirmation || confirmation.account !== account
    || confirmation.recoveryEpoch !== recoveryEpoch) {
    throw new Error('The resend confirmation expired; check this message again');
  }
  // Claim before any await: a second click cannot reuse the same consent.
  observed!.resendConfirmations.delete(messageId);
  return confirmation;
}

/** What the session's history is asked about: a row that came to nothing, as far as the host knows. */
function notTaken(row: PendingRow): boolean {
  return row.state === 'unknown' || row.state === 'failed';
}

function hearInput(row: PendingRow): HearInput {
  return { id: row.message.id, text: row.message.text, sentAt: row.sentAt };
}

/**
 * The sole session lifecycle owner. Decisions and receipt/hold commits are synchronous;
 * external IO is ordered per session, while interrupts can abort a pending stage immediately.
 */
export class SessionLife {
  private readonly entries = new Map<string, Entry>();
  /** IO of a removed entry still running: a new entry of the same id starts behind it. */
  private readonly draining = new Map<string, Promise<void>>();
  private readonly hearing = new Map<string, Promise<void>>();
  private readonly hearAgain = new Set<string>();
  /**
   * What each session's history says of its rows (`InHistory`), by message id, since it was last opened or read anew: a
   * reading of that history, never stored, so one that is rewound or replaced takes it back. Another map each time.
   */
  private readonly inHistory = new Map<string, Map<string, InHistory>>();
  /** Callers waiting for a run to come up (startAndAwait); each answers true once it has settled. */
  private readonly startWaiters = new Map<string, Set<(life: Life) => boolean>>();
  /**
   * @@@restart-gate Every start that retries a failed start (its backoff ran out, the backend came back, the workspace it
   * failed on mounted) waits here and at most RESTART_CONCURRENCY of them are starting at once on this host. 12-19: the
   * backend came back and eight failed sessions started in the same 1.7 s; all eight called the model at once and got 429.
   */
  private readonly restartWaiting = new Set<string>();
  private readonly restartStarting = new Set<string>();
  /**
   * A failed start's consecutive failures and its next retry (retryBackoffMs), none once START_RETRIES ran out: a start
   * for anything else that fails again does not begin them anew. A run that comes up resets it.
   */
  private readonly startRetries = new Map<string, { failures: number; timer: ReturnType<typeof setTimeout> | null }>();
  private account: string | null = null;
  /** A newly installed owner has not yet resolved its first account transition. */
  private authSettled = false;
  /** The last queued auth transition; null = idle. The only fact saying whether a transition is in progress. */
  private tail: Promise<void> | null = null;
  /** #3884: the host process is quitting; see beginHostQuit. Never reset: the process is ending. */
  private quitting = false;

  constructor(private readonly ports: SessionLifePorts) {}

  /**
   * #3884 The host is quitting (an update install or a quit) and is about to close the MCP endpoints and the runtime an
   * engine needs. From here on nothing starts. A start in flight is held (interrupt sign-out): its rows stay queued and
   * the next host starts it when the same owner signs in (enter → signed-in). Otherwise the
   * engine fails its handshake on an endpoint the quit just closed, and after the restart the session says it could not
   * start. Ready sessions are left to the host's own teardown.
   */
  beginHostQuit(): void {
    if (this.quitting) return;
    this.quitting = true;
    for (const [sessionId, entry] of this.entries) if (entry.life.kind === 'starting') this.holdForNextHost(sessionId);
  }

  private holdForNextHost(sessionId: string): void {
    const ownerUserId = this.account;
    if (ownerUserId !== null) this.send(sessionId, { k: 'interrupt', reason: 'sign-out', ownerUserId });
  }

  /** A host-owned input keeps its signed-in owner across asynchronous preparation and routing. */
  inputOwnerFence(ownerUserId: string): () => void {
    const assert = () => {
      if (!ownerUserId || this.account !== ownerUserId || this.tail !== null) {
        throw Object.assign(new Error('The original attachment input owner is no longer active'), { code: 'attachment_creation_unverified' });
      }
    };
    assert();
    return assert;
  }

  private entry(sessionId: string): Entry {
    const existing = this.entries.get(sessionId);
    if (existing) return existing;
    const stored = this.ports.store(sessionId).read(sessionId);
    const entry: Entry = { events: new LifeEvents(event => this.apply(sessionId, entry, event),
      () => this.entries.get(sessionId) === entry, error => this.ports.failed(sessionId, error)),
      life: hydrateLife(stored), resumes: stored.resumes, reconfigured: false, attempt: 0,
      version: 0, recoveryEpoch: 0, resendConfirmations: new Map(), since: this.ports.now(), step: null, run: null, effects: this.draining.get(sessionId) ?? Promise.resolve() };
    this.entries.set(sessionId, entry);
    return entry;
  }

  signIn(userId: string): Promise<void> {
    return this.transition(() => this.enter(userId));
  }

  /**
   * The account's credentials under these sessions change (a subscription switch, v3.2). They are held (interrupt
   * sign-out, so no settle restarts one on the old credentials), `swap` runs once all are down, then the same account
   * signs back in — a session with a queued head starts on the new credentials (row 14).
   */
  rotate(sessionIds: readonly string[], swap: () => Promise<void>): Promise<void> {
    return this.transition(async () => {
      const ownerUserId = this.account;
      if (ownerUserId === null) throw new Error('Sign in before switching the credentials under a session');
      for (const sessionId of sessionIds) this.send(sessionId, { k: 'interrupt', reason: 'sign-out', ownerUserId });
      try {
        for (const sessionId of sessionIds) {
          const entry = this.entries.get(sessionId);
          if (!entry) throw new Error(`Session ${sessionId} has no lifecycle entry`);
          await this.drain(entry);
          if (!terminal(entry.life)) throw new Error(`Session ${sessionId} did not stop for the credential switch`);
        }
        await swap();
      } finally {
        for (const sessionId of sessionIds) if (this.entries.has(sessionId)) this.send(sessionId, { k: 'signed-in', userId: ownerUserId });
      }
    });
  }

  private transition(run: () => Promise<void>): Promise<void> {
    // Idle: run now, so a credential switch's interrupts are sent before the caller goes on.
    const next = this.tail ? this.tail.then(run) : run();
    const tail: Promise<void> = next.catch(() => undefined).then(() => {
      this.authSettled = true;
      if (this.tail === tail) this.tail = null;
    });
    this.tail = tail;
    return next;
  }

  private async enter(userId: string): Promise<void> {
    if (this.account === userId) return;
    // A change of account ends the process: a second account never enters this one.
    if (this.account !== null) throw new Error('This process already serves another account');
    this.account = userId;
    for (const sessionId of this.ports.sessions()) {
      // v3.1 #8: only boot hydrate filters by owner; old rows of unknown or foreign bindings stay put.
      if (!await this.ports.ownedBy(sessionId, userId)) continue;
      const unknown = this.ports.store(sessionId).claim(sessionId);
      for (const seq of unknown) this.logReceipt(sessionId, seq, { state: 'unknown' });
      // Rows an earlier run left mid-dispatch: unknown outcome, reported to their sources once (like an exit's).
      if (unknown.length) void this.ports.reportFailure(unknown.map(seq => this.ports.store(sessionId).row(sessionId, seq)), OUTCOME_UNKNOWN)
        .catch((error: unknown) => this.ports.failed(sessionId, error));
      const entry = this.entry(sessionId);
      if (entry.life.kind === 'dormant' && entry.life.hold?.reason === 'sign-out') {
        this.send(sessionId, { k: 'signed-in', userId });
      } else if (shouldStartOnHydrate(entry.life, this.ports.store(sessionId).pending(sessionId))) {
        this.send(sessionId, { k: 'start', origin: 'retry' });
      } else this.publish(sessionId, entry);
      for (const seq of this.ports.store(sessionId).acceptedUnsettled(sessionId)) this.reconcileRead(sessionId, seq);
      // Those left unknown earlier are heard when the session is opened: ❌ every session's record read at every boot.
      if (unknown.length) void this.hear(sessionId);
    }
  }

  /**
   * The only way into the queue. A live insert comes from this account's own input or reader, so it delivers
   * (v3.1 #8). A duplicate never starts anything: an accepted one retries its failed read marker, and a queued
   * one re-delivers only into ready{free}, the one state where a head must be pumped (invariant 3).
   */
  enqueue(input: EnqueuePending): { seq: Seq; state: PendingRow['state'] } {
    const result = this.insert(this.waiting(input));
    const sessionId = input.sessionId;
    if (result.inserted) {
      if (input.delivery?.origin === 'manual') this.dropContinuation(sessionId);
      const before = this.entries.get(sessionId)?.version;
      this.deliver(sessionId, result.seq);
      // A new row is part of the projection whatever the state did with it (a failed or busy session keeps it queued
      // without a transition): the page's pending items follow the queue, not only state changes.
      const entry = this.entries.get(sessionId);
      if (entry && entry.version === before) this.publish(sessionId, entry);
    }
    else if (result.state === 'accepted') this.reconcileRead(sessionId, result.seq);
    else if (result.state === 'queued') {
      const life = this.entries.get(sessionId)?.life;
      if (life?.kind === 'ready' && life.admission.kind === 'free') this.send(sessionId, { k: 'deliver', seq: result.seq });
    }
    return { seq: result.seq, state: result.state };
  }

  /** A reader-rejected item stays visible as failed and never enters provider admission. */
  rejectInbox(input: Extract<EnqueuePending, { kind: 'inbox-batch' }>, cause: unknown): void {
    this.insert({ ...input, failure: toSerializedError(cause) });
    this.publish(input.sessionId, this.entry(input.sessionId));
  }

  /** The person's message sent while the agent works, or behind messages it has not taken yet (a first message while the
   * agent starts, others waiting), waits in the queue above the composer (not inserted: that one goes now). `/compact` waits there however it was sent, and so
   * does what is sent after it; `/clear` is refused, so it never clears what is still being done. Read here, at the moment the host takes it. */
  private waiting(input: EnqueuePending): EnqueuePending {
    // The person's own message, whatever row kind its path writes (a side fork's `ordinary`, a session's `session-direct`).
    if (input.delivery?.origin !== 'manual') return input;
    const command = CONTEXT_COMMAND.exec(input.text)?.[1];
    const life = this.entries.get(input.sessionId)?.life;
    const store = this.ports.store(input.sessionId);
    const open = store.unaccepted(input.sessionId);
    const held = life ? heldRows(life, store.pending(input.sessionId)) : [];
    const afterCompact = open.some(row => row.state === 'queued' && isCompact(row) && !held.includes(row.seq));
    if (input.delivery.steerIfBusy && !command && !afterCompact) return input;
    const working = life?.kind === 'ready' && (life.agent === 'busy' || life.admission.kind === 'awaiting');
    const behind = open.some(row => row.state === 'queued' || row.state === 'dispatching');
    if (!working && !behind) return input;
    if (command === 'clear') throw new SessionInputAdmissionError('The agent is still working. Send /clear when it has finished.', 'rejected', 'session_busy');
    return { ...input, delivery: { ...input.delivery, waits: true } };
  }

  private insert(input: Parameters<LifeStore['enqueue']>[0]): ReturnType<LifeStore['enqueue']> {
    const result = this.ports.store(input.sessionId).enqueue(input);
    if (result.inserted) {
      const row = this.ports.store(input.sessionId).row(input.sessionId, result.seq);
      this.logReceipt(input.sessionId, result.seq, row.failure ? { state: 'failed', cause: row.failure } : { state: 'queued' });
    }
    return result;
  }

  private logReceipt(sessionId: string, seq: Seq, receipt: Receipt): void {
    const row = this.ports.store(sessionId).row(sessionId, seq);
    this.ports.logger.info('session-life: receipt', { sessionId, seq, messageId: row.message.id, sourceMessageIds: row.sources.map(source => source.row.id), receipt });
  }

  private deliver(sessionId: string, seq: Seq): void {
    const refused = this.account === null ? 'no account is signed in'
      : this.quitting ? 'the app is quitting' : null;
    if (refused) {
      // The row stays queued; a later sign-in of its owner or an explicit start consumes it.
      this.ports.failed(sessionId, new Error(`Delivery of pending ${seq} held: ${refused}`));
      return;
    }
    this.send(sessionId, { k: 'deliver', seq });
  }

  /** Explicit user intent may enter identity to establish a previously unresolved binding. */
  start(sessionId: string, origin: 'user-open' | 'retry' | 'reconfigure' = 'user-open'): void {
    if (this.account === null) throw new Error('Sign in before starting this session');
    if (this.quitting) throw new Error('The app is quitting; this session starts after the restart');
    // A page remount or a delivery wake isn't permission to replace a legacy terminal, even after Stop killed it.
    const { life } = this.entry(sessionId);
    if (origin === 'user-open' && life.kind === 'failed' && life.hold.reason === 'start-failed'
      && life.hold.awaitsPerson && life.hold.cause.message === guguCatalogReasonCode('previous-terminal')) {
      throw new Error(life.hold.cause.message);
    }
    this.send(sessionId, { k: 'start', origin });
  }

  /**
   * Start this session for a caller that needs the run up before it goes on (a terminal page attaching to its process):
   * resolves once its engine is up — only the delivery channel left to come up, or ready — and rejects with the leg's
   * cause once it fails, or once it rests or is archived without coming up. A terminal opens on its process; it does not
   * wait for the harness to take messages (a host without delivery never has that channel).
   */
  startAndAwait(sessionId: string, origin: 'user-open' | 'retry' | 'reconfigure' = 'user-open'): Promise<void> {
    return new Promise((resolve, reject) => {
      let started = false;
      const settle = (life: Life): boolean => {
        if (life.kind === 'starting' && life.progress.at === 'channel' || life.kind === 'ready') { resolve(); return true; }
        if (life.kind === 'starting' || life.kind === 'stopping') { started = true; return false; }
        if (life.kind === 'failed') {
          reject(Object.assign(new Error(life.hold.cause.message), { name: life.hold.cause.name, cause: life.hold.cause }));
          return true;
        }
        if (life.kind === 'archived') { reject(new Error('The session is archived')); return true; }
        if (!started) return false;
        reject(new Error('The session stopped before it started'));
        return true;
      };
      const waiters = this.startWaiters.get(sessionId) ?? this.startWaiters.set(sessionId, new Set()).get(sessionId)!;
      waiters.add(settle);
      try {
        this.start(sessionId, origin);
      } catch (error) {
        waiters.delete(settle);
        reject(error);
        return;
      }
      // A start that changed nothing publishes nothing: a run already up answers now, an archived session never starts.
      // A failure still showing here is the one this start is clearing (a busy database replays the start), not its answer.
      const life = this.entry(sessionId).life;
      if (life.kind === 'ready' || life.kind === 'archived' || life.kind === 'starting' || life.kind === 'stopping') {
        if (settle(life)) waiters.delete(settle);
      }
    });
  }

  /** Starts a session that never started (dormant, held by nothing); a stopped or failed one is left for its person. */
  startIfNeverHeld(sessionId: string): void {
    const { life } = this.entry(sessionId);
    if (life.kind === 'dormant' && life.hold === null) this.start(sessionId);
  }

  /** Opened before a creation's start: its first run passes identity ('bound'), ends ('ended') or fails it (rejects). */
  awaitStartIdentity(sessionId: string): { outcome: Promise<'bound' | 'ended'>; cancel: () => void } {
    let settle!: (life: Life) => boolean;
    const outcome = new Promise<'bound' | 'ended'>((resolve, reject) => {
      let gen: Gen | null = null;
      settle = (life) => {
        if (life.kind === 'starting' || life.kind === 'ready') gen ??= life.gen;
        const outcome = startIdentity(life, gen);
        if (outcome instanceof Error) reject(outcome); else if (outcome) resolve(outcome);
        return outcome !== null;
      };
    });
    if (!settle(this.entry(sessionId).life)) (this.startWaiters.get(sessionId) ?? this.startWaiters.set(sessionId, new Set()).get(sessionId)!).add(settle);
    return { outcome, cancel: () => this.settleStartWaiters(sessionId, null, settle) };
  }

  /** The backend is back: every session a start failure left holding rows starts again; `before` runs first for each. */
  startAfterOutage(before: (sessionId: string) => void): readonly string[] {
    const started: string[] = [];
    for (const sessionId of this.entries.keys()) {
      if (!this.mayRestart(sessionId)) continue;
      before(sessionId);
      this.restartFailedStart(sessionId);
      started.push(sessionId);
    }
    return started;
  }

  /** What one session's start failed for at `stage` is there again (its workspace mounts): it starts again, as after an outage. */
  startAfterRepair(sessionId: string, stage: StageName): boolean {
    const { life } = this.entry(sessionId);
    if (life.kind !== 'failed' || life.hold.reason !== 'start-failed' || life.hold.stage !== stage) return false;
    if (!this.mayRestart(sessionId)) return false;
    this.restartFailedStart(sessionId);
    return true;
  }

  private mayRestart(sessionId: string): boolean {
    if (this.account === null || this.quitting) return false;
    const entry = this.entries.get(sessionId);
    return !!entry && shouldStartAfterOutage(entry.life, this.ports.store(sessionId).pending(sessionId));
  }

  /** The one way a failed start starts again: through the restart gate, in the order asked. */
  private restartFailedStart(sessionId: string): void {
    const retry = this.startRetries.get(sessionId);
    if (retry?.timer) clearTimeout(retry.timer);
    this.restartWaiting.add(sessionId);
    this.pumpRestarts();
  }

  private pumpRestarts(): void {
    for (const sessionId of this.restartWaiting) {
      if (this.restartStarting.size >= RESTART_CONCURRENCY) return;
      this.restartWaiting.delete(sessionId);
      // Asked while it failed; by its turn it may have started some other way, been stopped or signed out.
      if (!this.mayRestart(sessionId)) continue;
      this.ports.logger.info('session-life: restarting a failed start', { sessionId, starting: this.restartStarting.size, waiting: this.restartWaiting.size });
      this.send(sessionId, { k: 'start', origin: 'retry' });
      if (this.entries.get(sessionId)?.life.kind === 'starting') this.restartStarting.add(sessionId);
    }
  }

  /** A start failed for a passing reason and its rows still wait: start it again after its backoff, START_RETRIES times. */
  private scheduleStartRetry(sessionId: string): void {
    const previous = this.startRetries.get(sessionId);
    if (previous?.timer) clearTimeout(previous.timer);
    const failures = (previous?.failures ?? 0) + 1;
    if (failures > START_RETRIES) {
      this.startRetries.set(sessionId, { failures, timer: null });
      if (previous?.timer) this.ports.logger.info('session-life: start retries ran out', { sessionId, failures });
      return;
    }
    const delayMs = retryBackoffMs(failures);
    const timer = setTimeout(() => {
      if (this.startRetries.get(sessionId)?.timer === timer && this.mayRestart(sessionId)) this.restartFailedStart(sessionId);
    }, delayMs);
    timer.unref?.();
    this.startRetries.set(sessionId, { failures, timer });
    this.ports.logger.info('session-life: start retry scheduled', { sessionId, failures, delayMs });
  }

  /** A session that came up or went away has no failed start left to retry. */
  private dropStartRetry(sessionId: string): void {
    const retry = this.startRetries.get(sessionId);
    if (retry) { if (retry.timer) clearTimeout(retry.timer); this.startRetries.delete(sessionId); }
  }

  /** After each committed transition: the restart gate's slots and a failed start's retry follow the session's life. */
  private followRestart(sessionId: string, previous: Life, life: Life): void {
    if (life.kind === previous.kind) return;
    if (life.kind === 'ready') this.dropStartRetry(sessionId);
    if (life.kind === 'failed' && this.mayRestart(sessionId)) this.scheduleStartRetry(sessionId);
    if (life.kind !== 'starting' && this.restartStarting.delete(sessionId)) this.pumpRestarts();
  }

  /**
   * A host-owned scheduled delivery may retry its own unadmitted row. Ordinary duplicate enqueues
   * retain their no-restart contract. The caller owns the retry budget; Life owns whether a start
   * is safe. Never replay an accepted, dispatching, unknown or rejected input, or cross a stop.
   */
  recoverQueuedDelivery(sessionId: string, messageId: string, allowStart: boolean): QueuedDeliveryRecovery {
    const store = this.ports.store(sessionId);
    const row = store.unaccepted(sessionId).find(item => item.message.id === messageId);
    if (row?.state !== 'queued') return { state: 'waiting' };
    // The scheduler may bootstrap before the host restores its account or finishes hydration.
    // This is pending initialization, not a terminal sign-out or a recovery reservation.
    if (!this.authSettled || this.tail !== null) return { state: 'waiting' };
    // #3884 The row stays queued for the next host, so this is no reason to spend a reservation or give up.
    if (this.quitting) return { state: 'waiting' };
    const entry = this.entry(sessionId);
    const life = entry.life;
    if (life.kind === 'starting' || life.kind === 'stopping' || life.kind === 'ready') return { state: 'waiting' };
    const cause = life.kind === 'failed' ? life.hold.cause.message
      : life.kind === 'archived' ? 'The session is archived'
      : life.hold ? `The session is held: ${life.hold.reason}` : 'The pending session has no active runtime';
    if (this.account === null) return { state: 'blocked', cause: 'The session is signed out' };
    const mayRecover = shouldStartAfterOutage(life, store.pending(sessionId))
      || (life.kind === 'dormant' && life.hold === null && shouldStartOnHydrate(life, store.pending(sessionId)));
    if (!mayRecover) {
      return { state: 'blocked', cause };
    }
    if (!allowStart) return { state: 'needed', cause };
    this.send(sessionId, { k: 'start', origin: 'retry' });
    return { state: 'started', cause };
  }

  /**
   * @@@reconfigure-in-one-stop - the session is `stopping` from this call until `record` has written the new settings, so
   * nothing waiting is sent to the engine that is going away, or on half-written settings. `endReply` ends the running
   * reply before the engine stops, and says whether it was cut short: then `continueWith` goes ahead of what waits.
   * However this ends, the stop settles as every stop does, and what waits starts the session again. Stopped by the
   * person meanwhile, it stays stopped.
   */
  async reconfigure(sessionId: string, { endReply, record, continueWith }: {
    endReply: () => Promise<boolean>; record: () => Promise<void>; continueWith?: ReplyContinuation;
  }): Promise<void> {
    const entry = this.entry(sessionId);
    const heldBefore = this.read(sessionId).hold === 'user-stop';
    if (continueWith) entry.continuation = continueWith;
    const ended = this.chain(sessionId, entry, endReply);
    this.send(sessionId, { k: 'interrupt', reason: 'reconfigure' });
    await this.chain(sessionId, entry, async () => {
      try {
        const cut = await ended;
        await record();
        if (cut && entry.continuation) this.enqueue({ sessionId, ...entry.continuation, kind: 'ordinary', turn: { kind: 'prompt', origin: 'manual', continues: true } });
      } finally { entry.continuation = undefined; }
    });
    if (heldBefore || this.read(sessionId).hold !== 'user-stop') this.start(sessionId, 'reconfigure');
  }

  /** The person's stop, or a message of theirs, takes the place of the line that would carry on their cut reply. */
  private dropContinuation(sessionId: string): void {
    const entry = this.entries.get(sessionId);
    if (entry) entry.continuation = undefined;
    for (const row of this.ports.store(sessionId).unaccepted(sessionId)) {
      if (row.state === 'queued' && isContinuation(row)) this.send(sessionId, { k: 'discard-row', seq: row.seq });
    }
  }

  interrupt(sessionId: string, event: InterruptEvent): Promise<void> {
    const entry = this.entry(sessionId);
    if (event.reason === 'user-stop') this.dropContinuation(sessionId);
    this.send(sessionId, event);
    return this.drain(entry); // the entry, not the id: a delete removes it from the map before its IO ends
  }

  /**
   * The session's workspace is torn down (the app quits, its project closes): what runs stops, and stays stopped until its
   * person starts it again. A failed start runs nothing, and its failure is not theirs: it stays as it is, so the
   * next message starts the session.
   */
  async stopForTeardown(sessionId: string): Promise<void> {
    if (this.entry(sessionId).life.kind !== 'failed') await this.interrupt(sessionId, { k: 'interrupt', reason: 'user-stop' });
  }

  /** A person discards their own message they stopped before it went, or a settled one: it is gone, and nothing sends it later. */
  async discardRow(sessionId: string, messageId: string): Promise<void> {
    const row = this.ports.store(sessionId).unaccepted(sessionId).find(item => item.message.id === messageId);
    if (!row) throw new Error(`Session ${sessionId} holds no pending row for ${messageId}`);
    // Settled rows are outside the reducer's queue, so the owner removes them directly (as `heard` settles them).
    if (settledByHand(row)) {
      // Deleting the row drops the source membership that kept its sources from being handed over again: settle them first.
      if (row.sources.length) await this.ports.letGo(row);
      this.ports.store(sessionId).commit(sessionId, [{ e: 'delete-row', seq: row.seq }]);
      this.publish(sessionId, this.entry(sessionId));
      return;
    }
    if (!discardable(row)) throw new Error(`Pending ${row.seq} of session ${sessionId} cannot be discarded`);
    this.send(sessionId, { k: 'discard-row', seq: row.seq });
  }

  /** The person changes their own waiting messages. Insert sends one now (a stopped session starts for it); on a running
   * session any change lets the queue go on (an edit that ended, an order with a new head). false: one already went. */
  reviseQueued(sessionId: string, revision: QueuedRevision): boolean {
    const store = this.ports.store(sessionId);
    const ids = revision.kind === 'order' ? revision.messageIds : [revision.messageId];
    const rows = store.unaccepted(sessionId).filter(row => ids.includes(row.message.id));
    if (rows.some(row => !discardable(row))) throw new Error(`Session ${sessionId}: only the person's own waiting messages change`);
    if (!store.reviseQueued(sessionId, revision)) return false;
    if (revision.kind === 'insert') this.dropContinuation(sessionId);
    const entry = this.entry(sessionId);
    const before = entry.version;
    // While a stop is still settling a delivery is kept, not sent: insert asks it to start again once stopped instead.
    if (revision.kind === 'insert' && entry.life.kind === 'stopping') this.send(sessionId, { k: 'start', origin: 'user-open' });
    else if (revision.kind === 'insert' || entry.life.kind === 'ready') this.send(sessionId, { k: 'deliver', seq: rows[0]!.seq });
    if (entry.version === before) this.publish(sessionId, entry);
    return true;
  }

  /**
   * A person's explicit resend preserves the original row and frozen source membership. A failed row never reached the
   * provider and goes at once. An unknown one is looked for in the session's history first: found in the agent's own
   * record it is settled without a dispatch; otherwise it goes only with the person's confirmation, whatever the history
   * says, since no reading of it can prove the agent never took the message.
   */
  async retryUnknownRow(sessionId: string, messageId: string, options: NativeInputRetryOptions = {}): Promise<NativeInputRetryResult> {
    const account = this.account;
    const observed = this.entries.get(sessionId), recoveryEpoch = observed?.recoveryEpoch ?? 0;
    const scope = { account, recoveryEpoch, observed };
    const confirmation = claimResendConfirmation(scope, messageId, options);
    if (!account || !await this.ports.ownedBy(sessionId, account) || this.account !== account) throw new Error('This account cannot resend this input');
    const entry = this.entry(sessionId);
    const allowed = () => this.recoveryEntryMatches(sessionId, entry, scope);
    if (!allowed()) throw new Error('This session cannot resend an input now');

    const store = this.ports.store(sessionId);
    const row = store.unaccepted(sessionId).find(item => item.message.id === messageId);
    if (!row || !(row.state === 'unknown' || resendableFailure(row))) return { kind: 'done' };
    if (confirmation && (confirmation.seq !== row.seq || row.state !== 'unknown')) throw new Error('The message changed after resend confirmation');
    if (row.state === 'unknown') {
      const unread = await this.lookFor(sessionId, account, row, allowed);
      // Heard, or another click or a receipt consumed this exact row meanwhile.
      if (!store.unaccepted(sessionId).some(current => current.seq === row.seq && current.state === row.state)) return { kind: 'done' };
      if (!confirmation) {
        if (!options.allowConfirmation) throw unread ? unread.error : new Error('Native delivery cannot be checked: native_input_absent');
        const token = randomUUID();
        entry.resendConfirmations.set(messageId, { token, account, recoveryEpoch, seq: row.seq });
        return { kind: 'confirmation-required', confirmation: token, reason: unread ? 'native_lookup_failed' : 'native_input_absent',
          ...(unread ? { detail: String(unread.error) } : {}) };
      }
    }
    entry.resendConfirmations.delete(messageId);
    this.writeReceipt(sessionId, row.seq, { state: 'queued' });
    this.start(sessionId, 'retry');
    this.deliver(sessionId, row.seq);
    return { kind: 'done' };
  }

  /** Looks for one unknown row in the session's history and writes what it finds; the error when it cannot be read. */
  private async lookFor(sessionId: string, account: string, row: PendingRow, allowed: () => boolean): Promise<{ error: unknown } | null> {
    try {
      const heard = await this.ports.hear?.(sessionId, [hearInput(row)]) ?? [];
      if (!await this.ports.ownedBy(sessionId, account) || !allowed()) throw new Error('The session changed while checking delivery');
      this.heard(sessionId, heard);
      return null;
    } catch (error) {
      if (!allowed()) throw error;
      return { error };
    }
  }

  private recoveryEntryMatches(sessionId: string, entry: Entry, scope: RecoveryScope): boolean {
    return (!scope.observed || scope.observed === entry) && this.account === scope.account
      && this.entries.get(sessionId) === entry && entry.recoveryEpoch === scope.recoveryEpoch
      && entry.life.kind !== 'archived' && entry.life.kind !== 'stopping'
      && !((entry.life.kind === 'dormant' || entry.life.kind === 'failed') && entry.life.hold?.reason === 'sign-out');
  }

  /** A settled row's receipt changed outside the reducer's queue: written, then shown. */
  private writeReceipt(sessionId: string, seq: Seq, receipt: Receipt): void {
    this.ports.store(sessionId).commit(sessionId, [{ e: 'write-receipt', seq, receipt, ...(receipt.state === 'queued' ? { resentAt: new Date().toISOString() } : {}) }]);
    this.logReceipt(sessionId, seq, receipt);
    // Sent again, it is asked about again if that comes to nothing too.
    this.inHistory.get(sessionId)?.delete(this.ports.store(sessionId).row(sessionId, seq).message.id);
    this.publish(sessionId, this.entry(sessionId));
  }

  /**
   * The session's history opened, or is read anew: nothing said of it before holds, and until it was looked through none
   * of the rows it may show is drawn beside it. Said before this returns, so its first page is drawn by it.
   */
  historyOpened(sessionId: string): Promise<void> {
    const rows = this.ports.store(sessionId).unaccepted(sessionId).filter(notTaken);
    this.inHistory.set(sessionId, new Map(rows.map(row => [row.message.id, 'unread'])));
    if (rows.length) this.publish(sessionId, this.entry(sessionId));
    return this.hear(sessionId);
  }

  /** The history was looked through, or cannot be: a row it was not found to show is drawn on its own. */
  private historyRead(sessionId: string): void {
    const said = this.inHistory.get(sessionId);
    const unread = [...said ?? []].filter(([, one]) => one === 'unread');
    if (!unread.length) return;
    for (const [id] of unread) said!.delete(id);
    this.publish(sessionId, this.entry(sessionId));
  }

  /**
   * Looks for the rows whose outcome is not known in the session's history: when one becomes so, and when the history
   * opens (`historyOpened`). What is written meanwhile arrives by itself (`said`). Never resends.
   */
  hear(sessionId: string): Promise<void> {
    const under = this.hearing.get(sessionId);
    if (under) { this.hearAgain.add(sessionId); return under; }
    const operation = this.hearRows(sessionId)
      .catch((error: unknown) => this.ports.failed(sessionId, error))
      .then(() => {
        this.hearing.delete(sessionId);
        if (this.hearAgain.delete(sessionId)) return this.hear(sessionId);
        this.historyRead(sessionId);
      })
      .catch((error: unknown) => {
        this.ports.failed(sessionId, error);
      });
    this.hearing.set(sessionId, operation);
    return operation;
  }

  private async hearRows(sessionId: string): Promise<void> {
    const { account } = this;
    if (!this.ports.hear || account === null) return;
    const rows = this.ports.store(sessionId).unaccepted(sessionId).filter(row => notTaken(row) && this.inHistory.get(sessionId)?.get(row.message.id) !== 'shown');
    if (!rows.length || !await this.ports.ownedBy(sessionId, account)) return;
    const heard = await this.ports.hear(sessionId, rows.map(hearInput));
    // Asked again meanwhile, maybe of a history read anew: that answer is the one.
    if (!this.hearAgain.has(sessionId)) this.heard(sessionId, heard);
  }

  /** Messages the session's history was just read to hold, and those a revert took out of it (`SessionTimeline.onSaid`). */
  said(sessionId: string, said: readonly SaidInput[], unsaid: readonly SaidInput[] = []): void {
    const rows = this.ports.store(sessionId).unaccepted(sessionId).filter(notTaken);
    this.heard(sessionId, rows.flatMap((row): HeardInput[] => {
      const echoes = said.filter(echo => isInputEcho(row.message, echo));
      const echo = echoes.find(one => one.native) ?? echoes[0];
      return echo ? [{ id: row.message.id, turn: echo.turn, nativeReceiptId: echo.native ? echo.id : null }] : [];
    }));
    // Another turn may still show one: it is looked for again.
    const history = this.inHistory.get(sessionId);
    const gone = rows.filter(row => history?.get(row.message.id) === 'shown' && unsaid.some(echo => isInputEcho(row.message, echo)));
    for (const row of gone) history!.set(row.message.id, 'unread');
    if (gone.length) void this.hear(sessionId);
  }

  /**
   * @@@one-echo-judgement - the answer is written here, once: the agent's own record holds an unknown input, so it was
   * accepted; or a turn shows a row, so it is drawn there and nowhere else, and the row stays: whether the agent has it is
   * not known, and the person can send it again or let it go.
   */
  private heard(sessionId: string, heard: readonly HeardInput[]): void {
    if (this.account === null || !heard.length) return;
    const store = this.ports.store(sessionId);
    for (const row of store.unaccepted(sessionId)) {
      const found = heard.find(one => one.id === row.message.id);
      if (!found) continue;
      if (row.state === 'unknown' && found.nativeReceiptId !== null) {
        this.entries.get(sessionId)?.resendConfirmations.delete(row.message.id);
        this.writeReceipt(sessionId, row.seq, { state: 'accepted', nativeReceiptId: found.nativeReceiptId });
        this.reconcileRead(sessionId, row.seq);
      } else if (notTaken(row) && found.turn !== null && this.inHistory.get(sessionId)?.get(row.message.id) !== 'shown') {
        this.inHistory.set(sessionId, (this.inHistory.get(sessionId) ?? new Map()).set(row.message.id, 'shown'));
        this.publish(sessionId, this.entry(sessionId));
      }
    }
  }

  /** Validate before the host unarchives; publish only after its transaction commits. */
  async restore(sessionId: string, commit: (commitLife: () => void) => void = commitLife => commitLife()): Promise<void> {
    const entry = this.entry(sessionId);
    await this.drain(entry);
    if (this.entries.get(sessionId) !== entry) throw new Error('Session lifecycle changed before restore');
    this.apply(sessionId, entry, { k: 'restore' }, effects => {
      commit(() => this.ports.store(sessionId).commit(sessionId, effects));
    });
  }
  read(sessionId: string): LifeView { return this.view(sessionId, this.known(sessionId)); }

  /** Stable only for the current busy interval, across admissions but never across idle or teardown. */
  busyTurn(sessionId: string): symbol | undefined {
    const entry = this.entries.get(sessionId);
    if (entry?.life.kind !== 'ready' || entry.life.agent !== 'busy') return;
    return entry.busyTurn ??= Symbol();
  }

  /** The live agent takes a person's message mid-reply (its admitted channel's declared timing): an insert goes into the
   * running turn. Otherwise an insert waits for idle, and the one asking for it now stops the turn (interrupt and send). */
  takesMidReply(sessionId: string): boolean {
    const life = this.entries.get(sessionId)?.life;
    return life?.kind === 'ready' && life.have.channel.timing === 'next-tool-call';
  }

  /** An insert still waits behind the running turn of an agent that takes nothing mid-reply: stopping that turn makes room
   * for it. Once that turn ended the row has gone (or goes at once), and nothing is in its way. */
  insertWaitsBehindTurn(sessionId: string, messageId: string): boolean {
    const life = this.entries.get(sessionId)?.life;
    return life?.kind === 'ready' && life.agent === 'busy' && life.have.channel.timing !== 'next-tool-call'
      && this.ports.store(sessionId).unaccepted(sessionId).some(row => row.message.id === messageId && row.state === 'queued' && isInserted(row) && !isCompact(row));
  }

  /** Claims the exact old turn's cancellation. Only a confirmed refusal can make it claimable again. */
  beginInsertCancellation(sessionId: string, messageId: string, turnId: string, retry: boolean): ((refused: boolean) => void) | undefined {
    const entry = this.entries.get(sessionId);
    if (!entry || !this.insertWaitsBehindTurn(sessionId, messageId)) return;
    const attempts = entry.insertCancellations ??= new Map<string, { turnId: string; retry: boolean }>();
    const previous = attempts.get(messageId);
    if (retry ? !previous?.retry || previous.turnId !== turnId : previous !== undefined) return;
    const attempted = { turnId, retry: false };
    attempts.set(messageId, attempted);
    if (retry) this.publish(sessionId, entry);
    return refused => {
      if (this.entries.get(sessionId) !== entry || attempts.get(messageId) !== attempted) return;
      attempts.delete(messageId);
      if (!refused || !this.insertWaitsBehindTurn(sessionId, messageId)) return;
      attempts.set(messageId, { turnId, retry: true });
      this.publish(sessionId, entry);
    };
  }

  /** Stop retires insert cancellation attempts before idle; the queued messages themselves still drain at idle. */
  stopTurn(sessionId: string): void {
    this.dropContinuation(sessionId);
    const entry = this.entries.get(sessionId);
    if (entry && retireInsertCancellations(entry)) this.publish(sessionId, entry);
  }

  /** Lifecycle facts only (status feed, session_get): no pending rows read. */
  status(sessionId: string): LifeStatus {
    const entry = this.known(sessionId);
    const { life } = entry;
    return { kind: life.kind, stage: stageOf(entry), resumes: entry.resumes, processExited: life.kind === 'dormant' && life.lastExit?.processExited === true,
      ...(life.kind === 'failed' && life.hold.reason === 'start-failed' && life.hold.awaitsPerson ? { awaitsPerson: true as const } : {}) };
  }

  /** Why its last start failed, while it is held for that; null otherwise. */
  startFailure(sessionId: string): string | null {
    const { life } = this.known(sessionId);
    return life.kind === 'failed' && life.hold.reason === 'start-failed' ? life.hold.cause.message : null;
  }

  private known(sessionId: string): Omit<Entry, 'events'> {
    const existing = this.entries.get(sessionId);
    if (existing) return existing;
    const stored = this.ports.store(sessionId).read(sessionId);
    return { life: hydrateLife(stored), resumes: stored.resumes, reconfigured: false, attempt: 0,
      version: 0, recoveryEpoch: 0, resendConfirmations: new Map(), since: this.ports.now(), step: null, run: null, effects: Promise.resolve() };
  }

  /** Entries whose run holds a process or is building one (starting, ready, stopping); a side chat names its parent. */
  running(): readonly { readonly sessionId: string; readonly parentId: string | null }[] {
    return [...this.entries].filter(([, entry]) => entry.life.kind === 'starting' || entry.life.kind === 'ready' || entry.life.kind === 'stopping')
      .map(([sessionId]) => ({ sessionId, parentId: this.ports.parentOf(sessionId) }));
  }

  quiescent(sessionId: string): Promise<void> {
    const entry = this.entries.get(sessionId);
    return entry ? this.drain(entry) : Promise.resolve();
  }

  /** A stopped history read may not cross a start, even if it stops again before
   * the first page arrives. Keep the entry identity as well as its published
   * version so delete/recreate and a sign-in during the drain cannot pass an ABA check.
   * This deliberately does not read or serialize the pending input projection. */
  async stoppedReadFence(sessionId: string): Promise<(() => boolean) | null> {
    const entry = this.entry(sessionId);
    if (entry.life.kind !== 'dormant') return null;
    const version = entry.version, account = this.account;
    await this.drain(entry);
    if (this.entries.get(sessionId) !== entry || entry.version !== version || this.account !== account
      || entry.life.kind !== 'dormant')
      throw Object.assign(new Error('The stopped session changed while preparing history'), { code: 'scope_changed' });
    return () => this.entries.get(sessionId) === entry && entry.version === version
      && this.account === account && entry.life.kind === 'dormant';
  }

  private async drain(entry: Entry): Promise<void> {
    for (;;) {
      const pending = entry.effects;
      await pending;
      await entry.events.drain();
      if (entry.effects === pending) return;
    }
  }

  private send(sessionId: string, event: Event): void {
    if ('gen' in event && !this.entries.has(sessionId)) return;
    const entry = this.entry(sessionId);
    if (event.k === 'interrupt') entry.recoveryEpoch++;
    entry.events.send(event);
  }

  private apply(sessionId: string, entry: Entry, event: Event,
    persist: (effects: readonly Effect[]) => void = effects => this.ports.store(sessionId).commit(sessionId, effects)): void {
    const previous = entry.life;
    const oldRun = entry.run;
    const next: Gen = { attempt: (entry.attempt + 1) as Attempt };
    const [life, effects] = step(previous, event, this.ports.store(sessionId).pending(sessionId), { next });
    const committed = [...effects, ...effects.flatMap((effect): Effect[] => effect.e === 'dispatch'
      ? [{ e: 'write-receipt', seq: effect.seq, receipt: { state: 'dispatching', attempt: effect.gen.attempt } }] : [])];
    try {
      persist(committed);
    } catch (error) {
      if (isSqliteBusy(error)) throw new UncommittedLifeEvent(error);
      throw error;
    }
    entry.life = life;
    this.followRestart(sessionId, previous, life);
    const busy = life.kind === 'ready' && life.agent === 'busy';
    if (!busy) entry.busyTurn = undefined;
    const retiredRetries = !busy && retireInsertCancellations(entry);
    this.logCommitted(sessionId, event, previous, life, committed);
    this.leaseRun(sessionId, entry, event, life, oldRun, effects);
    for (const effect of effects) if (effect.e === 'abort') oldRun?.abort.abort();
    if (life.kind !== previous.kind || (life.kind === 'starting' && previous.kind === 'starting' && life.progress.at !== previous.progress.at)) {
      entry.since = this.ports.now();
      // A start that failed keeps the step it failed on (through the teardown that leads to failed): the failure line names it.
      const startFailed = life.kind === 'failed' ? life.hold.reason === 'start-failed'
        : life.kind === 'stopping' && life.destination.kind === 'held' && life.destination.hold.reason === 'start-failed';
      if (!startFailed) entry.step = null;
    }
    const removed = effects.some(effect => effect.e === 'remove');
    if (removed) {
      this.settleStartWaiters(sessionId, hydrateLife({ archived: true, hold: null }));
      oldRun?.unlisten?.();
      this.dropStartRetry(sessionId);
      this.ports.store(sessionId).remove(sessionId);
      this.entries.delete(sessionId);
      this.inHistory.delete(sessionId);
      this.ports.removed(sessionId);
      // The internal sealed archived result of delete is never a published projection; its IO still runs below.
    } else if (shouldPublishLife(previous, life, effects, retiredRetries)) this.publish(sessionId, entry);
    this.queueEffects(sessionId, entry, effects, committed, oldRun, removed);
  }

  private logCommitted(sessionId: string, event: Event, previous: Life, life: Life, committed: readonly Effect[]): void {
    // Logged only after the commit accepted them: a stale event's effects never reach the log.
    for (const effect of committed) if (effect.e === 'write-receipt') this.logReceipt(sessionId, effect.seq, effect.receipt);
    if (life.kind !== previous.kind) this.ports.logger.info('session-life: transition', { sessionId, event: event.k, before: previous.kind, after: life.kind,
      ...(event.k === 'exit' ? { exit: event.exit } : {}), ...(life.kind === 'failed' ? { cause: life.hold.cause } : {}) });
  }

  private leaseRun(sessionId: string, entry: Entry, event: Event, life: Life, oldRun: Run | null, effects: readonly Effect[]): void {
    if (life.kind === 'starting' && (!oldRun || !same(life.gen, oldRun.gen))) {
      entry.reconfigured = event.k === 'start' && event.origin === 'reconfigure';
      entry.attempt += 1;
      entry.resumes = this.ports.store(sessionId).read(sessionId).resumes;
      if (this.account === null) throw new Error('Session start has no account owner');
      entry.run = { gen: life.gen, abort: new AbortController(), adapter: this.ports.adapter(sessionId), unlisten: null };
    } else if (effects.some(effect => effect.e === 'dispatch')) {
      entry.reconfigured = false;
    }
  }

  private queueEffects(sessionId: string, entry: Entry, effects: readonly Effect[], committed: readonly Effect[], oldRun: Run | null, removed: boolean): void {
    const run = entry.run;
    void this.chain(sessionId, entry, () => this.runEffects(sessionId, entry, effects, oldRun, run)).catch((error: unknown) => { this.ports.failed(sessionId, error); });
    const current = entry.effects;
    if (removed) {
      this.draining.set(sessionId, current);
      void current.then(() => { if (this.draining.get(sessionId) === current) this.draining.delete(sessionId); })
        .catch((error: unknown) => this.ports.failed(sessionId, error));
    }
    void current.then(() => {
      if (this.entries.get(sessionId) === entry && committed.some(effect => effect.e === 'write-receipt' && effect.receipt.state === 'unknown')) {
        void this.hear(sessionId);
      }
    }).catch((error: unknown) => this.ports.failed(sessionId, error));
  }

  /** Runs `work` behind the session's IO. A stop settles once nothing is left behind it, failed work included. */
  private chain<T>(sessionId: string, entry: Entry, work: () => Promise<T>): Promise<T> {
    const done = entry.effects.then(work);
    const current: Promise<void> = done.then(() => {}, () => {});
    entry.effects = current;
    void current.then(() => {
      if (this.entries.get(sessionId) === entry && entry.effects === current && entry.life.kind === 'stopping') {
        this.send(sessionId, { k: 'settled', gen: entry.life.gen });
      }
    }).catch((error: unknown) => this.ports.failed(sessionId, error));
    return done;
  }

  private async runEffects(sessionId: string, entry: Entry, effects: readonly Effect[], oldRun: Run | null, run: Run | null): Promise<void> {
    for (const effect of effects) {
      const owner = 'gen' in effect && effect.gen !== null && oldRun && same(effect.gen, oldRun.gen) ? oldRun : run;
      try {
        await this.effect(sessionId, entry, owner, effect);
      } catch (error) {
        // @@@effect-fault (v3.1 #9) - the rest of this batch no longer has its preconditions: stop here, report
        // loudly and step a fault for the session's current run. The chain itself stays resolved.
        this.ports.failed(sessionId, error);
        if (this.entries.get(sessionId) !== entry) return; // removed by delete: nothing left to step
        const life = entry.life;
        const run = life.kind === 'starting' || life.kind === 'ready' || life.kind === 'stopping' ? life.gen : null;
        try {
          this.send(sessionId, { k: 'fault', run, cause: toSerializedError(error),
            unreleased: effect.e === 'teardown' ? { gen: effect.gen, have: effect.have } : null });
        } catch (faultError) { this.ports.failed(sessionId, faultError); }
        return;
      }
    }
  }

  private effect(sessionId: string, entry: Entry, run: Run | null, effect: Effect): Promise<void> {
    switch (effect.e) {
      case 'run-stage': return this.runStageEffect(sessionId, run, effect);
      case 'dispatch': return this.dispatchEffect(sessionId, entry, run, effect);
      default: return this.applyFollowUpEffect(sessionId, run, effect);
    }
  }

  private async runStageEffect(sessionId: string, run: Run | null, effect: RunStageEffect): Promise<void> {
    if (!run || !same(run.gen, effect.gen)) throw new Error('Stage has no matching lifecycle lease');
    if (run.abort.signal.aborted) return;
    // #3884 A start that begins during the quit (a settle with rows waiting, an engine exit during the teardown) runs
    // no stage: it holds for the next host like the starts beginHostQuit stopped.
    if (this.quitting) { this.holdForNextHost(sessionId); return; }
    let out: StageResult;
    try {
      const aborted = await untilAborted(runStage(run, effect), run.abort.signal,
        late => { void run.adapter.teardown({ [late.at]: late.value }, { gen: run.gen }).catch((error: unknown) => this.ports.failed(sessionId, error)); });
      if (aborted === ABORTED) return;
      out = aborted;
    } catch (error) {
      if (run.abort.signal.aborted) return;
      // A start that cannot proceed is a failure of this session: say it at the failure level. The transition line
      // below is info, under the hosts' default level, so without this a rejected stage left no line at all.
      this.ports.failed(sessionId, new Error(`Start stage '${effect.at}' failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error }));
      this.send(sessionId, { k: 'stage-fail', gen: run.gen, at: effect.at, cause: toSerializedError(error),
        ...((error as { awaitsPerson?: unknown }).awaitsPerson === true ? { awaitsPerson: true as const } : {}),
        ...((error as { recheckOnInput?: unknown }).recheckOnInput === true ? { recheckOnInput: true as const } : {}) });
      return;
    }
    if (run.abort.signal.aborted) { await run.adapter.teardown({ [out.at]: out.value }, { gen: run.gen }); return; }
    if (out.at === 'process') {
      const offExit = run.adapter.onExit({ process: out.value }, exit => this.send(sessionId, { k: 'exit', gen: run.gen, exit }));
      const offStep = run.adapter.onStartStep?.(step => this.noteStartStep(sessionId, run, step));
      run.unlisten = offStep ? () => { offExit(); offStep(); } : offExit;
    }
    this.send(sessionId, { k: 'stage-ok', gen: run.gen, out });
    if (out.at === 'channel') {
      const offAgent = run.adapter.onAgent({ ...effect.have, channel: out.value } as StageOut,
        busy => this.send(sessionId, { k: busy ? 'turn-busy' : 'turn-idle', gen: run.gen }));
      const off = run.unlisten;
      run.unlisten = () => { off?.(); offAgent(); };
    }
    return;
  }

  /** Display only, never an event: the reducer does not see it. A step of another run or past `channel` is dropped. */
  private noteStartStep(sessionId: string, run: Run, step: LegStartStep): void {
    const entry = this.entries.get(sessionId);
    if (!entry || entry.run !== run || entry.life.kind !== 'starting' || entry.life.progress.at !== 'channel') return;
    entry.step = step;
    this.publish(sessionId, entry);
  }

  private async dispatchEffect(
    sessionId: string, entry: Entry, run: Run | null, effect: Extract<Effect, { e: 'dispatch' }>,
  ): Promise<void> {
    if (!run) throw new Error('Dispatch has no lifecycle lease');
    // A stop may have overtaken a queued IO effect. No provider byte was sent in that case.
    if (entry.life.kind !== 'ready' || !same(entry.life.gen, run.gen)) {
      this.send(sessionId, { k: 'receipt', gen: run.gen, seq: effect.seq, result: 'rejected-before-admission', nativeReceiptId: null,
        cause: { name: 'AdmissionCancelled', message: 'The session stopped before dispatch' } });
      return;
    }
    let result: Awaited<ReturnType<LegAdapter['dispatch']>>;
    try {
      result = await run.adapter.dispatch(entry.life.have, this.ports.store(sessionId).row(sessionId, effect.seq),
        { gen: run.gen, signal: run.abort.signal, steer: effect.steer });
    } catch (error) {
      // @@@dispatch-throw - bytes may have left: the channel is no longer a proven admission path.
      // Exit records this row as unknown (never replayed) and restarts only for the rows behind it.
      this.send(sessionId, { k: 'exit', gen: run.gen, exit: { cause: toSerializedError(error), code: null, signal: null } });
      return;
    }
    switch (result.result) {
      case 'accepted':
        this.send(sessionId, { k: 'receipt', gen: run.gen, seq: effect.seq, result: 'accepted', nativeReceiptId: result.nativeReceiptId });
        return;
      case 'rejected-before-admission':
        this.send(sessionId, { k: 'receipt', gen: run.gen, seq: effect.seq, result: result.result, cause: result.cause, nativeReceiptId: null });
        return;
      case 'agent-busy':
        this.send(sessionId, { k: 'receipt', gen: run.gen, seq: effect.seq, result: 'agent-busy', nativeReceiptId: null });
        return;
      case 'channel-lost': {
        // #552: one redelivery per row. A row that already lost a channel once fails on the second loss.
        // A restart for a changed connection is not a loss: it neither uses that redelivery nor forgets an earlier loss.
        const earlier = this.ports.store(sessionId).row(sessionId, effect.seq).failure;
        const restart = result.cause.name === CONNECTION_CHANGED;
        const lostBefore = !restart && earlier !== null && earlier.name !== CONNECTION_CHANGED;
        this.send(sessionId, { k: 'receipt', gen: run.gen, seq: effect.seq, nativeReceiptId: null,
          result: lostBefore ? 'rejected-before-admission' : 'channel-lost', cause: restart ? earlier ?? result.cause : result.cause });
        return;
      }
    }
    return;
  }

  private async applyFollowUpEffect(
    sessionId: string, run: Run | null, effect: Exclude<Effect, { e: 'run-stage' | 'dispatch' }>,
  ): Promise<void> {
    switch (effect.e) {
      case 'teardown':
        if (!run) throw new Error('Teardown has no lifecycle lease');
        run.unlisten?.(); run.unlisten = null;
        await run.adapter.teardown(effect.have, { gen: effect.gen });
        return;
      case 'mark-source-read': this.reconcileRead(sessionId, effect.seq); return;
      case 'report-failure': await this.ports.reportFailure(effect.seqs.map(seq => this.ports.store(sessionId).row(sessionId, seq)), effect.cause); return;
      case 'end-dependents': {
        // v3.1 #11 + 3d: side chats are fork entries of Life; their parent's end deletes each of them, all tried.
        const failures = (await Promise.allSettled(this.ports.forks(sessionId)
          .map(fork => this.interrupt(fork, { k: 'interrupt', reason: 'delete' })))).flatMap(r => r.status === 'rejected' ? [r.reason] : []);
        if (failures.length) throw new AggregateError(failures, `${failures.length} side chat(s) of session ${sessionId} did not end`);
        return;
      }
      case 'abort': case 'write-receipt': case 'write-hold': case 'remove': case 'delete-row': return;
      default: return assertNever(effect);
    }
  }

  /** A failed read marker leaves an accepted, unsettled row: a later cloud nudge reconciles it without dispatch. */
  reconcileRead(sessionId: string, seq: Seq): void {
    const row = this.ports.store(sessionId).row(sessionId, seq);
    if (row.state !== 'accepted') return;
    void this.ports.markRead(row).then(() => this.ports.store(sessionId).settleRead(sessionId, seq))
      .catch((error: unknown) => this.ports.failed(sessionId, error));
  }

  private view(sessionId: string, entry: Omit<Entry, 'events'>): LifeView {
    const life = entry.life;
    const rows = this.ports.store(sessionId).unaccepted(sessionId);
    const held = new Set(heldRows(life, this.ports.store(sessionId).pending(sessionId)));
    const hold = life.kind === 'dormant' || life.kind === 'failed' || life.kind === 'ready' ? life.hold : life.kind === 'stopping' && life.destination.kind === 'held' ? life.destination.hold : null;
    return { sessionId, version: entry.version, kind: life.kind,
      stage: stageOf(entry), resumes: entry.resumes,
      pending: { count: rows.filter(row => row.state === 'queued' || row.state === 'dispatching').length,
        items: rows.map(row => {
          const inHistory = notTaken(row) ? this.inHistory.get(sessionId)?.get(row.message.id) : undefined;
          return { ...pendingItem(row, life, held.has(row.seq), entry.insertCancellations?.get(row.message.id)?.retry === true), ...(inHistory ? { inHistory } : {}) };
        }) },
      hold: hold?.reason ?? null,
      ...(hold?.reason === 'start-failed' && hold.awaitsPerson ? { awaitsPerson: true as const } : {}),
      failure: life.kind === 'failed' ? { at: life.hold.reason === 'start-failed' ? life.hold.stage : null,
        step: life.hold.reason === 'start-failed' && life.hold.stage === 'channel' ? entry.step?.at ?? null : null,
        message: life.hold.cause.message, cause: life.hold.cause } : null,
      lastExit: life.kind === 'dormant' ? life.lastExit?.cause.message ?? null : null,
      processExited: life.kind === 'dormant' && life.lastExit?.processExited === true,
      nativeSession: life.kind === 'ready' && entry.reconfigured ? life.have.channel.nativeSession : null };
  }

  private publish(sessionId: string, entry: Entry): void {
    entry.version += 1;
    this.ports.publish(this.view(sessionId, entry));
    this.settleStartWaiters(sessionId, entry.life);
  }

  private settleStartWaiters(sessionId: string, life: Life | null, only?: (life: Life) => boolean): void {
    const waiters = this.startWaiters.get(sessionId);
    if (!waiters) return;
    for (const settled of [...waiters]) if (life ? settled(life) : settled === only) waiters.delete(settled);
    if (!waiters.size) this.startWaiters.delete(sessionId);
  }
}

let installed: SessionLife | null = null;
export function installSessionLife(ports: SessionLifePorts): SessionLife {
  if (installed) throw new Error('Session lifecycle owner is already installed');
  installed = new SessionLife(ports);
  return installed;
}
export function sessionLife(): SessionLife {
  if (!installed) throw new Error('Session lifecycle owner is not installed');
  return installed;
}
/** #3884 The host calls this the moment it means to quit; a host that never installed the owner has nothing to hold. */
export function beginSessionLifeHostQuit(): void {
  installed?.beginHostQuit();
}

function retireInsertCancellations(entry: Entry): boolean {
  const attempts = entry.insertCancellations;
  if (!attempts?.size) return false;
  attempts.clear();
  return true;
}

function shouldPublishLife(previous: Life, life: Life, effects: readonly Effect[], retiredRetries: boolean): boolean {
  return previous !== life || effects.length > 0 || retiredRetries;
}

/** Files, comments and a quote cannot be put back in the composer from the row: such a message is not offered a cancel. */
function onlyWords(row: PendingRow): boolean {
  const { delivery, text } = row.message;
  return row.state === 'queued' && discardable(row) && !delivery?.attachments?.length && !delivery?.annotations?.length && !readMessageQuote(text);
}

function pendingItem(row: PendingRow, life: Life, held: boolean, insertCancellationRetry: boolean): LifeView['pending']['items'][number] {
  return { seq: row.seq, messageId: row.message.id, preview: row.message.text.slice(0, 160), text: row.message.text, kind: row.kind, sentAt: row.sentAt,
    ...(row.message.delivery?.annotations?.length ? { annotations: row.message.delivery.annotations } : {}),
    ...(row.message.delivery?.waits ? { waits: true as const } : {}), ...(row.message.delivery?.queueEdit ? { queueEdit: row.message.delivery.queueEdit } : {}),
    ...(isInserted(row) ? { inserted: true as const,
      ...(insertCancellationRetry && row.state === 'queued' && !held ? { insertCancellationRetry: true as const } : {}),
    } : {}), ...(held ? { held: true as const } : {}), discardable: discardable(row) || settledByHand(row), ...(onlyWords(row) ? { returnable: true as const } : {}),
    resendable: (row.state === 'unknown' || resendableFailure(row)) && life.kind !== 'archived' && life.kind !== 'stopping', state: row.state, failure: row.state === 'failed' ? row.failure?.message ?? null : null };
}

function stageOf(entry: Pick<Entry, 'life' | 'since' | 'step'>): LifeView['stage'] {
  const life = entry.life;
  return life.kind === 'starting' ? { at: life.progress.at, index: STAGES.indexOf(life.progress.at) + 1, total: 7, since: entry.since, step: entry.step } : null;
}

function assertNever(value: never): never { throw new Error(`Unhandled lifecycle effect: ${String(value)}`); }

/**
 * How many failed starts may be starting again at once on one host (@@@restart-gate). A slot frees when the start ends, not
 * on a clock: 12-19 on a Linux desktop, 8 restarts after a backend outage came up over 5.5 s with 2, where without the gate
 * all of them started within 25 ms.
 */
const RESTART_CONCURRENCY = 2;

const ABORTED = Symbol('aborted');
/**
 * @@@stop-never-waits-on-a-stage — a stop aborts the run at once; a stage still waiting on the network (a model-access
 * request that never answers) must not hold the session's effect chain, or the stop never settles. The stage's late
 * result, if it ever comes, is torn down like any result that lands after an abort.
 */
function untilAborted(stage: Promise<StageResult>, signal: AbortSignal, teardownLate: (late: StageResult) => void): Promise<StageResult | typeof ABORTED> {
  if (signal.aborted) return stage;
  return new Promise((resolve, reject) => {
    const onAbort = () => resolve(ABORTED);
    signal.addEventListener('abort', onAbort, { once: true });
    stage.then(out => {
      signal.removeEventListener('abort', onAbort);
      if (signal.aborted) teardownLate(out);
      resolve(out);
    }, (error: unknown) => { signal.removeEventListener('abort', onAbort); reject(error); });
  });
}

async function runStage(run: Run, effect: RunStageEffect): Promise<StageResult> {
  const ctx = { gen: run.gen, signal: run.abort.signal };
  switch (effect.at) {
    case 'identity': return { at: effect.at, value: await run.adapter.run(effect.at, effect.have, ctx) };
    case 'workspace': return { at: effect.at, value: await run.adapter.run(effect.at, effect.have, ctx) };
    case 'capabilities': return { at: effect.at, value: await run.adapter.run(effect.at, effect.have, ctx) };
    case 'platform': return { at: effect.at, value: await run.adapter.run(effect.at, effect.have, ctx) };
    case 'cli': return { at: effect.at, value: await run.adapter.run(effect.at, effect.have, ctx) };
    case 'process': return { at: effect.at, value: await run.adapter.run(effect.at, effect.have, ctx) };
    case 'channel': return { at: effect.at, value: await run.adapter.run(effect.at, effect.have, ctx) };
    default: return assertNever(effect);
  }
}
