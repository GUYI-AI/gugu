import type { AgentState } from '@gugu/session-core/acp';
import type { TranscriptTurn } from '@gugu/session-core/acp';
import type { FoldChange, HearInput, JournalMissing, Settlement } from '@gugu/session-core/session-record';
import type { HostTurnEnd } from '@gugu/session-core/session-record/host-turn-end';
import type { FoldRequest } from './fold';
import type { Conversion } from './journal-convert';
import type { FoldLane } from './fold-schedule';

/** The host's database, for the prompt receipts the fold names turns by: handed to the fold process in its environment. */
export const FOLD_DATABASE_ENV = 'GUGU_FOLD_DATABASE';

/**
 * Between the main thread and the fold process (`fold-worker.ts`, `fold-client.ts`). A fold is asked for once (`fold`:
 * read both sources to now, write the checkpoint, for the index) or kept live (`open`: a session open on the main
 * thread, which follows it through `FeedPush`es and asks it for what is not in its tail).
 */
export type FoldMessage =
  | { id: number; fold: FoldRequest; lane: FoldLane }
  | { id: number; open: FoldRequest }
  /** The session's v1 journal converted and checked (`journal-convert.ts`), in the index lane; answered with its verdict. */
  | { id: number; convert: FoldRequest; conversion: Conversion }
  /** Answered once the feed is closed and, when it was the live fold's last, the fold wrote all it will (`fold-worker.ts`). */
  | { id: number; feed: number; close: true }
  /** The session's archive (its checkpoint's folder) removed as one of its folds; answered once it is gone (`fold-worker.ts`). */
  | { id: number; drop: string }
  | { feed: number; hostEnds: readonly HostTurnEnd[] }
  /** The runtime's turn as `learnable` gives it: the record's copies of its prompts are named by it. */
  | { feed: number; learn: TranscriptTurn }
  | { id: number; feed: number; call: FeedCall };

export type FeedCall =
  /** The stored turns at places `from`…`to` (`to` not among them): a page is sent as long as it is, whatever is stored. */
  | { turns: { from: number; to: number } }
  /** The same turns as `outlineTurn` keeps them: a reader walking every turn is sent what was said only. */
  | { outline: { from: number; to: number } }
  /** Where a stored turn is that goes by `name`, before `below` (`TurnFold.place`). */
  | { place: { name: string; below?: number } }
  /** When the turns of a stored segment began. */
  | { began: number }
  /** Which inputs the session's history holds, read to now (`TurnFold.hear`). */
  | { hear: readonly HearInput[] }
  | { toolImage: { itemId: string; index: number } }
  /** A runtime turn's call's picture, from the record's copy of that call (`TurnFold.recordedCall`). */
  | { recordedPicture: { toolCallId: string; index: number } }
  | { catchUp: true };

/** An error across the process boundary: its name, its words, and the link a journal could not reach (`JournalUnreachableError`). */
export type FoldError = { name: string; message: string; link?: string };

export type FoldReply =
  /** Its turn came, before anything is read (`started` is said once the first read is done): it is read from here on. */
  | { id: number; began: true }
  | { id: number; started: { fileBytes: number | null; at: number } }
  | { id: number; folded: true }
  | { id: number; opened: FeedPush }
  | { id: number; result: unknown }
  | { id: number; error: FoldError }
  | { feed: number; push: FeedPush }
  /** The live fold's sources failed (a record unreadable, a read that failed): its readers open it again. */
  | { feed: number; failed: FoldError }
  | { warning: string };

/**
 * A live fold as it changed. The tail goes as the ids of its turns in order, with the turns that are new or changed
 * since the last push (by object: a turn the fold did not touch is the same object), pictures left as `imageRefs`.
 */
export type FeedPush = {
  feed: number;
  change: FoldChange;
  epoch: string;
  storedCount: number;
  lostCount: number;
  segmentEnds: readonly (number | null)[];
  order: readonly string[];
  turns: readonly TranscriptTurn[];
  /** The record's questions named in `change.questions`; all of them when the fold opened or started over. */
  questions: readonly Settlement[];
  recentActions: readonly { id: string; name: string; at: number }[];
  agents: readonly AgentState[];
  awaiting: boolean;
  /** The journal's lines not stored yet (`TurnFold.journaled`), when they changed. */
  journalKeys?: readonly string[];
  /** The journal turns held for what the record does not hold of them, as they are now (`TurnFold.missingRefs`). */
  missing: readonly JournalMissing[];
  /** The journal lines drawn without some of what they refer to, as they are now (`TurnFold.partialLines`). */
  partial: readonly string[];
};
