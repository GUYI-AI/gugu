// USE THE STORED SOURCES. NEVER PARSE THE ENVELOPE TO IDENTIFY A HUMAN DM.
// `pendingView` SETS `eager` FOR QUEUED ROWS WITH `!row.message.delivery?.queue` AND, ON THE TERMINAL LEG, ALWAYS; ON THE ACP LEG
// WHEN `deliveryPolicy(row.sources).whenBusy === 'now'`.
// IN `DELIVERY_POLICY`, GROUPS AND TOPICS DEFAULT TO 'now'. `ownerDm` WAITS FOR IDLE BY DEFAULT.
// `ownerDm` REQUIRES A NONEMPTY BATCH OF DMS. EVERY ROW MUST HAVE A SENDER ID, NO APP OR WEBHOOK AND `senderType !== 'agent'`.
// NEVER USE `eager` AS A READ RECEIPT. SEE `receiptEffects` IN `step.ts`.
import type {
  ExitFact, Gen, Have, PendingView, SerializedError, StageName, StageOut, Timing,
} from '@gugu/core/local/session-life/types';
import type { AcpStartStage } from '@gugu/session-core/acp';
import type { SessionMessage, SessionMessageDelivery } from '@shared/core/sessions/sessions';
import type { QueuedPromptEdit } from '@gugu/session-core/acp/client';
import { CONTEXT_COMMAND } from '@gugu/session-core/acp/commands';
import type { AgentInboxSource } from '@gugu/core/local/agent/agentInboxReader';
import { deliveryPolicy } from '@gugu/core/local/delivery/policy';

/** One inbox row an inbox-batch settles: marked read (with what acceptance records) when the agent accepts the batch. */
export type PendingSource = AgentInboxSource & { readonly agentUserId: string };

/** How a row is written for the agent: a fact of the row itself, set at enqueue. */
export type PendingTurn =
  // continues: the line that carries on a reply a restart cut short. Gugu wrote it, not the person: theirs to replace
  // (SessionLife.dropContinuation), never to edit or take back.
  | Readonly<{ kind: 'prompt'; origin?: 'manual' | 'typed' | 'communication'; hiddenContext?: string; continues?: true }>
  // The first turn of a chat-page / dispatched task: its gugu message lands in the capabilities stage and the
  // row's text is rendered through renderFirstTurn at dispatch.
  | Readonly<{ kind: 'chat-page-first-turn' }>;

export interface PendingRow {
  readonly seq: import('@gugu/core/local/session-life/types').Seq;
  readonly sessionId: string;
  /** Original send time for ordering and date separators. */
  readonly sentAt: number;
  readonly kind: 'ordinary' | 'session-direct' | 'inbox-batch';
  readonly state: 'queued' | 'dispatching' | 'accepted' | 'failed' | 'unknown';
  /** Why a failed row failed; on a queued / dispatching row, why its channel was lost once already (#552). */
  readonly failure: SerializedError | null;
  readonly message: SessionMessage & { readonly delivery?: SessionMessageDelivery };
  readonly sources: readonly PendingSource[];
  readonly turn: PendingTurn;
}

export interface LegAdapter {
  readonly leg: 'acp' | 'pty';
  readonly timing: Timing;
  /** A stage that fails with `awaitsPerson` / `recheckOnInput` on its error sets them on the hold (see StartFailedHold). */
  run<K extends StageName>(at: K, have: Have<K>, ctx: { gen: Gen; signal: AbortSignal }): Promise<StageOut[K]>;
  /** steer: it goes in even while the agent works; otherwise only an idle agent takes it (`agent-busy` leaves it queued). */
  dispatch(have: StageOut, row: PendingRow, ctx: { gen: Gen; signal: AbortSignal; steer: boolean }): Promise<
    | { result: 'accepted'; nativeReceiptId: string | null }
    | { result: 'rejected-before-admission'; cause: SerializedError }
    /** The channel was gone before it took a byte: the row goes back to the queue for a fresh run (once). */
    | { result: 'channel-lost'; cause: SerializedError }
    | { result: 'agent-busy' }
  >;
  /** The agent's own busy/idle signal on this run's channel: a waiting row goes out when it is idle. */
  onAgent(have: StageOut, cb: (busy: boolean) => void): () => void;
  teardown(have: Partial<StageOut>, ctx: { gen: Gen | null }): Promise<void>;
  /** Native account cleanup also waits for work deliberately detached from a
   * normal interactive stop (for example a late platform ticket release). */
  closureDrain?(): Promise<void>;
  onExit(have: Pick<StageOut, 'process'>, cb: (exit: ExitFact) => void): () => void;
  /** The step its process reports while the channel opens (LifeView `stage.step`); a leg whose process reports none omits it. */
  onStartStep?(cb: (step: LegStartStep) => void): () => void;
}

export type LegStartStep = Readonly<{ at: AcpStartStage; since: number }>;

/**
 * A person's own words only. A delivery has a sender to answer to, and a chat-page first turn is the session's reason
 * to exist: its landed message is what the run renders, so without it the session could not start again.
 */
export function discardable(row: PendingRow): boolean {
  // The person's words whatever row kind their path writes: a side fork's `ordinary`, a session's `session-direct` send.
  return (row.kind === 'ordinary' || row.message.delivery?.origin === 'manual') && row.turn.kind === 'prompt' && !row.turn.continues;
}

export const isContinuation = (row: PendingRow): boolean => row.turn.kind === 'prompt' && row.turn.continues === true;

/** It goes ahead of what waits (`waits`), into the running turn or after stopping it. */
export const isInserted = ({ message: { delivery } }: Pick<PendingRow, 'message'>): boolean =>
  delivery?.afterTurn === true || delivery?.sentNow === true || (delivery?.steerIfBusy === true && !delivery.waits);

/** A `/compact` never goes into a running turn and never stops one, even sent now: it waits for that turn to end. */
export const isCompact = ({ message }: Pick<PendingRow, 'message'>): boolean => CONTEXT_COMMAND.exec(message.text)?.[1] === 'compact';

/** What the life reducer reads of a session's rows: their states, and which waiting rows may go in mid-reply. A person's
 * message (queue) waits for the agent unless inserted. A terminal takes every other delivery at once, as it comes; a
 * chat-UI session also holds a personal DM for the end of the turn (#5709). */
export function pendingView(rows: readonly PendingRow[], leg: LegAdapter['leg']): PendingView {
  const queued = rows.filter(row => row.state === 'queued'), dispatching = rows.filter(row => row.state === 'dispatching')
  return {
    queued: queued.map(row => row.seq),
    dispatching: dispatching.map(row => row.seq),
    dispatchingInserts: dispatching.filter(row => discardable(row) && isInserted(row)).map(row => row.seq),
    inserted: queued.filter(isInserted).map(row => row.seq),
    opening: queued.filter(row => !isInserted(row) && !row.message.delivery?.waits && (discardable(row) || isContinuation(row) || row.turn.kind === 'chat-page-first-turn')).map(row => row.seq),
    betweenTurns: queued.filter(row => row.message.delivery?.afterTurn || isCompact(row)).map(row => row.seq),
    eager: queued.filter(row => !row.message.delivery?.queue && (leg === 'pty' || deliveryPolicy(row.sources).whenBusy === 'now')).map(row => row.seq),
    editing: queued.filter(row => row.message.delivery?.queueEdit).map(row => row.seq),
    ownIds: Object.fromEntries(rows.filter(row => (row.state === 'queued' || row.state === 'dispatching') && discardable(row)).map(row => [row.seq, row.message.id])),
  }
}

/** The person's changes to their waiting messages: the words (and the edit they are making there), insert, the order. */
export type QueuedRevision =
  | { readonly kind: 'text'; readonly messageId: string; readonly text: string; readonly queueEdit?: QueuedPromptEdit | null }
  | { readonly kind: 'insert'; readonly messageId: string }
  | { readonly kind: 'order'; readonly messageIds: readonly string[] };

/** The delivery a revision leaves on a row (order changes none). */
export function revisedDelivery(delivery: SessionMessageDelivery | undefined, revision: Exclude<QueuedRevision, { kind: 'order' }>): SessionMessageDelivery {
  const base: SessionMessageDelivery = delivery ?? { queue: true, origin: 'manual' };
  if (revision.kind === 'insert') return { ...base, sentNow: true };
  if (revision.queueEdit === undefined) return base;
  const { queueEdit: _previous, ...rest } = base;
  return revision.queueEdit ? { ...rest, queueEdit: revision.queueEdit } : rest;
}

/** A stopped insert that took no bytes is a normal waiting row again. */
export function stoppedDelivery(delivery: SessionMessageDelivery | undefined): SessionMessageDelivery {
  const { sentNow: _beforeStop, ...rest } = delivery ?? { origin: 'manual' as const };
  return { ...rest, queue: true, waits: true };
}
